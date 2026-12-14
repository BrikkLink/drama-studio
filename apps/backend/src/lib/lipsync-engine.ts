/**
 * Phase 4.8 — moteur des tâches de synchronisation labiale.
 *
 * Mêmes garanties que le moteur de génération 4.3, et il tourne DANS LA MÊME BOUCLE de travailleur (API ou
 * processus séparé) :
 *  - file PostgreSQL, bail par travailleur (`FOR UPDATE SKIP LOCKED`), reprise après arrêt brutal ;
 *  - états pending → preparing → running → completed / failed / canceled, transitions contrôlées et historisées
 *    par la base (`lipsync_job_events`) ;
 *  - compteur d'envois noté AVANT l'appel : chez un moteur SANS idempotence, une réponse perdue n'est jamais
 *    renvoyée automatiquement → « résultat inconnu », résolution explicite par l'utilisateur ;
 *  - erreurs temporaires relancées avec délais progressifs, erreurs définitives arrêtées ;
 *  - un résultat illisible n'est jamais affiché comme un succès.
 * Le résultat est un RAPPORT DE DONNÉES (moteur simulé) : aucune vidéo n'est produite ni présentée comme telle.
 */
import { randomUUID } from "node:crypto";
import { eq, lipsyncJobs, sql, type Database } from "@drama/database";
import { isSyncReport, providerError, type LipSyncInput, type LipSyncProvider, type ProviderError, type SyncReport } from "@drama/providers";
import type { LocalStorage } from "./storage.js";

type Tx = Parameters<Parameters<Database["transaction"]>[0]>[0];
type JobRow = typeof lipsyncJobs.$inferSelect;
export type LipSyncFault = "after_claim" | "after_submit_noted" | "after_submit";

export interface LipSyncEngineOptions {
  db: Database;
  registry: Map<string, LipSyncProvider>;
  storage: LocalStorage;
  workerId?: string;
  leaseMs: number;
  pollMs: number;
  backoffMs: number[];
  submitTimeoutMs: number;
  /** Tests : arrêt brutal simulé au point choisi. */
  fault?: (point: LipSyncFault, job: JobRow) => void | Promise<void>;
  log?: { warn: (o: object, m: string) => void; error: (o: object, m: string) => void };
}
export class LipSyncCrash extends Error { constructor(public point: LipSyncFault) { super(`arrêt simulé : ${point}`); } }

const withTimeout = <T>(p: Promise<T>, ms: number) => new Promise<T>((resolve, reject) => {
  const t = setTimeout(() => reject(Object.assign(new Error("délai dépassé"), { engineTimeout: true })), ms);
  p.then((v) => { clearTimeout(t); resolve(v); }, (e) => { clearTimeout(t); reject(e); });
});

export class LipSyncEngine {
  readonly workerId: string;
  constructor(private o: LipSyncEngineOptions) {
    this.workerId = o.workerId ?? `lipsync-${randomUUID().slice(0, 8)}`;
    if (o.leaseMs <= o.submitTimeoutMs) throw new Error("Le bail doit durer plus longtemps que le délai d'envoi");
  }

  async drain(max = 200) { let n = 0; while (n < max && (await this.step())) n++; return n; }

  /** Prend une tâche prête (bail libre ou expiré) et la fait avancer d'une étape. */
  async step(): Promise<boolean> {
    const claimed = await this.o.db.execute<{ id: string; prev: string | null }>(sql`
      with c as (select id, lease_owner as prev from lipsync_jobs
        where status in ('pending','preparing','running') and next_run_at <= now() and (lease_expires_at is null or lease_expires_at < now())
        order by next_run_at limit 1 for update skip locked)
      update lipsync_jobs j set lease_owner = ${this.workerId}, lease_expires_at = now() + make_interval(secs => ${this.o.leaseMs / 1000}), updated_at = now()
      from c where j.id = c.id returning j.id, c.prev`);
    const hit = claimed.rows[0];
    if (!hit) return false;
    const job = await this.load(hit.id);
    if (hit.prev) this.o.log?.warn({ job: job.id }, "Lip sync : reprise d'une tâche dont le bail avait expiré");
    await this.o.fault?.("after_claim", job);
    const adapter = this.o.registry.get(job.adapterId);
    if (job.cancelRequestedAt) { await this.cancel(job, adapter); return true; }
    if (job.deadlineAt.getTime() < Date.now()) { await this.fail(job, "deadline", "Délai maximal dépassé", "moteur"); return true; }
    if (!adapter) { await this.fail(job, "adapter_unavailable", "Ce moteur de lip sync n'est pas disponible sur ce serveur", "moteur"); return true; }
    if (job.status === "pending") await this.prepare(job, adapter, hit.prev ? "reprise (bail expiré)" : null);
    else if (job.status === "preparing") await this.resume(job, adapter);
    else await this.pollJob(job, adapter);
    return true;
  }

  // ------------------------------------------------------------ envoi

  private async prepare(job: JobRow, adapter: LipSyncProvider, reason: string | null) {
    await this.o.db.transaction(async (tx) => {
      await actor(tx, "worker", reason ?? `tentative ${job.attemptCount + 1}`);
      await tx.update(lipsyncJobs).set({ status: "preparing", attemptCount: job.attemptCount + 1, submitTries: 0, startedAt: job.startedAt ?? new Date() })
        .where(eq(lipsyncJobs.id, job.id));
    });
    await this.submit(await this.load(job.id), adapter);
  }

  /** Tâche trouvée en « préparation » : un envoi a peut-être eu lieu sans que sa réponse soit notée. */
  private async resume(job: JobRow, adapter: LipSyncProvider) {
    if (job.submitTries > 0 && !adapter.manifest.supportsIdempotency) return this.unknown(job, "réponse jamais reçue (arrêt ou délai pendant l'envoi)");
    return this.submit(job, adapter);
  }

  private async submit(job: JobRow, adapter: LipSyncProvider) {
    const input = await this.buildInput(job);
    if (!input) return this.fail(job, "input_unavailable", "Un fichier de la tâche n'est plus disponible", "moteur");
    await this.o.db.update(lipsyncJobs).set({ submitTries: sql`${lipsyncJobs.submitTries} + 1` }).where(eq(lipsyncJobs.id, job.id));
    await this.o.fault?.("after_submit_noted", job);
    let res;
    try {
      res = await withTimeout(adapter.submit(input, `${job.id}:${job.attemptCount}`), this.o.submitTimeoutMs);
    } catch (e) {
      const lost = (e as { engineTimeout?: boolean; simulatedLost?: boolean }).engineTimeout || (e as { simulatedLost?: boolean }).simulatedLost;
      if (lost && !adapter.manifest.supportsIdempotency) return this.unknown(job, "pas de réponse du moteur (la tâche a peut-être été exécutée)");
      return this.handleError(job, providerError(lost ? "timeout" : "unknown"));
    }
    await this.o.fault?.("after_submit", job);
    if (res.state === "failed") return this.handleError(job, res.error);
    if (res.state === "done") return this.complete(job, res.report, res.cost ?? null);
    await this.o.db.transaction(async (tx) => {
      await actor(tx, "worker", "tâche acceptée par le moteur");
      await tx.update(lipsyncJobs).set({ status: "running", remoteJobId: res.remoteJobId, nextRunAt: new Date(Date.now() + this.o.pollMs), leaseOwner: null, leaseExpiresAt: null })
        .where(eq(lipsyncJobs.id, job.id));
    });
  }

  private async pollJob(job: JobRow, adapter: LipSyncProvider) {
    if (!job.remoteJobId) return this.unknown(job, "identifiant de tâche distante perdu");
    let res;
    try { res = await withTimeout(adapter.poll(job.remoteJobId), this.o.submitTimeoutMs); } catch {
      return this.reschedule(job, this.o.pollMs, "poll_timeout", "Pas de réponse à l'interrogation : nouvel essai prévu", "running");
    }
    if (res.state === "running") return this.reschedule(job, this.o.pollMs, null, null, "running");
    if (res.state === "failed") return this.handleError(job, res.error);
    return this.complete(job, res.report, res.cost ?? null);
  }

  // ------------------------------------------------------------ issues

  private async complete(job: JobRow, report: SyncReport, cost: { currency: string; amount: number } | null) {
    if (!isSyncReport(report)) return this.fail(job, "invalid_result", "Rapport du moteur illisible : résultat refusé (jamais présenté comme un succès)", "worker", true);
    await this.o.db.transaction(async (tx) => {
      await actor(tx, "worker", "rapport reçu");
      if (job.status === "preparing") await tx.update(lipsyncJobs).set({ status: "running" }).where(eq(lipsyncJobs.id, job.id));
      await tx.update(lipsyncJobs).set({
        status: "completed", result: report, finishedAt: new Date(), leaseOwner: null, leaseExpiresAt: null, lastErrorCode: null, lastErrorMessage: null,
        actualAmount: cost ? String(cost.amount) : job.estimatedAmount, currency: cost?.currency ?? job.currency,
      }).where(eq(lipsyncJobs.id, job.id));
    });
  }

  private async handleError(job: JobRow, err: ProviderError) {
    const fresh = await this.load(job.id);
    if (err.retryable && fresh.attemptCount < fresh.maxAttempts) {
      const delay = this.o.backoffMs[Math.min(fresh.attemptCount - 1, this.o.backoffMs.length - 1)] ?? 1000;
      return this.reschedule(fresh, delay, err.code, err.message, "pending");
    }
    return this.fail(fresh, err.code, err.message, "worker", err.outcome === "executed");
  }

  private async unknown(job: JobRow, why: string) {
    await this.o.db.transaction(async (tx) => {
      await actor(tx, "worker", `résultat inconnu : ${why}`);
      await tx.update(lipsyncJobs).set({
        // Nouvelle incertitude : toute décision précédente (ex. « relancer ») est remise à zéro, une nouvelle est attendue.
        status: "failed", outcomeUnknown: true, unknownResolution: null, finishedAt: new Date(), leaseOwner: null, leaseExpiresAt: null,
        lastErrorCode: "unknown_outcome", lastErrorMessage: `Résultat inconnu : ${why}. Aucun nouvel envoi automatique — vérifie chez le moteur puis choisis.`,
      }).where(eq(lipsyncJobs.id, job.id));
    });
  }

  private async fail(job: JobRow, code: string, message: string, who: string, _executed = false) {
    await this.o.db.transaction(async (tx) => {
      await actor(tx, who, message);
      await tx.update(lipsyncJobs).set({ status: "failed", finishedAt: new Date(), leaseOwner: null, leaseExpiresAt: null, lastErrorCode: code, lastErrorMessage: message })
        .where(eq(lipsyncJobs.id, job.id));
    });
  }

  private async cancel(job: JobRow, adapter: LipSyncProvider | undefined) {
    let note = "annulée avant tout envoi";
    if (job.remoteJobId && adapter?.cancel) {
      const r = await adapter.cancel(job.remoteJobId).catch(() => ({ confirmed: false }));
      note = r.confirmed ? "annulation confirmée par le moteur" : "annulée localement ; le moteur n'a pas confirmé l'arrêt";
    } else if (job.submitTries > 0) note = "annulée localement ; un envoi a peut-être été reçu";
    await this.o.db.transaction(async (tx) => {
      await actor(tx, "worker", note);
      await tx.update(lipsyncJobs).set({ status: "canceled", finishedAt: new Date(), leaseOwner: null, leaseExpiresAt: null, lastErrorCode: "canceled", lastErrorMessage: note })
        .where(eq(lipsyncJobs.id, job.id));
    });
  }

  private async reschedule(job: JobRow, delayMs: number, code: string | null, message: string | null, status: "pending" | "running") {
    await this.o.db.transaction(async (tx) => {
      await actor(tx, "worker", message ?? "nouvelle interrogation");
      await tx.update(lipsyncJobs).set({
        status, nextRunAt: new Date(Date.now() + delayMs), leaseOwner: null, leaseExpiresAt: null,
        ...(code ? { lastErrorCode: code, lastErrorMessage: message } : {}),
      }).where(eq(lipsyncJobs.id, job.id));
    });
  }

  // ------------------------------------------------------------ entrées

  /** Entrées FIGÉES à la création ; l'audio est relu depuis l'Asset Vault (même compte, non archivé). */
  private async buildInput(job: JobRow): Promise<LipSyncInput | null> {
    const i = job.input as { track: LipSyncInput["track"]; audioAssetVersionId: string | null; params?: Record<string, unknown> };
    let audio: LipSyncInput["audio"] = null;
    if (i.audioAssetVersionId) {
      const rows = (await this.o.db.execute<{ storage_key: string; mime_type: string; duration_ms: number | null }>(sql`
        select v.storage_key, v.mime_type, v.duration_ms from asset_versions v join assets a on a.id = v.asset_id
        where v.id = ${i.audioAssetVersionId} and a.owner_id = ${job.ownerId} and a.archived_at is null`)).rows;
      if (!rows[0]) return null;
      const chunks: Buffer[] = [];
      for await (const c of this.o.storage.open(rows[0].storage_key)) chunks.push(c as Buffer);
      audio = { mime: rows[0].mime_type, bytes: Uint8Array.from(Buffer.concat(chunks)), durationMs: rows[0].duration_ms };
    }
    return { modelId: job.modelId, track: i.track, audio, video: null, params: i.params ?? {} };
  }

  private async load(id: string) {
    const [j] = await this.o.db.select().from(lipsyncJobs).where(eq(lipsyncJobs.id, id)).limit(1);
    return j!;
  }
}

async function actor(tx: Tx, who: string, reason: string) {
  await tx.execute(sql`select set_config('drama.actor', ${who}, true), set_config('drama.reason', ${reason.slice(0, 300)}, true)`);
}
