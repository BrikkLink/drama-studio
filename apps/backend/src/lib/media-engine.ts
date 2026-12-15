/**
 * Phase 4.9 — exécution des tâches du worker média (dans la même boucle de travailleur que les générations).
 *
 *  - File PostgreSQL : bail (`FOR UPDATE SKIP LOCKED`), reprise après arrêt brutal, délais progressifs.
 *  - Entrées : versions FIGÉES de l'Asset Vault, revérifiées à l'exécution (même compte, non archivées).
 *  - Les sources sont lues sur place, jamais écrites ; FFmpeg écrit dans un dossier de travail propre à la tâche.
 *  - Le résultat passe le contrôle technique AVANT d'entrer dans l'Asset Vault ; un fichier en échec n'y entre pas.
 *  - L'entrée dans l'Asset Vault et la fin de la tâche sont écrites dans la MÊME transaction : une panne entre
 *    les deux ne laisse ni doublon ni tâche « terminée » sans fichier.
 */
import { randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, rm, stat } from "node:fs/promises";
import path from "node:path";
import { and, assetVersions, assets, eq, inArray, isNull, mediaJobs, sql, type Database } from "@drama/database";
import { MediaFailure, buildCommand, decodeErrors, execute, probe, rgbFrame, type ProcessLimits, type ResolvedInput } from "@drama/media-engine";
import { COHERENCE_SIZE, MEDIA_OP_LABELS, evaluateCoherence, evaluateQc, frameStats, outputSize, type MediaExpectations, type MediaOp } from "@drama/shared";
import type { AssetImporter } from "./asset-import.js";
import type { LocalStorage } from "./storage.js";

type Tx = Parameters<Parameters<Database["transaction"]>[0]>[0];
type JobRow = typeof mediaJobs.$inferSelect;
export type MediaFault = "after_claim" | "after_run" | "after_import";
export class MediaCrash extends Error { constructor(public point: MediaFault) { super(`arrêt simulé : ${point}`); } }

export interface MediaEngineOptions {
  db: Database; storage: LocalStorage; importer: AssetImporter; workDir: string;
  leaseMs: number; backoffMs: number[]; limits: ProcessLimits; workerId?: string; tickMs?: number;
  fault?: (point: MediaFault, job: JobRow) => void | Promise<void>;
  log?: { warn: (o: object, m: string) => void; error: (o: object, m: string) => void };
}

/** Contrôles attendus sur le fichier produit, déduits de l'opération (jamais laissés au hasard). */
export function expectationsFor(spec: MediaOp, expectedDurationMs: number): Partial<MediaExpectations> {
  const dur = { minDurationMs: Math.max(0, expectedDurationMs - 250), maxDurationMs: expectedDurationMs + 250 };
  if (spec.op === "assemble" || spec.op === "render_final") {
    const { width, height } = outputSize(spec.format.aspect, spec.format.resolution);
    return { width, height, aspect: spec.format.aspect, audio: "required", container: "mp4", ...dur };
  }
  if (spec.op === "render_timeline") {
    const f = spec.preview ? { ...spec.timeline.format, resolution: 720 as const } : spec.timeline.format;
    const { width, height } = outputSize(f.aspect, f.resolution);
    return { width, height, aspect: f.aspect, audio: "required", container: "mp4", ...dur };
  }
  if (spec.op === "clean_audio") return expectedDurationMs < 0 ? { audio: "required" } : { audio: "required", ...dur };
  if (spec.op === "mix_lines") return { audio: "required", container: "mp4", ...dur };
  if (spec.op === "trim") return { ...dur };
  return {};
}

export class MediaEngine {
  readonly workerId: string;
  constructor(private o: MediaEngineOptions) {
    this.workerId = o.workerId ?? `media-${randomUUID().slice(0, 8)}`;
    if (o.leaseMs <= o.limits.timeoutMs) throw new Error("Le bail du worker média doit durer plus longtemps que le délai FFmpeg");
  }

  private running = false;
  private loop: Promise<void> | null = null;
  private wake: (() => void) | null = null;

  /** Boucle propre (indépendante des générations) ; arrêt propre = termine la tâche en cours. */
  start() {
    if (this.running) return;
    this.running = true;
    this.loop = (async () => {
      while (this.running) {
        let worked = false;
        try { worked = await this.step(); } catch (e) {
          this.o.log?.error({ code: (e as { code?: string }).code, worker: this.workerId }, "Worker média : erreur inattendue (la tâche sera reprise)");
        }
        if (!worked && this.running) await new Promise<void>((r) => { this.wake = r; setTimeout(r, this.o.tickMs ?? 1000); });
      }
    })();
  }

  async stop() { this.running = false; this.wake?.(); await this.loop; }

  async drain(max = 100) { let n = 0; while (n < max && (await this.step())) n++; return n; }

  async step(): Promise<boolean> {
    const claimed = await this.o.db.execute<{ id: string; prev: string | null }>(sql`
      with c as (select id, lease_owner as prev from media_jobs
        where status in ('pending','running') and next_run_at <= now() and (lease_expires_at is null or lease_expires_at < now())
        order by next_run_at limit 1 for update skip locked)
      update media_jobs j set lease_owner = ${this.workerId}, lease_expires_at = now() + make_interval(secs => ${this.o.leaseMs / 1000}), updated_at = now()
      from c where j.id = c.id returning j.id, c.prev`);
    const hit = claimed.rows[0];
    if (!hit) return false;
    let job = await this.load(hit.id);
    await this.o.fault?.("after_claim", job);
    if (job.cancelRequestedAt) { await this.finish(job, "canceled", "worker", "annulée avant traitement", { lastErrorCode: "canceled", lastErrorMessage: "Annulée" }); return true; }
    const resumed = job.status === "running";
    if (resumed) this.o.log?.warn({ job: job.id }, "Worker média : reprise d'une tâche interrompue (bail expiré)");
    if (job.attemptCount >= job.maxAttempts) {
      await this.finish(job, "failed", "worker", "tentatives épuisées", { lastErrorCode: "interrupted", lastErrorMessage: "Traitement interrompu trop de fois" });
      return true;
    }
    await this.o.db.transaction(async (tx) => {
      await actor(tx, "worker", resumed ? "reprise après interruption" : `tentative ${job.attemptCount + 1}`);
      await tx.update(mediaJobs).set({ status: "running", attemptCount: job.attemptCount + 1, startedAt: job.startedAt ?? new Date() }).where(eq(mediaJobs.id, job.id));
    });
    job = await this.load(job.id);
    const work = path.join(this.o.workDir, `${job.id}-${job.attemptCount}`);
    try {
      await rm(work, { recursive: true, force: true });
      await mkdir(work, { recursive: true, mode: 0o700 });
      await this.run(job, work);
    } catch (e) {
      if (e instanceof MediaCrash) throw e;
      const f = e instanceof MediaFailure ? e : new MediaFailure("media_failed", "Erreur interne du worker média", true);
      if (!(e instanceof MediaFailure)) this.o.log?.error({ job: job.id, err: (e as Error).message }, "Worker média : erreur inattendue");
      await this.handleError(job, f);
    } finally {
      await rm(work, { recursive: true, force: true }).catch(() => undefined);
    }
    return true;
  }

  private async run(job: JobRow, work: string) {
    const spec = job.spec as MediaOp;
    const inputs = await this.inputs(job, work);
    if (spec.op === "check") {
      const errs = await decodeErrors(inputs[0]!.path, work, this.o.limits);
      const report = evaluateQc(inputs[0]!.info, errs, spec.expect ?? {});
      await this.finish(job, "completed", "worker", report.ok ? "contrôle réussi" : "contrôle : anomalies relevées", { result: { qc: report, warnings: [] } });
      return;
    }
    if (spec.op === "analyze") {
      const [src, ...refs] = inputs as [ResolvedInput, ...ResolvedInput[]];
      const times = (i: ResolvedInput, n: number) => {
        const d = i.info.video?.durationMs ?? i.info.durationMs ?? 0;
        // Image fixe (ou durée inconnue) : une seule image ; vidéo : instants régulièrement répartis.
        if (!i.info.video || i.info.video.codec === "png" || d <= 0) return [null];
        return Array.from({ length: n }, (_, k) => Math.round(((k + 0.5) / n) * d));
      };
      const S = COHERENCE_SIZE;
      const frames = [];
      for (const [k, t] of times(src, spec.samples).entries()) frames.push({ tMs: t, stats: frameStats(await rgbFrame(src.path, t, work, this.o.limits, `s${k}`), S, S) });
      const refStats = [];
      for (const [k, r] of refs.entries()) refStats.push(frameStats(await rgbFrame(r.path, times(r, 1)[0] ?? null, work, this.o.limits, `r${k}`), S, S));
      const report = evaluateCoherence(frames, refStats, spec.thresholds);
      await this.finish(job, "completed", "worker", report.verdict === "ok" ? "cohérence : conforme" : "cohérence : dérive relevée", { result: { coherence: report, warnings: [] } });
      return;
    }
    const cmd = buildCommand(spec, inputs, path.join(work, "out"), this.o.limits);
    await execute(cmd, work, this.o.limits);
    await this.o.fault?.("after_run", job);
    const st = await stat(cmd.output).catch(() => null);
    if (!st || st.size === 0) throw new MediaFailure("media_failed", "FFmpeg n'a produit aucun fichier");
    // -fs coupe proprement le fichier à la taille maximale : un fichier à la limite est considéré comme tronqué.
    if (st.size >= this.o.limits.maxOutputBytes * 0.98) throw new MediaFailure("output_too_large", "Fichier produit trop grand (limite atteinte)");
    const info = await probe(cmd.output, work, this.o.limits);
    const qc = evaluateQc(info, await decodeErrors(cmd.output, work, this.o.limits), expectationsFor(spec, cmd.expectedDurationMs));
    if (!qc.ok) {
      await this.finish(job, "failed", "worker", "contrôle technique du résultat en échec", {
        result: { qc, warnings: cmd.warnings }, lastErrorCode: "qc_failed",
        lastErrorMessage: `Résultat refusé au contrôle technique : ${qc.checks.filter((c) => c.level === "error").map((c) => c.message).join(" · ")}`,
      });
      return;
    }
    const staged = await this.o.importer.stage(createReadStream(cmd.output), { expectedKind: cmd.kind, origin: `media:${spec.op}` });
    const fresh = await this.load(job.id);
    if (fresh.cancelRequestedAt) {
      await this.finish(job, "canceled", "worker", "annulée pendant le traitement : résultat non enregistré", { lastErrorCode: "canceled", lastErrorMessage: "Annulée pendant le traitement" });
      return;
    }
    await this.o.db.transaction(async (tx) => {
      const rec = await this.o.importer.record(tx, job.ownerId, staged, {
        name: `${MEDIA_OP_LABELS[spec.op]} — ${new Date().toLocaleString("fr-BE", { timeZone: "Europe/Brussels" })}`,
        projectId: job.projectId, originalName: path.basename(cmd.output), sourceProvider: `media-engine/${spec.op}`,
        generationParams: { mediaJobId: job.id, op: spec.op, inputVersionIds: job.inputVersionIds as string[] },
      });
      await this.finish(job, "completed", "worker", rec.duplicate ? "terminé (fichier identique déjà présent)" : "terminé", {
        result: { qc, warnings: cmd.warnings, asset: { id: rec.assetId, version: rec.version, duplicate: rec.duplicate } }, outputAssetVersionId: rec.versionId,
      }, tx);
    });
    await this.o.fault?.("after_import", job);
  }

  /** Versions d'entrée relues : même compte, ressource non archivée ; sinon la tâche échoue (rien n'est deviné). */
  private async inputs(job: JobRow, work: string): Promise<ResolvedInput[]> {
    const ids = job.inputVersionIds as string[];
    const rows = ids.length ? await this.o.db.select({ id: assetVersions.id, storage_key: assetVersions.storageKey }).from(assetVersions)
      .innerJoin(assets, eq(assets.id, assetVersions.assetId))
      .where(and(inArray(assetVersions.id, ids), eq(assets.ownerId, job.ownerId), isNull(assets.archivedAt))) : [];
    const byId = new Map(rows.map((r) => [r.id, r.storage_key]));
    const out: ResolvedInput[] = [];
    for (const id of ids) {
      const key = byId.get(id);
      if (!key) throw new MediaFailure("unreadable_input", "Un fichier d'entrée n'est plus disponible (archivé ou introuvable)");
      const p = this.o.storage.pathOf(key);
      out.push({ path: p, info: await probe(p, work, this.o.limits) });
    }
    return out;
  }

  private async handleError(job: JobRow, f: MediaFailure) {
    const fresh = await this.load(job.id);
    if (f.retryable && fresh.attemptCount < fresh.maxAttempts) {
      const delay = this.o.backoffMs[Math.min(fresh.attemptCount - 1, this.o.backoffMs.length - 1)] ?? 1000;
      await this.o.db.transaction(async (tx) => {
        await actor(tx, "worker", f.message);
        await tx.update(mediaJobs).set({ status: "pending", nextRunAt: new Date(Date.now() + delay), leaseOwner: null, leaseExpiresAt: null, lastErrorCode: f.code, lastErrorMessage: f.message })
          .where(eq(mediaJobs.id, job.id));
      });
      return;
    }
    await this.finish(fresh, "failed", "worker", f.message, { lastErrorCode: f.code, lastErrorMessage: f.message });
  }

  private async finish(job: JobRow, status: "completed" | "failed" | "canceled", who: string, note: string, extra: Partial<typeof mediaJobs.$inferInsert>, tx?: Tx) {
    const go = async (t: Tx) => {
      await actor(t, who, note);
      if (job.status === "pending" && status === "completed") await t.update(mediaJobs).set({ status: "running" }).where(eq(mediaJobs.id, job.id));
      await t.update(mediaJobs).set({ status, finishedAt: new Date(), leaseOwner: null, leaseExpiresAt: null, ...extra }).where(eq(mediaJobs.id, job.id));
    };
    if (tx) await go(tx); else await this.o.db.transaction(go);
  }

  private async load(id: string) {
    const [j] = await this.o.db.select().from(mediaJobs).where(eq(mediaJobs.id, id)).limit(1);
    return j!;
  }
}

async function actor(tx: Tx, who: string, reason: string) {
  await tx.execute(sql`select set_config('drama.actor', ${who}, true), set_config('drama.reason', ${reason.slice(0, 300)}, true)`);
}
