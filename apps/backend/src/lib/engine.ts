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
 *  7. Phase 4.5 bis — annulation PRÉCISE (generation_requests.cancel_state) : avant envoi · annulée chez le fournisseur
 *     (confirmé) · suivi local arrêté puis OBSERVATION en lecture seule de la tâche distante · terminée malgré l'annulation
 *     (coût dû, résultat gardé en brouillon) · échouée après l'annulation · issue distante inconnue.
 *  8. Phase 4.5 bis — fournisseur qui débite à l'acceptation : un échec après acceptation garde le débit annoncé et ouvre
 *     un remboursement « inconnu » (jamais déduit tant que l'utilisateur ne l'a pas constaté).
 *  9. Phase 4.5 bis — vidéos reçues sur disque (fichier temporaire) et importées en flux : jamais entières en mémoire.
 */
import { createReadStream } from "node:fs";
import { readdir, rm, stat } from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { Readable } from "node:stream";
import {
  and, costRecords, eq, generationAttempts, generationEvents, generationRequests, generationResults, isNull, refundRecords, sql,
  type Database,
} from "@drama/database";
import { providerError, redactSecret, type Credential, type GenerationProvider, type ProviderError, type ResultFile } from "@drama/providers";
import { CredentialDecryptError } from "./crypto.js";
import { evaluateBudgets, budgetMessage } from "./budgets.js";
import { HttpError } from "./errors.js";
import { ImportRejected, type AssetImporter, type StagedFile } from "./asset-import.js";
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
  /** Circuit unique d'entrée dans l'Asset Vault (partagé avec l'import manuel). */
  importer: AssetImporter;
  workerId?: string;
  leaseMs: number;
  pollMs: number;
  backoffMs: number[];
  submitTimeoutMs: number;
  attemptTimeoutMs: number;
  maxSubmitTries?: number;
  tickMs?: number;
  /** Dossier des téléchargements de vidéos en cours (nettoyé au démarrage des fichiers abandonnés). */
  downloadDir?: string;
  /**
   * Phase 4.8 — autres files traitées dans la MÊME boucle de travailleur (ex. tâches de lip sync) : une étape de
   * chacune à chaque tour, mêmes baux, même arrêt propre.
   */
  companions?: Array<{ step(): Promise<boolean> }>;
  /** Services à boucle PROPRE démarrés et arrêtés avec ce travailleur (ex. worker média : un long rendu ne bloque pas les générations). */
  services?: Array<{ start(): void; stop(): Promise<void> }>;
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
    for (const s of this.o.services ?? []) s.start();
    void this.sweepDownloads().catch(() => undefined);
    this.loop = (async () => {
      while (this.running) {
        let worked = false;
        try { worked = await this.step(); } catch (e) {
          this.o.log?.error({ code: (e as { code?: string }).code, worker: this.workerId }, "Moteur : erreur inattendue (la demande sera reprise)");
        }
        for (const c of this.o.companions ?? []) {
          try { worked = (await c.step()) || worked; } catch (e) {
            this.o.log?.error({ code: (e as { code?: string }).code, worker: this.workerId }, "Moteur : erreur inattendue d'une file associée (la tâche sera reprise)");
          }
        }
        if (!worked && this.running) await new Promise<void>((r) => { this.wake = r; setTimeout(r, this.o.tickMs ?? 1000); });
      }
    })();
  }

  /** Arrêt propre : termine l'étape en cours, n'en commence pas d'autre. */
  async stop() {
    this.running = false;
    this.wake?.();
    await Promise.all([this.loop, ...(this.o.services ?? []).map((s) => s.stop())]);
  }

  /**
   * Supprime les téléchargements abandonnés (plus vieux que `maxAgeMs`) : fichiers partiels d'une tâche terminée,
   * annulée ou dont le travailleur s'est arrêté. Les téléchargements récents sont gardés (reprise possible).
   */
  async sweepDownloads(maxAgeMs = 24 * 3600_000) {
    const dir = this.o.downloadDir;
    if (!dir) return 0;
    let removed = 0;
    for (const name of await readdir(dir).catch(() => [] as string[])) {
      if (!/^[A-Za-z0-9_-]{1,120}\.(part|meta\.json|done)$/.test(name)) continue;
      const st = await stat(path.join(dir, name)).catch(() => null);
      if (st && Date.now() - st.mtimeMs > maxAgeMs) { await rm(path.join(dir, name), { force: true }); removed++; }
    }
    return removed;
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
        where (status in ('queued','preparing','running') or (status = 'cancelled' and cancel_state = 'watching')) and next_run_at <= now()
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

    if (req.status === "cancelled") { await this.observeAfterCancel(req); return true; }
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
    let cred: Credential;
    try { cred = (await resolveUsableCredential(this.o.db, this.o.providers, req.ownerId, req.adapterId)).credential; } catch (e) {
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
        const est = await tx.execute<{ amount: string | null; currency: string }>(sql`select amount, currency from cost_records where request_id = ${r.id} and type = 'estimated'`);
        const amount = est.rows[0]?.amount === null || est.rows[0]?.amount === undefined ? null : Number(est.rows[0].amount);
        const checks = await evaluateBudgets(tx, r.ownerId, { projectId: r.projectId, episodeId: r.episodeId }, r.costNature, amount, { lock: true, excludeRequestId: r.id, currency: est.rows[0]?.currency });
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
    await this.submit(req, attempt, adapter, cred, refs);
  }

  /** Demande trouvée en « préparation » : la tentative a été enregistrée mais sa réponse n'a jamais été notée. */
  private async resubmit(req: RequestRow, reason: string | null) {
    const adapter = this.o.providers.registry.get(req.adapterId);
    const attempt = await this.openAttempt(req.id);
    if (!adapter || !attempt) return this.failDefinitive(req, attempt, "adapter_unavailable", "Ce fournisseur n'est plus disponible sur ce serveur");
    if (!adapter.manifest.supportsIdempotency && attempt.submitTries > 0) {
      // L'envoi a peut-être été reçu : renvoyer pourrait lancer (et facturer) une seconde exécution.
      // On ne prétend pas savoir : « résultat inconnu », résolution explicite par l'utilisateur.
      return this.failUnknown(req, attempt, "réponse jamais reçue (arrêt ou délai pendant l'envoi)");
    }
    // submitTries = 0 : le compteur est noté AVANT tout appel, donc rien n'a été envoyé → envoi sans risque.
    if (attempt.submitTries >= (this.o.maxSubmitTries ?? 3)) {
      return this.handleFailure(req, attempt, providerError("timeout"));
    }
    let cred: Credential;
    try { cred = (await resolveUsableCredential(this.o.db, this.o.providers, req.ownerId, req.adapterId)).credential; } catch {
      return this.failDefinitive(req, attempt, "provider_blocked", "Fournisseur bloqué ou non configuré pour ce compte");
    }
    const refs = await this.loadReferences(req);
    if (refs === null) return this.failDefinitive(req, attempt, "reference_unavailable", "Une image de référence n'est plus disponible");
    if (reason) this.o.log?.info({ request: req.id }, "Moteur : nouvel envoi avec la même clé (aucune nouvelle exécution)");
    await this.submit(req, attempt, adapter, cred, refs);
  }

  private async submit(req: RequestRow, attempt: AttemptRow, adapter: GenerationProvider, cred: Credential, refs: Array<{ mime: string; bytes: Uint8Array }>) {
    // Le compteur d'envois est noté AVANT l'appel (borne les renvois même en cas de plantages répétés).
    await this.o.db.update(generationAttempts).set({ submitTries: sql`${generationAttempts.submitTries} + 1` }).where(eq(generationAttempts.id, attempt.id));
    let result;
    try {
      result = await withTimeout(adapter.submit(cred, {
        modelId: req.modelId, prompt: req.renderedPrompt, params: req.params as Record<string, unknown>, referenceImages: refs,
      }, attempt.submitKey), this.o.submitTimeoutMs);
    } catch (e) {
      if ((e as { engineTimeout?: boolean }).engineTimeout && !adapter.manifest.supportsIdempotency) {
        return this.failUnknown(req, attempt, "pas de réponse du fournisseur dans le délai");
      }
      if ((e as { engineTimeout?: boolean }).engineTimeout) {
        // Réponse inconnue : on garde la tentative ouverte et on redemandera avec la même clé.
        return this.reschedule(req, this.o.backoffMs[0] ?? 1000, "timeout", "Pas de réponse du fournisseur à temps : nouvel envoi avec la même clé prévu");
      }
      return this.handleFailure(req, attempt, this.safeClassify(adapter, e, cred), { submittedTo: adapter });
    }
    await this.o.fault?.("after_submit", req);
    if (result.state === "failed") return this.handleFailure(req, attempt, result.error, { submittedTo: adapter });
    if (result.state === "done") return this.finalize(req, attempt, result.files, result.cost ?? null);
    await this.o.db.transaction(async (tx) => {
      const r = await this.lockOwned(tx, req.id);
      if (!r || r.status !== "preparing") return;
      await this.actor(tx, "worker", "accepté par le fournisseur");
      await tx.update(generationAttempts).set({
        status: "running", remoteJobId: result.remoteJobId, submittedAt: new Date(),
        ...(result.cost ? { reportedCost: String(result.cost.amount), reportedCurrency: result.cost.currency } : {}),
      }).where(eq(generationAttempts.id, attempt.id));
      await tx.update(generationRequests).set({ status: "running", nextRunAt: new Date(Date.now() + this.pollDelay(adapter)), leaseOwner: null, leaseExpiresAt: null })
        .where(eq(generationRequests.id, r.id));
    });
    await this.o.fault?.("after_submit_recorded", req);
  }

  // ------------------------------------------------------------ suivi des tâches asynchrones

  private async pollRunning(req: RequestRow) {
    const adapter = this.o.providers.registry.get(req.adapterId);
    const attempt = await this.openAttempt(req.id);
    if (!adapter || !attempt?.remoteJobId) return this.failDefinitive(req, attempt, "adapter_unavailable", "Ce fournisseur n'est plus disponible sur ce serveur");
    let cred: Credential;
    try { cred = (await resolveUsableCredential(this.o.db, this.o.providers, req.ownerId, req.adapterId)).credential; } catch {
      return this.failDefinitive(req, attempt, "provider_blocked", "Fournisseur bloqué ou non configuré pour ce compte");
    }
    // Tâche bloquée chez le fournisseur : au-delà du délai, on l'annule (si possible) et on la considère perdue.
    if (attempt.submittedAt && Date.now() - attempt.submittedAt.getTime() > this.o.attemptTimeoutMs) {
      const stopped = await this.tryRemoteCancel(adapter, cred, attempt.remoteJobId);
      // Phase 4.5 bis : sans annulation CONFIRMÉE, la tâche peut encore se terminer (et être facturée) chez le fournisseur :
      // en lancer une autre automatiquement risquerait deux exécutions → « résultat inconnu », jamais de relance automatique.
      if (!stopped) {
        await adapter.discardDownload?.(attempt.remoteJobId).catch(() => undefined);
        return this.failUnknown(req, attempt, "tâche toujours en cours chez le fournisseur après le délai, sans annulation possible");
      }
      return this.handleFailure(req, attempt, providerError("timeout"), { abandon: true });
    }
    let r;
    try { r = await withTimeout(adapter.poll(cred, attempt.remoteJobId), this.o.submitTimeoutMs); } catch (e) {
      if ((e as { engineTimeout?: boolean }).engineTimeout) return this.reschedule(req, this.pollDelay(adapter), null, null);
      return this.handleFailure(req, attempt, this.safeClassify(adapter, e, cred));
    }
    if (r.state === "running") return this.reschedule(req, this.pollDelay(adapter), null, null);
    // Phase 4.5 : résultat pas encore récupérable (téléchargement ou lecture d'état en échec temporaire) → on RÉINTERROGE
    // la même tâche (lecture seule, aucune nouvelle génération) jusqu'au délai de la tentative.
    if (r.state === "failed" && r.error.code === "result_download_failed") {
      return this.reschedule(req, this.pollDelay(adapter), "result_download_failed", "Résultat pas encore récupérable : nouvelle interrogation de la même tâche");
    }
    await this.o.fault?.("after_poll_done", req);
    if (r.state === "failed") return this.handleFailure(req, attempt, r.error);
    // Coût : celui renvoyé à la fin, sinon celui annoncé à la création de la tâche, sinon le prix publié.
    const announced = attempt.reportedCost !== null && attempt.reportedCurrency ? { amount: Number(attempt.reportedCost), currency: attempt.reportedCurrency } : null;
    return this.finalize(req, attempt, r.files, r.cost ?? announced);
  }

  // ------------------------------------------------------------ fin réussie

  private async finalize(req: RequestRow, attempt: AttemptRow, files: ResultFile[], reportedCost: { amount: number; currency: string } | null, opts: { afterCancel?: boolean } = {}) {
    try {
      return await this.finalizeInner(req, attempt, files, reportedCost, opts);
    } finally {
      // Phase 4.6 : fichiers produits sur disque par un moteur local (voix) — toujours temporaires, supprimés après import.
      const dir = this.o.downloadDir ? path.resolve(this.o.downloadDir) + path.sep : null;
      for (const f of files) if (f.path !== undefined && dir && path.resolve(f.path).startsWith(dir)) await rm(f.path, { force: true }).catch(() => undefined);
      // Fichiers temporaires de téléchargement : supprimés une fois importés (ou refusés). Le contenu validé est dans le stockage.
      if (attempt.remoteJobId) await this.o.providers.registry.get(req.adapterId)?.discardDownload?.(attempt.remoteJobId).catch(() => undefined);
    }
  }

  private async finalizeInner(req: RequestRow, attempt: AttemptRow, files: ResultFile[], reportedCost: { amount: number; currency: string } | null, opts: { afterCancel?: boolean }) {
    // Le fournisseur a répondu « terminé » : la génération a eu lieu (et a pu être facturée) même si le fichier est inutilisable.
    if (files.length === 0) {
      if (opts.afterCancel) return this.afterCancelFailed(req, attempt, providerError("incomplete_result", undefined, "executed"));
      return this.handleFailure(req, attempt, providerError("incomplete_result", undefined, "executed"));
    }
    // 1) Circuit UNIQUE de l'Asset Vault (le même que l'import manuel) : format réel, type attendu, tailles maximales,
    //    lecture technique, stockage adressé par contenu (idempotent). Un fichier refusé = résultat invalide.
    const expected = req.kind === "voice" ? "audio" : req.kind;
    const staged: StagedFile[] = [];
    for (const f of files) {
      try {
        // Vidéo sur disque : lue EN FLUX (même circuit que l'import manuel) ; petite image : depuis la mémoire.
        const stream = f.path !== undefined ? createReadStream(f.path) : Readable.from(Buffer.from(f.bytes));
        staged.push(await this.o.importer.stage(stream, { expectedKind: expected, origin: `generation:${req.adapterId}` }));
      } catch (e) {
        if (e instanceof ImportRejected) {
          const err = providerError("invalid_result", undefined, "executed");
          return opts.afterCancel ? this.afterCancelFailed(req, attempt, err) : this.handleFailure(req, attempt, err);
        }
        throw e;
      }
    }

    // 2) Une seule transaction : assets (via le même circuit), résultats, coût réel, tentative et demande terminées.
    //    Une génération ne crée QUE de nouveaux assets en brouillon : elle ne touche jamais aux personnages, décors,
    //    références ni à leurs versions validées (aucun accès à ces tables ici).
    await this.o.db.transaction(async (tx) => {
      const r = await this.lockOwned(tx, req.id);
      if (!r) return;
      if (opts.afterCancel ? !(r.status === "cancelled" && r.cancelState === "watching") : !["preparing", "running"].includes(r.status)) return;
      const tpl = (await tx.execute<{ name: string }>(sql`select name from prompt_templates where id = ${r.templateId}`)).rows[0]?.name ?? "Génération";
      for (const [position, f] of staged.entries()) {
        const rec = await this.o.importer.record(tx, r.ownerId, f, {
          name: `${tpl} — ${new Date().toISOString().slice(0, 16).replace("T", " ")}`, projectId: r.projectId,
          originalName: `generation-${r.id.slice(0, 8)}-${position}.${f.media.format}`, sourceProvider: `${r.adapterId}/${r.modelId}`,
          generationParams: { generationId: r.id, attemptNo: attempt.attemptNo, templateVersionId: r.templateVersionId, simulated: r.costNature === "simulated",
            ...(opts.afterCancel ? { completedAfterCancel: true } : {}) },
        });
        await tx.insert(generationResults).values({ requestId: r.id, attemptId: attempt.id, position, assetId: rec.assetId, assetVersionId: rec.versionId })
          .onConflictDoNothing();
      }
      await this.recordActualCost(tx, r, attempt, reportedCost);
      await tx.update(generationAttempts).set({ status: "succeeded", finishedAt: new Date(), submittedAt: attempt.submittedAt ?? new Date() })
        .where(eq(generationAttempts.id, attempt.id));
      if (opts.afterCancel) {
        // Annulée localement mais TERMINÉE chez le fournisseur : le coût est dû, le résultat est gardé (brouillon).
        await tx.update(generationRequests).set({ cancelState: "completed_after_cancel", watchUntil: null, leaseOwner: null, leaseExpiresAt: null })
          .where(eq(generationRequests.id, r.id));
        await this.cancelEvent(tx, r, "terminée chez le fournisseur malgré l'annulation : coût dû, résultat gardé en brouillon");
        return;
      }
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
  async recordActualCost(tx: Tx, r: RequestRow, attempt: { id: string }, reported: { amount: number; currency: string } | null, forced?: "presumed" | "confirmed") {
    const est = (await tx.execute<{ amount: string | null; unit: string | null; quantity: string | null; source: string; currency: string }>(sql`
      select amount, unit, quantity, source, currency from cost_records where request_id = ${r.id} and type = 'estimated'`)).rows[0];
    const amount = reported !== null ? reported.amount : est?.amount !== null && est?.amount !== undefined ? Number(est.amount) : null;
    // Devise : celle annoncée par le fournisseur, sinon celle de l'estimation. Jamais de conversion.
    const currency = reported?.currency ?? est?.currency ?? "EUR";
    const source = forced ?? (reported !== null ? "reported" : amount !== null ? "published" : "unknown");
    await tx.insert(costRecords).values({
      ownerId: r.ownerId, requestId: r.id, attemptId: attempt.id, projectId: r.projectId, episodeId: r.episodeId,
      adapterId: r.adapterId, modelId: r.modelId, type: "actual", nature: r.costNature,
      amount: amount === null ? null : String(amount), currency, unit: est?.unit ?? null, quantity: est?.quantity ?? null, source,
    }).onConflictDoNothing();
  }

  // ------------------------------------------------------------ échecs, reprises, annulations

  private async handleFailure(req: RequestRow, attempt: AttemptRow | null, err: ProviderError, opts: { abandon?: boolean; submittedTo?: GenerationProvider } = {}) {
    // Erreur à l'ENVOI chez un fournisseur sans idempotence : seul un « non exécuté » certain autorise un nouvel essai
    // automatique ; « exécuté » est un échec connu (nouvel essai = nouvelle exécution assumée) ; sinon issue inconnue.
    if (opts.submittedTo && !opts.submittedTo.manifest.supportsIdempotency && attempt && err.outcome !== "not_executed" && err.outcome !== "executed") {
      return this.failUnknown(req, attempt, `erreur ambiguë du fournisseur (${err.code})`);
    }
    await this.o.db.transaction(async (tx) => {
      const r = await this.lockOwned(tx, req.id);
      if (!r || !["preparing", "running"].includes(r.status)) return;
      await this.chargeOnFailure(tx, r, attempt, err);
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

  /** Débit annoncé par le fournisseur à l'acceptation de la tâche (null si aucun ou si le fournisseur ne débite pas à l'acceptation). */
  private announcedDebit(r: RequestRow, attempt: AttemptRow | null) {
    const adapter = this.o.providers.registry.get(r.adapterId);
    if (!attempt?.remoteJobId || attempt.reportedCost === null || !attempt.reportedCurrency || !adapter?.manifest.billing.chargedAtSubmit) return null;
    return { amount: Number(attempt.reportedCost), currency: attempt.reportedCurrency, refund: adapter.manifest.billing.failedTaskRefund };
  }

  /**
   * Coût d'une tentative qui échoue :
   *  - exécutée mais inutilisable (fichier invalide, hôte refusé…) : débit annoncé s'il existe (certain), sinon coût PRÉSUMÉ ;
   *  - échouée chez le fournisseur APRÈS acceptation, chez un fournisseur qui débite à l'acceptation : le débit annoncé est
   *    compté (source « reported ») et un remboursement « inconnu » est ouvert si le fournisseur peut rembourser.
   *    Ce remboursement n'est JAMAIS déduit tant qu'il n'est pas confirmé.
   */
  private async chargeOnFailure(tx: Tx, r: RequestRow, attempt: AttemptRow | null, err: ProviderError) {
    if (!attempt) return;
    const debit = this.announcedDebit(r, attempt);
    if (err.outcome === "executed") {
      await this.recordActualCost(tx, r, attempt, debit, debit ? undefined : "presumed");
      return;
    }
    if (!debit) return;
    await this.recordActualCost(tx, r, attempt, debit);
    if (debit.refund === "possible") await this.openRefund(tx, r, attempt.id, "Débit annoncé à l'acceptation ; tâche échouée chez le fournisseur : remboursement possible, à constater dans son relevé");
  }

  /** Ouvre un remboursement « inconnu » sur le coût réel d'une tentative (rien n'est déduit). */
  private async openRefund(tx: Tx, r: RequestRow, attemptId: string, note: string) {
    const [c] = await tx.select().from(costRecords).where(and(eq(costRecords.attemptId, attemptId), eq(costRecords.type, "actual"))).limit(1);
    if (!c || c.amount === null) return;
    const has = await tx.execute(sql`select 1 from refund_records where cost_record_id = ${c.id} limit 1`);
    if (has.rows.length) return;
    await tx.insert(refundRecords).values({
      ownerId: r.ownerId, requestId: r.id, costRecordId: c.id, nature: r.costNature, status: "unknown", amount: null,
      currency: c.currency, source: r.costNature === "simulated" ? "simulated" : "provider_policy", note,
    });
  }

  /**
   * « Résultat inconnu » : l'envoi a peut-être été exécuté (et facturé) chez un fournisseur sans idempotence.
   * Aucun renvoi automatique, aucune garantie prétendue. La demande reste « échouée » avec ce statut jusqu'à une
   * résolution explicite (POST /api/generations/:id/resolve-unknown) ; son coût estimé reste engagé dans les budgets.
   */
  private async failUnknown(req: RequestRow, attempt: AttemptRow, why: string) {
    const message = `Résultat inconnu : ${why}. Ce fournisseur ne protège pas contre les doublons, rien n'est relancé automatiquement. Vérifie chez le fournisseur, puis indique si la génération a eu lieu.`;
    await this.o.db.transaction(async (tx) => {
      const r = await this.lockOwned(tx, req.id);
      if (!r || !["queued", "preparing", "running"].includes(r.status)) return;
      await tx.update(generationAttempts).set({ status: "abandoned", finishedAt: new Date(), errorCode: "unknown_outcome", errorMessage: message, retryable: false })
        .where(and(eq(generationAttempts.id, attempt.id), sql`${generationAttempts.finishedAt} is null`));
      await this.actor(tx, "worker", `résultat inconnu (${why})`);
      await tx.update(generationRequests).set({
        status: "failed", finishedAt: new Date(), lastErrorCode: "unknown_outcome", lastErrorMessage: message,
        outcomeUnknown: true, unknownResolution: null, unknownResolvedAt: null, leaseOwner: null, leaseExpiresAt: null,
      }).where(eq(generationRequests.id, r.id));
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

  /**
   * Annulation demandée par l'utilisateur. Issue PRÉCISE (cancel_state) :
   *  - rien n'a été envoyé                              → before_submit (aucun coût possible) ;
   *  - tâche distante + annulation confirmée            → remote_cancelled (débit annoncé gardé, remboursement « inconnu ») ;
   *  - tâche distante, pas d'annulation (ou non confirmée) → watching : le suivi s'arrête pour l'utilisateur, mais le moteur
   *    continue de LIRE l'état de la tâche (aucune nouvelle génération) pour savoir si elle se termine et est facturée ;
   *  - envoi parti sans réponse notée                   → remote_unknown (à trancher par l'utilisateur).
   */
  private async finishCancelled(req: RequestRow, reason: string | null) {
    const adapter = this.o.providers.registry.get(req.adapterId);
    const attempt = await this.openAttempt(req.id);
    type CancelState = "before_submit" | "remote_cancelled" | "watching" | "remote_unknown";
    let state: CancelState;
    if (!attempt || (attempt.submitTries === 0 && !attempt.remoteJobId)) state = "before_submit";
    else if (attempt.remoteJobId && adapter) {
      let stopped = false;
      try {
        const { credential } = await resolveUsableCredential(this.o.db, this.o.providers, req.ownerId, req.adapterId);
        stopped = await this.tryRemoteCancel(adapter, credential, attempt.remoteJobId);
      } catch { stopped = false; }
      state = stopped ? "remote_cancelled" : "watching";
    } else state = "remote_unknown";

    const why = {
      before_submit: "annulée avant tout envoi au fournisseur (aucun coût)",
      remote_cancelled: "annulée chez le fournisseur (annulation confirmée)",
      watching: "suivi arrêté ; le fournisseur ne permet pas d'annuler : observation de la tâche distante pour connaître son issue",
      remote_unknown: "annulée ; l'envoi était parti sans réponse : issue chez le fournisseur inconnue",
    }[state];
    const watchUntil = state === "watching"
      ? new Date(Math.max(Date.now() + this.pollDelay(adapter!), (attempt!.submittedAt?.getTime() ?? Date.now()) + this.o.attemptTimeoutMs))
      : null;
    await this.o.db.transaction(async (tx) => {
      const r = await this.lockOwned(tx, req.id);
      if (!r || !["queued", "preparing", "running"].includes(r.status)) return;
      if (state !== "watching") {
        await tx.update(generationAttempts).set({
          status: "abandoned", finishedAt: new Date(), retryable: false,
          errorCode: state === "remote_unknown" ? "unknown_outcome" : "cancelled",
          errorMessage: state === "remote_unknown" ? "Annulée : issue chez le fournisseur inconnue" : "Annulée par l'utilisateur",
        }).where(and(eq(generationAttempts.requestId, r.id), sql`${generationAttempts.finishedAt} is null`));
      }
      if (state === "remote_cancelled" && attempt) {
        const debit = this.announcedDebit(r, attempt);
        if (debit) {
          await this.recordActualCost(tx, r, attempt, debit);
          if (debit.refund === "possible") await this.openRefund(tx, r, attempt.id, "Débit annoncé à l'acceptation ; tâche annulée chez le fournisseur : remboursement possible, à constater");
        }
      }
      await this.actor(tx, "worker", reason ?? why);
      await tx.update(generationRequests).set({
        status: "cancelled", finishedAt: new Date(), leaseOwner: null, leaseExpiresAt: null, cancelState: state, watchUntil,
        ...(state === "watching" ? { nextRunAt: new Date(Date.now() + this.pollDelay(adapter!)) } : {}),
        ...(state === "remote_unknown" ? { outcomeUnknown: true, unknownResolution: null, unknownResolvedAt: null } : {}),
      }).where(eq(generationRequests.id, r.id));
    });
    if (state !== "watching" && attempt?.remoteJobId) await adapter?.discardDownload?.(attempt.remoteJobId).catch(() => undefined);
  }

  /**
   * Observation EN LECTURE SEULE d'une tâche distante après une annulation locale non confirmée chez le fournisseur.
   * Aucune nouvelle génération n'est jamais lancée d'ici.
   */
  private async observeAfterCancel(req: RequestRow) {
    if (req.cancelState !== "watching") return;
    const adapter = this.o.providers.registry.get(req.adapterId);
    const attempt = await this.openAttempt(req.id);
    if (!adapter || !attempt?.remoteJobId) return this.cancelWatchUnknown(req, attempt, "fournisseur ou tâche distante indisponible");
    if (req.watchUntil && req.watchUntil.getTime() < Date.now()) return this.cancelWatchUnknown(req, attempt, "aucune issue connue à la fin de l'observation");
    let cred: Credential;
    try { cred = (await resolveUsableCredential(this.o.db, this.o.providers, req.ownerId, req.adapterId)).credential; } catch {
      return this.cancelWatchUnknown(req, attempt, "clé du fournisseur indisponible : observation impossible");
    }
    let r;
    try { r = await withTimeout(adapter.poll(cred, attempt.remoteJobId), this.o.submitTimeoutMs); } catch (e) {
      if ((e as { engineTimeout?: boolean }).engineTimeout) return this.reschedule(req, this.pollDelay(adapter), null, null);
      return this.reschedule(req, this.pollDelay(adapter), null, null);
    }
    if (r.state === "running" || (r.state === "failed" && r.error.code === "result_download_failed")) return this.reschedule(req, this.pollDelay(adapter), null, null);
    if (r.state === "failed") return this.afterCancelFailed(req, attempt, r.error);
    const announced = attempt.reportedCost !== null && attempt.reportedCurrency ? { amount: Number(attempt.reportedCost), currency: attempt.reportedCurrency } : null;
    return this.finalize(req, attempt, r.files, r.cost ?? announced, { afterCancel: true });
  }

  /** Après annulation locale : la tâche distante a échoué (ou son résultat est inutilisable). */
  private async afterCancelFailed(req: RequestRow, attempt: AttemptRow, err: ProviderError) {
    await this.o.db.transaction(async (tx) => {
      const r = await this.lockOwned(tx, req.id);
      if (!r || r.status !== "cancelled" || r.cancelState !== "watching") return;
      await this.chargeOnFailure(tx, r, attempt, err);
      await tx.update(generationAttempts).set({ status: "failed", finishedAt: new Date(), errorCode: err.code, errorMessage: err.message, retryable: false })
        .where(and(eq(generationAttempts.id, attempt.id), sql`${generationAttempts.finishedAt} is null`));
      await tx.update(generationRequests).set({ cancelState: "failed_after_cancel", watchUntil: null, leaseOwner: null, leaseExpiresAt: null })
        .where(eq(generationRequests.id, r.id));
      await this.cancelEvent(tx, r, `échouée chez le fournisseur après l'annulation (${err.code})`);
    });
    if (attempt.remoteJobId) await this.o.providers.registry.get(req.adapterId)?.discardDownload?.(attempt.remoteJobId).catch(() => undefined);
  }

  /** Observation terminée sans issue connue : « résultat inconnu » à trancher (le coût estimé reste engagé). */
  private async cancelWatchUnknown(req: RequestRow, attempt: AttemptRow | null, why: string) {
    await this.o.db.transaction(async (tx) => {
      const r = await this.lockOwned(tx, req.id);
      if (!r || r.status !== "cancelled" || r.cancelState !== "watching") return;
      if (attempt) {
        await tx.update(generationAttempts).set({ status: "abandoned", finishedAt: new Date(), errorCode: "unknown_outcome", errorMessage: `Annulée : ${why}`, retryable: false })
          .where(and(eq(generationAttempts.id, attempt.id), sql`${generationAttempts.finishedAt} is null`));
      }
      await tx.update(generationRequests).set({
        cancelState: "remote_unknown", watchUntil: null, outcomeUnknown: true, unknownResolution: null, unknownResolvedAt: null, leaseOwner: null, leaseExpiresAt: null,
      }).where(eq(generationRequests.id, r.id));
      await this.cancelEvent(tx, r, `issue inconnue après l'annulation (${why})`);
    });
    if (attempt?.remoteJobId) await this.o.providers.registry.get(req.adapterId)?.discardDownload?.(attempt.remoteJobId).catch(() => undefined);
  }

  /** Annulation chez le fournisseur : true seulement si elle est documentée ET confirmée par sa réponse. */
  private async tryRemoteCancel(adapter: GenerationProvider, cred: Credential, remoteJobId: string): Promise<boolean> {
    if (!adapter.manifest.supportsCancel || !adapter.cancel) return false;
    try { return (await adapter.cancel(cred, remoteJobId)).confirmed === true; } catch { return false; }
  }

  private async cancelRemote(req: RequestRow) {
    const adapter = this.o.providers.registry.get(req.adapterId);
    const attempt = await this.openAttempt(req.id);
    if (!adapter || !attempt?.remoteJobId) return;
    try {
      const { credential } = await resolveUsableCredential(this.o.db, this.o.providers, req.ownerId, req.adapterId);
      await this.tryRemoteCancel(adapter, credential, attempt.remoteJobId);
    } catch { /* annulation au mieux */ }
  }

  /** L'état ne change pas (déjà « annulée ») : l'évolution de l'issue est inscrite à la main dans l'historique (ajout seul). */
  private async cancelEvent(tx: Tx, r: RequestRow, reason: string) {
    await tx.insert(generationEvents).values({ requestId: r.id, fromStatus: "cancelled", toStatus: "cancelled", attemptNo: r.attemptCount, actor: "worker", reason: reason.slice(0, 300) });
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

  private safeClassify(adapter: GenerationProvider, err: unknown, cred: Credential): ProviderError {
    let e: ProviderError;
    try { e = adapter.classifyError(err); } catch { e = providerError("unknown"); }
    return { ...e, message: redactSecret(e.message, cred.apiKey, cred.accountId) };
  }

  /** Intervalle entre deux interrogations : celui du moteur, jamais en dessous du minimum déclaré par le fournisseur. */
  private pollDelay(adapter: GenerationProvider) {
    return Math.max(this.o.pollMs, (adapter.manifest.limits.minPollIntervalSec ?? 0) * 1000);
  }

  private async actor(tx: Tx, actor: string, reason: string) {
    await tx.execute(sql`select set_config('drama.actor', ${actor}, true), set_config('drama.reason', ${reason.slice(0, 300)}, true)`);
  }
}


