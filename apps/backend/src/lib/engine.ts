/**
 * Moteur de génération (phase 4.3) — file de tâches stockée dans PostgreSQL.
 *
 * Cycle d'une demande : queued → preparing → running → succeeded | failed | cancelled
 * (transitions validées et historisées par un déclencheur PostgreSQL, voir migration 0006).
 *
 * Garanties (chaque point est couvert par un test d'interruption) :
 *  1. Un seul travailleur à la fois par demande : « bail » (lease) pris avec FOR UPDATE SKIP LOCKED ;
 *     un bail expiré (travailleur mort) est repris par un autre.
 *  2. Garde de bail (fencing) : toute écriture après un appel au fournisseur vérifie, ligne verrouillée,
 *     que le bail est toujours le nôtre ; sinon on n'écrit rien (un autre a repris la main).
 *  3. Aucune double exécution : la tentative et sa clé de soumission sont enregistrées AVANT l'appel.
 *     Réponse perdue (plantage, délai dépassé) → on redemande avec la MÊME clé (le fournisseur ne relance rien).
 *     Si le fournisseur ne gère pas l'idempotence, on ne renvoie JAMAIS à l'aveugle : échec « issue inconnue ».
 *  4. Aucune double facturation ni double résultat : fichiers adressés par contenu, résultats uniques par position,
 *     un seul coût réel par tentative (index uniques) ; état + résultats + coût dans UNE transaction.
 *  5. Erreurs temporaires : nouvel essai avec délais progressifs (ou délai imposé par le fournisseur) ;
 *     erreurs définitives : échec immédiat. Délai d'expiration par tentative et échéance globale.
 *  6. Autorisations revérifiées à chaque préparation : clé du fournisseur du PROPRIÉTAIRE, fichiers de référence
 *     du propriétaire, budget.
 */
import { randomUUID } from "node:crypto";
import { Readable } from "node:stream";
import {
  and, assetVersions, assets, costRecords, eq, generationAttempts, generationRequests, generationResults, isNull, sql,
  type Database,
} from "@drama/database";
import { providerError, redactSecret, type GenerationProvider, type ProviderError, type ResultFile } from "@drama/providers";
import { CredentialDecryptError } from "./crypto.js";
import { evaluateBudgets, budgetMessage } from "./budgets.js";
import { HttpError } from "./errors.js";
import { detectMedia, probeMedia } from "./media.js";
import { resolveUsableCredential, type ProvidersContext } from "./providers.js";
import type { LocalStorage } from "./storage.js";

type Tx = Parameters<Parameters<Database["transaction"]>[0]>[0];
type RequestRow = typeof generationRequests.$inferSelect;
type AttemptRow = typeof generationAttempts.$inferSelect;

/** Points où les tests simulent un arrêt brutal du processus. */
export type FaultPoint =
  | "after_claim" | "after_attempt_created" | "after_submit" | "after_submit_recorded"
  | "after_poll_done" | "before_finalize_commit" | "after_finalize_commit";
export class SimulatedCrash extends Error { constructor(public point: FaultPoint) { super(`arrêt simulé : ${point}`); } }

export interface EngineOptions {
  db: Database;
  providers: ProvidersContext;
  storage: LocalStorage;
  workerId?: string;
  leaseMs: number;
  pollMs: number;
  backoffMs: number[];
  submitTimeoutMs: number;
  attemptTimeoutMs: number;
  maxSubmitTries?: number;
  tickMs?: number;
  /** Tests uniquement : lève SimulatedCrash au point choisi (simule la mort du processus). */
  fault?: (point: FaultPoint, request: RequestRow) => void | Promise<void>;
  log?: { info: (o: object, m: string) => void; warn: (o: object, m: string) => void; error: (o: object, m: string) => void };
}

const withTimeout = <T>(p: Promise<T>, ms: number) => new Promise<T>((resolve, reject) => {
  const t = setTimeout(() => reject(Object.assign(new Error("délai dépassé"), { engineTimeout: true })), ms);
  p.then((v) => { clearTimeout(t); resolve(v); }, (e) => { clearTimeout(t); reject(e); });
});

export class GenerationEngine {
  readonly workerId: string;
  private running = false;
  private loop: Promise<void> | null = null;
  private wake: (() => void) | null = null;

  constructor(private o: EngineOptions) {
    this.workerId = o.workerId ?? `worker-${randomUUID().slice(0, 8)}`;
    if (o.leaseMs <= o.submitTimeoutMs) throw new Error("Le bail doit durer plus longtemps que le délai de soumission");
  }

  // ------------------------------------------------------------ boucle

  start() {
    if (this.running) return;
    this.running = true;
    this.loop = (async () => {
      while (this.running) {
        let worked = false;
        try { worked = await this.step(); } catch (e) {
          this.o.log?.error({ code: (e as { code?: string }).code, worker: this.workerId }, "Moteur : erreur inattendue (la demande sera reprise)");
        }
        if (!worked && this.running) await new Promise<void>((r) => { this.wake = r; setTimeout(r, this.o.tickMs ?? 1000); });
      }
    })();
  }

  /** Arrêt propre : termine l'étape en cours, n'en commence pas d'autre. */
  async stop() {
    this.running = false;
    this.wake?.();
    await this.loop;
  }

  /** Traite toutes les demandes prêtes jusqu'à ce qu'il n'y en ait plus (tests). */
  async drain(maxSteps = 500) {
    let steps = 0;
    while (steps < maxSteps && (await this.step())) steps++;
    return steps;
  }

  // ------------------------------------------------------------ une étape

  /** Prend une demande prête (bail libre ou expiré) et la fait avancer d'une étape. */
  async step(): Promise<boolean> {
    const claimed = await this.o.db.execute<{ id: string; prev_lease: string | null }>(sql`
      with c as (
        select id, lease_owner as prev_lease from generation_requests
        where status in ('queued','preparing','running') and next_run_at <= now()
          and (lease_expires_at is null or lease_expires_at < now())
        order by next_run_at limit 1 for update skip locked)
      update generation_requests r
      set lease_owner = ${this.workerId}, lease_expires_at = now() + make_interval(secs => ${this.o.leaseMs / 1000}), updated_at = now()
      from c where r.id = c.id
      returning r.id, c.prev_lease`);
    const hit = claimed.rows[0];
    if (!hit) return false;
    const req = await this.load(hit.id);
    if (hit.prev_lease) this.o.log?.warn({ request: req.id, worker: this.workerId }, "Moteur : reprise d'une demande dont le bail avait expiré");
    await this.o.fault?.("after_claim", req);
    const reason = hit.prev_lease ? "reprise après arrêt d'un travailleur (bail expiré)" : null;

    if (req.cancelRequestedAt) { await this.finishCancelled(req, reason); return true; }
    if (req.deadlineAt.getTime() < Date.now()) { await this.failDeadline(req); return true; }
    if (req.status === "queued") await this.prepareAndSubmit(req, reason);
    else if (req.status === "preparing") await this.resubmit(req, reason);
    else if (req.status === "running") await this.pollRunning(req);
    return true;
  }

  // ------------------------------------------------------------ préparation et soumission

  private async prepareAndSubmit(req: RequestRow, reason: string | null) {
    const adapter = this.o.providers.registry.get(req.adapterId);
    if (!adapter) return this.failDefinitive(req, null, "adapter_unavailable", "Ce fournisseur n'est plus disponible sur ce serveur");

    // Autorisations et budget revérifiés AVANT toute dépense.
    let apiKey: string;
    try { apiKey = (await resolveUsableCredential(this.o.db, this.o.providers, req.ownerId, req.adapterId)).apiKey; } catch (e) {
      if (e instanceof HttpError || e instanceof CredentialDecryptError) {
        return this.failDefinitive(req, null, "provider_blocked", "Fournisseur bloqué ou non configuré pour ce compte (clé absente, refusée ou illisible)");
      }
      throw e;
    }
    const refs = await this.loadReferences(req);
    if (refs === null) return this.failDefinitive(req, null, "reference_unavailable", "Une image de référence n'est plus disponible");

    const attempt = await this.o.db.transaction(async (tx) => {
      const r = await this.lockOwned(tx, req.id);
      if (!r || r.status !== "queued") return null;
      if (!r.budgetOverride) {
        const est = await tx.execute<{ amount: string | null }>(sql`select amount from cost_records where request_id = ${r.id} and type = 'estimated'`);
        const amount = est.rows[0]?.amount === null || est.rows[0]?.amount === undefined ? null : Number(est.rows[0].amount);
        const checks = await evaluateBudgets(tx, r.ownerId, { projectId: r.projectId, episodeId: r.episodeId }, r.costNature, amount, { lock: true, excludeRequestId: r.id });
        if (checks.some((c) => c.exceeded)) {
          await this.actor(tx, "worker", "budget dépassé au moment de lancer");
          await tx.update(generationRequests).set({
            status: "failed", finishedAt: new Date(), lastErrorCode: "budget_exceeded", lastErrorMessage: budgetMessage(checks), leaseOwner: null, leaseExpiresAt: null,
          }).where(eq(generationRequests.id, r.id));
          return null;
        }
      }
      const attemptNo = r.attemptCount + 1;
      await this.actor(tx, "worker", reason ?? `tentative ${attemptNo}`);
      await tx.update(generationRequests).set({ status: "preparing", attemptCount: attemptNo, startedAt: r.startedAt ?? new Date() })
        .where(eq(generationRequests.id, r.id));
      const [a] = await tx.insert(generationAttempts).values({
        requestId: r.id, attemptNo, submitKey: `${r.id}:${attemptNo}`, workerId: this.workerId, status: "submitting",
      }).returning();
      return a!;
    });
    if (!attempt) return;
    await this.o.fault?.("after_attempt_created", req);
    await this.submit(req, attempt, adapter, apiKey, refs);
  }

  /** Demande trouvée en « préparation » : la tentative a été enregistrée mais sa réponse n'a jamais été notée. */
  private async resubmit(req: RequestRow, reason: string | null) {
    const adapter = this.o.providers.registry.get(req.adapterId);
    const attempt = await this.openAttempt(req.id);
    if (!adapter || !attempt) return this.failDefinitive(req, attempt, "adapter_unavailable", "Ce fournisseur n'est plus disponible sur ce serveur");
    if (!adapter.manifest.supportsIdempotency) {
      // Renvoyer pourrait lancer (et facturer) une seconde exécution : on s'arrête et on le dit.
      return this.failDefinitive(req, attempt, "unknown_outcome",
        "Issue de l'envoi inconnue et ce fournisseur ne protège pas contre les doublons : relance manuelle à décider");
    }
    if (attempt.submitTries >= (this.o.maxSubmitTries ?? 3)) {
      return this.handleFailure(req, attempt, providerError("timeout"));
    }
    let apiKey: string;
    try { apiKey = (await resolveUsableCredential(this.o.db, this.o.providers, req.ownerId, req.adapterId)).apiKey; } catch {
      return this.failDefinitive(req, attempt, "provider_blocked", "Fournisseur bloqué ou non configuré pour ce compte");
    }
    const refs = await this.loadReferences(req);
    if (refs === null) return this.failDefinitive(req, attempt, "reference_unavailable", "Une image de référence n'est plus disponible");
    if (reason) this.o.log?.info({ request: req.id }, "Moteur : nouvel envoi avec la même clé (aucune nouvelle exécution)");
    await this.submit(req, attempt, adapter, apiKey, refs);
  }

  private async submit(req: RequestRow, attempt: AttemptRow, adapter: GenerationProvider, apiKey: string, refs: Array<{ mime: string; bytes: Uint8Array }>) {
    // Le compteur d'envois est noté AVANT l'appel (borne les renvois même en cas de plantages répétés).
    await this.o.db.update(generationAttempts).set({ submitTries: sql`${generationAttempts.submitTries} + 1` }).where(eq(generationAttempts.id, attempt.id));
    let result;
    try {
      result = await withTimeout(adapter.submit({ apiKey }, {
        modelId: req.modelId, prompt: req.renderedPrompt, params: req.params as Record<string, unknown>, referenceImages: refs,
      }, attempt.submitKey), this.o.submitTimeoutMs);
    } catch (e) {
      if ((e as { engineTimeout?: boolean }).engineTimeout) {
        // Réponse inconnue : on garde la tentative ouverte et on redemandera avec la même clé.
        return this.reschedule(req, this.o.backoffMs[0] ?? 1000, "timeout", "Pas de réponse du fournisseur à temps : nouvel envoi avec la même clé prévu");
      }
      return this.handleFailure(req, attempt, this.safeClassify(adapter, e, apiKey));
    }
    await this.o.fault?.("after_submit", req);
    if (result.state === "failed") return this.handleFailure(req, attempt, result.error);
    if (result.state === "done") return this.finalize(req, attempt, result.files, result.cost?.amount ?? null);
    await this.o.db.transaction(async (tx) => {
      const r = await this.lockOwned(tx, req.id);
      if (!r || r.status !== "preparing") return;
      await this.actor(tx, "worker", "accepté par le fournisseur");
      await tx.update(generationAttempts).set({ status: "running", remoteJobId: result.remoteJobId, submittedAt: new Date() })
        .where(eq(generationAttempts.id, attempt.id));
      await tx.update(generationRequests).set({ status: "running", nextRunAt: new Date(Date.now() + this.o.pollMs), leaseOwner: null, leaseExpiresAt: null })
        .where(eq(generationRequests.id, r.id));
    });
    await this.o.fault?.("after_submit_recorded", req);
  }

  // ------------------------------------------------------------ suivi des tâches asynchrones

  private async pollRunning(req: RequestRow) {
    const adapter = this.o.providers.registry.get(req.adapterId);
    const attempt = await this.openAttempt(req.id);
    if (!adapter || !attempt?.remoteJobId) return this.failDefinitive(req, attempt, "adapter_unavailable", "Ce fournisseur n'est plus disponible sur ce serveur");
    let apiKey: string;
    try { apiKey = (await resolveUsableCredential(this.o.db, this.o.providers, req.ownerId, req.adapterId)).apiKey; } catch {
      return this.failDefinitive(req, attempt, "provider_blocked", "Fournisseur bloqué ou non configuré pour ce compte");
    }
    // Tâche bloquée chez le fournisseur : au-delà du délai, on l'annule (si possible) et on la considère perdue.
    if (attempt.submittedAt && Date.now() - attempt.submittedAt.getTime() > this.o.attemptTimeoutMs) {
      if (adapter.manifest.supportsCancel && adapter.cancel) await adapter.cancel({ apiKey }, attempt.remoteJobId).catch(() => undefined);
      return this.handleFailure(req, attempt, providerError("timeout"), { abandon: true });
    }
    let r;
    try { r = await withTimeout(adapter.poll({ apiKey }, attempt.remoteJobId), this.o.submitTimeoutMs); } catch (e) {
      if ((e as { engineTimeout?: boolean }).engineTimeout) return this.reschedule(req, this.o.pollMs, null, null);
      return this.handleFailure(req, attempt, this.safeClassify(adapter, e, apiKey));
    }
    if (r.state === "running") return this.reschedule(req, this.o.pollMs, null, null);
    await this.o.fault?.("after_poll_done", req);
    if (r.state === "failed") return this.handleFailure(req, attempt, r.error);
    return this.finalize(req, attempt, r.files, r.cost?.amount ?? null);
  }

  // ------------------------------------------------------------ fin réussie

  private async finalize(req: RequestRow, attempt: AttemptRow, files: ResultFile[], reportedCost: number | null) {
    if (files.length === 0) return this.handleFailure(req, attempt, providerError("incomplete_result"));
    // 1) Fichiers vérifiés (vrai format, bon type) et rangés dans le stockage adressé par contenu (idempotent).
    const stored: Array<{ sha256: string; storageKey: string; size: number; mime: string; format: string; kind: string; probe: Awaited<ReturnType<typeof probeMedia>> }> = [];
    for (const f of files) {
      const temp = await this.o.storage.writeTemp(Readable.from(Buffer.from(f.bytes)));
      try {
        const media = await detectMedia(temp.tempPath);
        const expected = req.kind === "voice" ? "audio" : req.kind;
        if (!media || media.kind !== expected || temp.size === 0) {
          await this.o.storage.discard(temp.tempPath);
          return this.handleFailure(req, attempt, providerError("invalid_result"));
        }
        const probe = await probeMedia(temp.tempPath);
        const storageKey = await this.o.storage.commit(temp.tempPath, temp.sha256);
        stored.push({ sha256: temp.sha256, storageKey, size: temp.size, mime: media.mime, format: media.format, kind: media.kind, probe });
      } catch (e) { await this.o.storage.discard(temp.tempPath); throw e; }
    }

    // 2) Une seule transaction : assets, résultats, coût réel, tentative et demande terminées.
    await this.o.db.transaction(async (tx) => {
      const r = await this.lockOwned(tx, req.id);
      if (!r || !["preparing", "running"].includes(r.status)) return;
      const tpl = (await tx.execute<{ name: string }>(sql`select name from prompt_templates where id = ${r.templateId}`)).rows[0]?.name ?? "Génération";
      for (const [position, s] of stored.entries()) {
        // Même contenu déjà dans l'Asset Vault de CE compte → on le réutilise (aucune copie).
        const existing = await tx.select({ assetId: assetVersions.assetId, id: assetVersions.id }).from(assetVersions)
          .innerJoin(assets, eq(assets.id, assetVersions.assetId))
          .where(and(eq(assetVersions.sha256, s.sha256), eq(assets.ownerId, r.ownerId), isNull(assets.archivedAt))).limit(1);
        let assetId: string; let versionId: string;
        if (existing[0]) { assetId = existing[0].assetId; versionId = existing[0].id; } else {
          const [a] = await tx.insert(assets).values({
            ownerId: r.ownerId, projectId: r.projectId, name: `${tpl} — ${new Date().toISOString().slice(0, 16).replace("T", " ")}`.slice(0, 200),
            kind: s.kind as "image" | "video" | "audio", sourceProvider: `${r.adapterId}/${r.modelId}`,
            generationParams: { generationId: r.id, attemptNo: attempt.attemptNo, templateVersionId: r.templateVersionId, simulated: r.costNature === "simulated" },
            validationStatus: "draft",
          }).returning();
          const [v] = await tx.insert(assetVersions).values({
            assetId: a!.id, version: 1, sha256: s.sha256, storageKey: s.storageKey, originalName: `generation-${r.id.slice(0, 8)}-${position}.${s.format}`,
            mimeType: s.mime, format: s.format as never, sizeBytes: s.size, width: s.probe.width, height: s.probe.height, durationMs: s.probe.durationMs,
            metadata: s.probe.raw ? { probe: s.probe.raw } : {},
          }).returning();
          assetId = a!.id; versionId = v!.id;
        }
        await tx.insert(generationResults).values({ requestId: r.id, attemptId: attempt.id, position, assetId, assetVersionId: versionId })
          .onConflictDoNothing();
      }
      await this.recordActualCost(tx, r, attempt, reportedCost);
      await tx.update(generationAttempts).set({ status: "succeeded", finishedAt: new Date(), submittedAt: attempt.submittedAt ?? new Date() })
        .where(eq(generationAttempts.id, attempt.id));
      await this.actor(tx, "worker", "résultat reçu");
      if (r.status === "preparing") await tx.update(generationRequests).set({ status: "running" }).where(eq(generationRequests.id, r.id));
      await this.o.fault?.("before_finalize_commit", r);
      await tx.update(generationRequests).set({
        status: "succeeded", finishedAt: new Date(), leaseOwner: null, leaseExpiresAt: null, lastErrorCode: null, lastErrorMessage: null,
      }).where(eq(generationRequests.id, r.id));
    });
    await this.o.fault?.("after_finalize_commit", req);
  }

  /** Coût réel d'une tentative : celui rapporté par le fournisseur, sinon le prix publié × quantité, sinon inconnu. Jamais deux fois. */
  private async recordActualCost(tx: Tx, r: RequestRow, attempt: AttemptRow, reported: number | null) {
    const est = (await tx.execute<{ amount: string | null; unit: string | null; quantity: string | null; source: string }>(sql`
      select amount, unit, quantity, source from cost_records where request_id = ${r.id} and type = 'estimated'`)).rows[0];
    const amount = reported !== null ? reported : est?.amount !== null && est?.amount !== undefined ? Number(est.amount) : null;
    const source = reported !== null ? "reported" : amount !== null ? "published" : "unknown";
    await tx.insert(costRecords).values({
      ownerId: r.ownerId, requestId: r.id, attemptId: attempt.id, projectId: r.projectId, episodeId: r.episodeId,
      adapterId: r.adapterId, modelId: r.modelId, type: "actual", nature: r.costNature,
      amount: amount === null ? null : String(amount), unit: est?.unit ?? null, quantity: est?.quantity ?? null, source,
    }).onConflictDoNothing();
  }

  // ------------------------------------------------------------ échecs, reprises, annulations

  private async handleFailure(req: RequestRow, attempt: AttemptRow | null, err: ProviderError, opts: { abandon?: boolean } = {}) {
    await this.o.db.transaction(async (tx) => {
      const r = await this.lockOwned(tx, req.id);
      if (!r || !["preparing", "running"].includes(r.status)) return;
      if (attempt) {
        await tx.update(generationAttempts).set({
          status: opts.abandon ? "abandoned" : "failed", finishedAt: new Date(), errorCode: err.code, errorMessage: err.message, retryable: err.retryable,
        }).where(and(eq(generationAttempts.id, attempt.id), sql`${generationAttempts.finishedAt} is null`));
      }
      const delay = Math.max((err.retryAfterSec ?? 0) * 1000, this.o.backoffMs[Math.min(r.attemptCount - 1, this.o.backoffMs.length - 1)] ?? 1000);
      const canRetry = err.retryable && r.attemptCount < r.maxAttempts && Date.now() + delay < r.deadlineAt.getTime();
      if (canRetry) {
        await this.actor(tx, "worker", `erreur temporaire (${err.code}) : nouvel essai dans ${Math.round(delay / 1000)} s`);
        await tx.update(generationRequests).set({
          status: "queued", nextRunAt: new Date(Date.now() + delay), lastErrorCode: err.code, lastErrorMessage: err.message, leaseOwner: null, leaseExpiresAt: null,
        }).where(eq(generationRequests.id, r.id));
      } else {
        await this.actor(tx, "worker", err.retryable ? `essais épuisés (${err.code})` : `erreur définitive (${err.code})`);
        await tx.update(generationRequests).set({
          status: "failed", finishedAt: new Date(), lastErrorCode: err.code, lastErrorMessage: err.message, leaseOwner: null, leaseExpiresAt: null,
        }).where(eq(generationRequests.id, r.id));
      }
    });
  }

  private async failDefinitive(req: RequestRow, attempt: AttemptRow | null, code: string, message: string) {
    await this.o.db.transaction(async (tx) => {
      const r = await this.lockOwned(tx, req.id);
      if (!r || !["queued", "preparing", "running"].includes(r.status)) return;
      if (attempt) {
        await tx.update(generationAttempts).set({ status: "abandoned", finishedAt: new Date(), errorCode: code, errorMessage: message, retryable: false })
          .where(and(eq(generationAttempts.id, attempt.id), sql`${generationAttempts.finishedAt} is null`));
      }
      await this.actor(tx, "worker", `erreur définitive (${code})`);
      await tx.update(generationRequests).set({ status: "failed", finishedAt: new Date(), lastErrorCode: code, lastErrorMessage: message, leaseOwner: null, leaseExpiresAt: null })
        .where(eq(generationRequests.id, r.id));
    });
  }

  private async failDeadline(req: RequestRow) {
    await this.cancelRemote(req);
    await this.failDefinitive(req, await this.openAttempt(req.id), "deadline", "Échéance dépassée : la génération a pris trop de temps");
  }

  private async finishCancelled(req: RequestRow, reason: string | null) {
    await this.cancelRemote(req);
    await this.o.db.transaction(async (tx) => {
      const r = await this.lockOwned(tx, req.id);
      if (!r || !["queued", "preparing", "running"].includes(r.status)) return;
      await tx.update(generationAttempts).set({ status: "abandoned", finishedAt: new Date(), errorCode: "cancelled", errorMessage: "Annulée par l'utilisateur", retryable: false })
        .where(and(eq(generationAttempts.requestId, r.id), sql`${generationAttempts.finishedAt} is null`));
      await this.actor(tx, "worker", reason ?? "annulation demandée par l'utilisateur");
      await tx.update(generationRequests).set({ status: "cancelled", finishedAt: new Date(), leaseOwner: null, leaseExpiresAt: null })
        .where(eq(generationRequests.id, r.id));
    });
  }

  private async cancelRemote(req: RequestRow) {
    const adapter = this.o.providers.registry.get(req.adapterId);
    const attempt = await this.openAttempt(req.id);
    if (!adapter?.cancel || !adapter.manifest.supportsCancel || !attempt?.remoteJobId) return;
    try {
      const { apiKey } = await resolveUsableCredential(this.o.db, this.o.providers, req.ownerId, req.adapterId);
      await adapter.cancel({ apiKey }, attempt.remoteJobId);
    } catch { /* annulation au mieux */ }
  }

  /** Remet à plus tard sans changer d'état (tâche asynchrone en cours, ou réponse perdue à redemander). */
  private async reschedule(req: RequestRow, delayMs: number, code: string | null, message: string | null) {
    await this.o.db.transaction(async (tx) => {
      const r = await this.lockOwned(tx, req.id);
      if (!r) return;
      await tx.update(generationRequests).set({
        nextRunAt: new Date(Date.now() + delayMs), leaseOwner: null, leaseExpiresAt: null,
        ...(code ? { lastErrorCode: code, lastErrorMessage: message } : {}),
      }).where(eq(generationRequests.id, r.id));
    });
  }

  // ------------------------------------------------------------ outils

  private async load(id: string) {
    const [r] = await this.o.db.select().from(generationRequests).where(eq(generationRequests.id, id)).limit(1);
    return r!;
  }

  /** Verrouille la demande et vérifie que NOTRE bail est toujours valide (sinon : null, on n'écrit rien). */
  private async lockOwned(tx: Tx, id: string) {
    const [r] = await tx.select().from(generationRequests).where(eq(generationRequests.id, id)).for("update");
    if (!r || r.leaseOwner !== this.workerId) return null;
    return r;
  }

  private async openAttempt(requestId: string) {
    const [a] = await this.o.db.select().from(generationAttempts)
      .where(and(eq(generationAttempts.requestId, requestId), isNull(generationAttempts.finishedAt)))
      .orderBy(sql`${generationAttempts.attemptNo} desc`).limit(1);
    return a ?? null;
  }

  /** Fichiers de référence : seulement des versions appartenant au propriétaire de la demande, non archivées. */
  private async loadReferences(req: RequestRow): Promise<Array<{ mime: string; bytes: Uint8Array }> | null> {
    const ids = (req.referenceAssetVersionIds as string[]) ?? [];
    if (!ids.length) return [];
    const rows = await this.o.db.execute<{ id: string; storage_key: string; mime_type: string }>(sql`
      select v.id, v.storage_key, v.mime_type from asset_versions v join assets a on a.id = v.asset_id
      where v.id in ${ids} and a.owner_id = ${req.ownerId} and a.archived_at is null`);
    if (rows.rows.length !== ids.length) return null;
    const out: Array<{ mime: string; bytes: Uint8Array }> = [];
    for (const id of ids) {
      const row = rows.rows.find((x) => x.id === id)!;
      const chunks: Buffer[] = [];
      for await (const c of this.o.storage.open(row.storage_key)) chunks.push(c as Buffer);
      out.push({ mime: row.mime_type, bytes: Uint8Array.from(Buffer.concat(chunks)) });
    }
    return out;
  }

  private safeClassify(adapter: GenerationProvider, err: unknown, apiKey: string): ProviderError {
    let e: ProviderError;
    try { e = adapter.classifyError(err); } catch { e = providerError("unknown"); }
    return { ...e, message: redactSecret(e.message, apiKey) };
  }

  private async actor(tx: Tx, actor: string, reason: string) {
    await tx.execute(sql`select set_config('drama.actor', ${actor}, true), set_config('drama.reason', ${reason.slice(0, 300)}, true)`);
  }
}


