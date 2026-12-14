/**
 * Générations (phase 4.3) : lancement (idempotent, contrôle de budget), suivi, annulation, relance, estimation.
 * Budgets et résumé des coûts. Toutes les routes sont limitées au compte connecté.
 * Rien d'interne n'est exposé : ni bail, ni travailleur, ni clé de soumission, ni identifiant de tâche du fournisseur.
 */
import { createHash } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import {
  and, assetVersions, budgetOverrides, budgets, costRecords, desc, eq, generationAttempts, generationEvents, generationRequests,
  generationResults, inArray, isNull, promptTemplateVersions, promptTemplates, refundRecords, sql, type Database,
  characterVoiceVersions, characterVoices,
} from "@drama/database";
import {
  budgetCreateSchema, budgetUpdateSchema, generationCreateSchema, generationEstimateSchema, generationRetrySchema, refundDeclareSchema, unknownResolveSchema, GENERATION_STATUSES,
  type CancelState, type CostNature, type CostSummary, type GenerationDetail, type GenerationInfo, type RefundInfo,
} from "@drama/shared";
import { checkVoiceParams } from "@drama/providers";
import type { AppContext } from "../app.js";
import { currentUser, requireUser } from "../lib/auth.js";
import { logActivity } from "../lib/activity.js";
import { OPEN, REFUND_PENDING, budgetMessage, evaluateBudgets } from "../lib/budgets.js";
import { HttpError, badRequest, notFound } from "../lib/errors.js";
import { ownedEpisode, ownedProject, ownedScene } from "../lib/ownership.js";
import { ownedTemplate, previewTemplate, templateVersion } from "../lib/prompts.js";
import { resolveUsableCredential } from "../lib/providers.js";

const idParam = z.object({ id: z.string().uuid() });
type Tx = Parameters<Parameters<Database["transaction"]>[0]>[0];
type RequestRow = typeof generationRequests.$inferSelect;
const pickVideo = (p: Record<string, unknown>) => {
  const o: Record<string, unknown> = {};
  for (const k of ["duration_sec", "resolution", "aspect_ratio", "video_mode"]) if (p?.[k] !== undefined) o[k] = p[k];
  return o as GenerationInfo["video"];
};
const num = (v: string | null | undefined) => (v === null || v === undefined ? null : Number(v));

/** JSON canonique (clés triées) : deux demandes identiques ont la même empreinte. */
function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(",")}]`;
  if (v && typeof v === "object") return `{${Object.keys(v).sort().filter((k) => (v as Record<string, unknown>)[k] !== undefined).map((k) => `${JSON.stringify(k)}:${canonical((v as Record<string, unknown>)[k])}`).join(",")}}`;
  return JSON.stringify(v);
}

export async function generationRoutes(app: FastifyInstance, ctx: AppContext) {
  const { db, providers, config } = ctx;
  app.addHook("preHandler", requireUser);
  app.addHook("onSend", async (_req, reply) => { reply.header("cache-control", "no-store"); });

  // ------------------------------------------------------------ préparation commune (estimation / lancement)

  /** Rend le prompt (complet obligatoire), vérifie fournisseur, modèle, clé, cible du budget, et estime le coût. */
  async function plan(userId: string, input: z.infer<typeof generationEstimateSchema>) {
    const template = await ownedTemplate(db, userId, input.templateId);
    const preview = await previewTemplate(db, userId, template, input);
    const version = await templateVersion(db, template.id, preview.versionId);
    if (version.status === "rejected") throw badRequest("rejected_version", "Une version rejetée ne peut pas être utilisée");
    if (!preview.complete) {
      throw Object.assign(new HttpError(422, "missing_variables", `Variable(s) obligatoire(s) sans valeur : ${preview.missing.map((m) => m.label).join(", ")}`), { missing: preview.missing });
    }
    const [adapterId, modelId] = input.model.split("/") as [string, string];
    const adapter = providers.registry.get(adapterId);
    if (!adapter) throw new HttpError(409, "adapter_unavailable", "Ce fournisseur n'est pas disponible sur ce serveur");
    // Clé du fournisseur : vérifiée dès maintenant (retour immédiat), et de nouveau au lancement réel.
    await resolveUsableCredential(db, providers, userId, adapterId);

    // Cible du budget : épisode (scène ou choix explicite) et projet.
    let projectId = preview.context.projectId;
    let episodeId: string | null = null;
    const sceneId = preview.context.sceneId;
    if (sceneId) episodeId = (await ownedScene(db, userId, sceneId)).scene.episodeId;
    if (input.episodeId) {
      const ep = await ownedEpisode(db, userId, input.episodeId);
      if (episodeId && episodeId !== input.episodeId) throw badRequest("context_conflict", "L'épisode ne correspond pas à celui de la scène");
      if (projectId && projectId !== ep.projectId) throw badRequest("context_conflict", "L'épisode n'appartient pas à ce projet");
      episodeId = input.episodeId;
      projectId = ep.projectId;
    }
    if (projectId) await ownedProject(db, userId, projectId);

    const nature: CostNature = adapter.manifest.simulated ? "simulated" : "real";
    const spec = adapter.manifest.models.find((m) => m.id === modelId);
    // Options vidéo normalisées : vérifiées contre ce que déclare le modèle (refus clair, valeurs permises listées).
    let params = version.params as Record<string, unknown>;
    if (input.video) {
      if (spec?.kind !== "video") throw badRequest("video_options_not_applicable", "Ce modèle ne produit pas de vidéo");
      const v = spec.video;
      const o = input.video;
      if (v) {
        if (o.duration_sec !== undefined && !v.durationsSec.includes(o.duration_sec)) throw badRequest("video_duration", `Durée non proposée par ce modèle (${v.durationsSec[0]} à ${v.durationsSec.at(-1)} s)`);
        if (o.resolution !== undefined && !v.resolutions.includes(o.resolution)) throw badRequest("video_resolution", `Résolution non proposée (${v.resolutions.join(", ")})`);
        if (o.aspect_ratio !== undefined && !v.aspectRatios.includes(o.aspect_ratio)) throw badRequest("video_aspect", `Format non proposé (${v.aspectRatios.join(", ")})`);
        if (o.video_mode === "image" && !v.imageToVideo) throw badRequest("video_mode", "Ce modèle ne part pas d'une image");
        if (o.video_mode === "text" && !v.textToVideo) throw badRequest("video_mode", "Ce modèle exige une image de départ");
      }
      params = { ...params, ...o };
    }
    // Phase 4.6 — voix : celle du PERSONNAGE, version figée. Par défaut la version en service (validée), la même sur
    // tous les épisodes ; une version précise (brouillon compris) seulement pour une écoute d'essai. Revérifiée contre
    // la déclaration ACTUELLE du moteur (voix toujours déclarée, licence connue, réglages pris en charge).
    let voiceVersionId: string | null = null;
    if (spec?.kind === "voice" && spec.voice) {
      if (!input.voice) throw badRequest("voice_required", "Choisis la voix du personnage");
      const characterId = preview.context.characterId;
      if (!characterId) throw badRequest("voice_needs_character", "Une voix appartient à un personnage : choisis le personnage");
      const [voice] = await db.select().from(characterVoices)
        .where(and(eq(characterVoices.id, input.voice.voiceId), eq(characterVoices.characterId, characterId), isNull(characterVoices.archivedAt))).limit(1);
      if (!voice) throw notFound("Voix introuvable pour ce personnage");
      const vid = input.voice.versionId ?? voice.currentVersionId;
      if (!vid) throw badRequest("voice_not_validated", "Cette voix n'a pas encore de version validée");
      const [vv] = await db.select().from(characterVoiceVersions).where(and(eq(characterVoiceVersions.id, vid), eq(characterVoiceVersions.voiceId, voice.id))).limit(1);
      if (!vv) throw notFound("Version de voix introuvable");
      if (vv.status === "rejected") throw badRequest("voice_version_rejected", "Version de voix rejetée");
      if (vv.adapterId !== adapterId || vv.modelId !== modelId) throw badRequest("voice_model_mismatch", `Cette voix est réglée pour ${vv.adapterId}/${vv.modelId}`);
      const checked = checkVoiceParams(spec.voice, { voice_id: vv.voiceKey, language: vv.language, ...(vv.params as Record<string, unknown>) });
      if (!checked.ok) throw badRequest(checked.code, `Voix plus utilisable telle quelle : ${checked.message}`);
      params = { ...params, ...checked.params, voice_version_id: vv.id };
      voiceVersionId = vv.id;
    } else if (input.voice) throw badRequest("voice_options_not_applicable", "Ce modèle ne produit pas de voix");
    void voiceVersionId;
    const estimate = adapter.estimate({ modelId, prompt: preview.text, params });
    // Mode « texte » : aucune image de référence n'est envoyée. Mode « image » : il en faut une (validée).
    // Phase 4.7 : une référence de STYLE (bible) n'est jamais une image de départ vidéo.
    const usable = spec?.kind === "video" ? preview.references.filter((r) => r.owner !== "series") : preview.references;
    const allRefs = preview.model ? usable.slice(0, preview.model.referencesSent) : [];
    const refs = input.video?.video_mode === "text" ? [] : allRefs;
    if (input.video?.video_mode === "image" && refs.length === 0) {
      throw badRequest("no_start_image", "Aucune image de référence validée à utiliser comme image de départ (personnage, décor ou scène)");
    }
    // Ordre conservé : celui des références (identité d'abord). Correctif 4.7 : l'ordre suivait auparavant celui de la base.
    const found = refs.length ? await db.select({ id: assetVersions.id, assetId: assetVersions.assetId, version: assetVersions.version })
      .from(assetVersions).where(inArray(assetVersions.assetId, refs.map((r) => r.assetId))) : [];
    const refVersionIds = [...new Set(refs.map((r) => found.find((v) => v.assetId === r.assetId && v.version === r.assetVersion)?.id).filter((x): x is string => Boolean(x)))];
    return { template, version, preview, adapter, adapterId, modelId, nature, estimate, projectId, episodeId, refVersionIds, params, refs };
  }

  // ------------------------------------------------------------ présentation

  async function info(rows: RequestRow[]): Promise<GenerationInfo[]> {
    if (!rows.length) return [];
    const ids = rows.map((r) => r.id);
    const tpls = await db.select({ id: promptTemplates.id, name: promptTemplates.name }).from(promptTemplates).where(inArray(promptTemplates.id, [...new Set(rows.map((r) => r.templateId))]));
    const vers = await db.select({ id: promptTemplateVersions.id, version: promptTemplateVersions.version }).from(promptTemplateVersions).where(inArray(promptTemplateVersions.id, [...new Set(rows.map((r) => r.templateVersionId))]));
    const est = await db.select().from(costRecords).where(and(inArray(costRecords.requestId, ids), eq(costRecords.type, "estimated")));
    const vIds = [...new Set(rows.map((r) => (r.params as { voice_version_id?: string }).voice_version_id).filter((x): x is string => typeof x === "string"))];
    const vvs = vIds.length ? await db.select().from(characterVoiceVersions).where(inArray(characterVoiceVersions.id, vIds)) : [];
    return rows.map((r) => {
      const e = est.find((c) => c.requestId === r.id);
      return {
        id: r.id, status: r.status, kind: r.kind, adapterId: r.adapterId, modelId: r.modelId, simulated: r.costNature === "simulated",
        templateId: r.templateId, templateName: tpls.find((t) => t.id === r.templateId)?.name ?? null,
        templateVersion: vers.find((v) => v.id === r.templateVersionId)?.version ?? null,
        projectId: r.projectId, episodeId: r.episodeId, sceneId: r.sceneId, shotId: r.shotId, prompt: r.renderedPrompt,
        attemptCount: r.attemptCount, maxAttempts: r.maxAttempts, nextRunAt: r.nextRunAt.toISOString(), deadlineAt: r.deadlineAt.toISOString(),
        cancelRequested: Boolean(r.cancelRequestedAt), lastErrorCode: r.lastErrorCode, lastErrorMessage: r.lastErrorMessage, budgetOverride: r.budgetOverride,
        video: r.kind === "video" ? pickVideo(r.params as Record<string, unknown>) : null,
        voice: ((vv) => vv ? { voiceId: vv.voiceId, versionId: vv.id, version: vv.version, voiceKey: vv.voiceKey, language: vv.language,
          // « Essai » si la version n'était pas encore validée au moment de la demande.
          draft: !vv.validatedAt || vv.validatedAt > r.createdAt } : null)(
          vvs.find((v) => v.id === (r.params as { voice_version_id?: string }).voice_version_id)),
        referencesSent: Array.isArray(r.referenceAssetVersionIds) ? (r.params as { video_mode?: string }).video_mode === "text" ? 0 : r.referenceAssetVersionIds.length : 0,
        cancelState: (r.cancelState as CancelState | null) ?? null, watchUntil: r.watchUntil?.toISOString() ?? null,
        outcomeUnknown: r.outcomeUnknown, unknownResolution: (r.unknownResolution as GenerationInfo["unknownResolution"]) ?? null, unknownResolvedAt: r.unknownResolvedAt?.toISOString() ?? null,
        estimated: { amount: num(e?.amount), currency: e?.currency ?? "EUR", nature: r.costNature },
        createdAt: r.createdAt.toISOString(), startedAt: r.startedAt?.toISOString() ?? null, finishedAt: r.finishedAt?.toISOString() ?? null,
      };
    });
  }

  async function detail(r: RequestRow): Promise<GenerationDetail> {
    const [base] = await info([r]);
    const attempts = await db.select().from(generationAttempts).where(eq(generationAttempts.requestId, r.id)).orderBy(generationAttempts.attemptNo);
    const events = await db.select().from(generationEvents).where(eq(generationEvents.requestId, r.id)).orderBy(generationEvents.createdAt);
    const results = await db.select({ position: generationResults.position, assetId: generationResults.assetId, version: assetVersions.version, mime: assetVersions.mimeType, format: assetVersions.format })
      .from(generationResults).innerJoin(assetVersions, eq(assetVersions.id, generationResults.assetVersionId))
      .where(eq(generationResults.requestId, r.id)).orderBy(generationResults.position);
    const costs = await db.select().from(costRecords).where(eq(costRecords.requestId, r.id)).orderBy(costRecords.createdAt);
    const refunds = await db.select().from(refundRecords).where(eq(refundRecords.requestId, r.id)).orderBy(refundRecords.seq);
    return {
      ...base!,
      attempts: attempts.map((a) => ({
        attemptNo: a.attemptNo, status: a.status, startedAt: a.startedAt.toISOString(), submittedAt: a.submittedAt?.toISOString() ?? null,
        finishedAt: a.finishedAt?.toISOString() ?? null, errorCode: a.errorCode, errorMessage: a.errorMessage, retryable: a.retryable,
      })),
      events: events.map((e) => ({ fromStatus: e.fromStatus, toStatus: e.toStatus, attemptNo: e.attemptNo, actor: e.actor, reason: e.reason, at: e.createdAt.toISOString() })),
      results: results.map((x) => ({ position: x.position, assetId: x.assetId, assetVersion: x.version, mimeType: x.mime, kind: x.mime.split("/")[0] ?? "" })),
      costs: costs.map((c) => ({
        type: c.type, nature: c.nature, amount: num(c.amount), currency: c.currency, unit: c.unit, quantity: num(c.quantity),
        id: c.id, source: c.source as "published" | "reported" | "unknown", attemptNo: attempts.find((a) => a.id === c.attemptId)?.attemptNo ?? null, createdAt: c.createdAt.toISOString(),
        ...refundView(c, refunds.filter((f) => f.costRecordId === c.id)),
      })),
    };
  }

  /** Remboursement courant d'un coût (dernier état) et coût net : seul un remboursement CONFIRMÉ est déduit. */
  function refundView(c: typeof costRecords.$inferSelect, rows: Array<typeof refundRecords.$inferSelect>): { refund: RefundInfo | null; net: number | null } {
    const amount = num(c.amount);
    if (c.type !== "actual") return { refund: null, net: null };
    const last = rows[rows.length - 1];
    if (!last) return { refund: null, net: amount };
    const refunded = last.status === "confirmed" ? Number(last.amount) : 0;
    return {
      refund: {
        status: last.status as RefundInfo["status"], amount: num(last.amount), source: last.source as RefundInfo["source"], note: last.note, at: last.createdAt.toISOString(),
        history: rows.map((f) => ({ status: f.status as RefundInfo["status"], amount: num(f.amount), source: f.source, at: f.createdAt.toISOString() })),
      },
      net: amount === null ? null : Math.round((amount - refunded) * 1e10) / 1e10,
    };
  }

  async function owned(userId: string, id: string, lockTx?: Tx) {
    const q = (lockTx ?? db).select().from(generationRequests).where(and(eq(generationRequests.id, id), eq(generationRequests.ownerId, userId))).limit(1);
    const [r] = lockTx ? await q.for("update") : await q;
    if (!r) throw notFound("Génération introuvable");
    return r;
  }
  const setActor = (tx: Tx, reason: string) => tx.execute(sql`select set_config('drama.actor', 'user', true), set_config('drama.reason', ${reason}, true)`);

  // ------------------------------------------------------------ estimation (rien n'est créé)

  app.post("/api/generations/estimate", async (req) => {
    const user = currentUser(req);
    const input = generationEstimateSchema.parse(req.body);
    const p = await plan(user.id, input);
    const amount = p.estimate?.amount ?? null;
    const checks = await evaluateBudgets(db, user.id, { projectId: p.projectId, episodeId: p.episodeId }, p.nature, amount, { currency: p.estimate?.currency });
    return {
      prompt: p.preview.text, nature: p.nature, simulated: p.nature === "simulated",
      estimate: p.estimate ? { amount: p.estimate.amount, currency: p.estimate.currency, unit: p.estimate.unit, quantity: p.estimate.quantity } : null,
      budgets: checks, blocked: checks.some((c) => c.exceeded), message: checks.some((c) => c.exceeded) ? budgetMessage(checks) : null,
      references: p.refVersionIds.length, warnings: p.preview.warnings, params: p.params,
      startImage: p.refs[0] && (p.params as { video_mode?: string }).video_mode !== "text" && p.adapter.manifest.models.find((m) => m.id === p.modelId)?.kind === "video"
        ? { assetId: p.refs[0].assetId, assetVersion: p.refs[0].assetVersion, label: p.refs[0].label ?? p.refs[0].kind } : null,
    };
  });

  // ------------------------------------------------------------ lancement

  app.post("/api/generations", { config: { rateLimit: { max: config.GENERATION_RATE_LIMIT_PER_MIN, timeWindow: "1 minute" } } }, async (req, reply) => {
    const user = currentUser(req);
    const input = generationCreateSchema.parse(req.body);
    const { idempotencyKey, confirmBudgetOverride, ...rest } = input;

    // Même clé déjà utilisée : même demande → on renvoie l'existante ; demande différente → refus.
    const replay = async () => {
      const [ex] = await db.select().from(generationRequests).where(and(eq(generationRequests.ownerId, user.id), eq(generationRequests.idempotencyKey, idempotencyKey))).limit(1);
      return ex ?? null;
    };
    const p = await plan(user.id, rest);
    const requestHash = createHash("sha256").update(canonical({ ...rest, versionId: p.version.id })).digest("hex");
    const existing = await replay();
    if (existing) {
      if (existing.requestHash !== requestHash) throw new HttpError(409, "idempotency_conflict", "Cette clé a déjà servi pour une autre demande");
      return reply.code(200).send({ generation: await detail(existing), replay: true });
    }

    const amount = p.estimate?.amount ?? null;
    const created = await db.transaction(async (tx) => {
      const checks = await evaluateBudgets(tx, user.id, { projectId: p.projectId, episodeId: p.episodeId }, p.nature, amount, { lock: true, currency: p.estimate?.currency });
      const exceeded = checks.filter((c) => c.exceeded);
      if (exceeded.length && !confirmBudgetOverride) {
        throw Object.assign(new HttpError(409, "budget_exceeded", budgetMessage(checks)), { budgets: exceeded });
      }
      await setActor(tx, exceeded.length ? "création avec dépassement de budget confirmé" : "création");
      const [r] = await tx.insert(generationRequests).values({
        ownerId: user.id, projectId: p.projectId, episodeId: p.episodeId, sceneId: p.preview.context.sceneId, shotId: p.preview.context.shotId,
        templateId: p.template.id, templateVersionId: p.version.id, adapterId: p.adapterId, modelId: p.modelId, kind: p.adapter.manifest.models.find((m) => m.id === p.modelId)!.kind,
        renderedPrompt: p.preview.text, params: p.params, context: { ...p.preview.context, outfitId: rest.outfitId ?? null, expressionId: rest.expressionId ?? null, variantId: rest.variantId ?? null, angleId: rest.angleId ?? null, inputs: rest.inputs },
        referenceAssetVersionIds: p.refVersionIds, costNature: p.nature, idempotencyKey, requestHash,
        maxAttempts: config.GENERATION_MAX_ATTEMPTS, deadlineAt: new Date(Date.now() + config.GENERATION_DEADLINE_MS),
        budgetOverride: exceeded.length > 0,
      }).onConflictDoNothing({ target: [generationRequests.ownerId, generationRequests.idempotencyKey] }).returning();
      if (!r) return null; // course : même clé insérée à l'instant par un double envoi
      await tx.insert(costRecords).values({
        ownerId: user.id, requestId: r.id, projectId: p.projectId, episodeId: p.episodeId, adapterId: p.adapterId, modelId: p.modelId,
        type: "estimated", nature: p.nature, amount: amount === null ? null : String(amount), currency: p.estimate?.currency ?? "EUR",
        unit: p.estimate?.unit ?? null, quantity: p.estimate ? String(p.estimate.quantity) : null, source: amount === null ? "unknown" : "published",
      });
      for (const b of exceeded) {
        await tx.insert(budgetOverrides).values({ ownerId: user.id, requestId: r.id, budgetId: b.budgetId, limitAmount: String(b.limit), projectedAmount: b.projected === null ? null : String(b.projected), reason: b.unknownCost ? "prix inconnu" : "dépassement" });
      }
      return r;
    });
    const row = created ?? (await replay());
    if (!row) throw new HttpError(409, "idempotency_conflict", "Demande concurrente");
    if (!created) {
      if (row.requestHash !== requestHash) throw new HttpError(409, "idempotency_conflict", "Cette clé a déjà servi pour une autre demande");
      return reply.code(200).send({ generation: await detail(row), replay: true });
    }
    await logActivity(db, req, "generation.create", { entityType: "generation", entityId: row.id, meta: { model: input.model, simulated: p.nature === "simulated", budgetOverride: row.budgetOverride } });
    reply.code(201);
    return { generation: await detail(row), replay: false };
  });

  // ------------------------------------------------------------ consultation

  app.get("/api/generations", async (req) => {
    const user = currentUser(req);
    const q = z.object({
      status: z.enum(GENERATION_STATUSES).optional(), projectId: z.string().uuid().optional(), episodeId: z.string().uuid().optional(),
      templateId: z.string().uuid().optional(), shotId: z.string().uuid().optional(), limit: z.coerce.number().int().min(1).max(200).default(50),
    }).parse(req.query);
    const rows = await db.select().from(generationRequests).where(and(
      eq(generationRequests.ownerId, user.id),
      q.status ? eq(generationRequests.status, q.status) : undefined,
      q.projectId ? eq(generationRequests.projectId, q.projectId) : undefined,
      q.episodeId ? eq(generationRequests.episodeId, q.episodeId) : undefined,
      q.templateId ? eq(generationRequests.templateId, q.templateId) : undefined,
      q.shotId ? eq(generationRequests.shotId, q.shotId) : undefined,
    )).orderBy(desc(generationRequests.createdAt)).limit(q.limit);
    return { items: await info(rows) };
  });

  app.get("/api/generations/:id", async (req) => {
    const user = currentUser(req);
    const { id } = idParam.parse(req.params);
    return { generation: await detail(await owned(user.id, id)) };
  });

  // ------------------------------------------------------------ annulation et relance (idempotentes)

  app.post("/api/generations/:id/cancel", async (req) => {
    const user = currentUser(req);
    const { id } = idParam.parse(req.params);
    await db.transaction(async (tx) => {
      const r = await owned(user.id, id, tx);
      if (r.status === "cancelled") return;
      if (r.status === "succeeded" || r.status === "failed") throw new HttpError(409, "already_finished", "Cette génération est déjà terminée");
      if (r.status === "queued" && !r.leaseOwner) {
        await setActor(tx, "annulée par l'utilisateur (avant envoi)");
        await tx.update(generationRequests).set({ status: "cancelled", cancelRequestedAt: new Date(), finishedAt: new Date(), cancelState: "before_submit" }).where(eq(generationRequests.id, r.id));
      } else if (!r.cancelRequestedAt) {
        // En cours chez le fournisseur : le moteur annule la tâche distante puis passe à « annulé ».
        await tx.update(generationRequests).set({ cancelRequestedAt: new Date(), nextRunAt: new Date() }).where(eq(generationRequests.id, r.id));
      }
    });
    await logActivity(db, req, "generation.cancel", { entityType: "generation", entityId: id });
    return { generation: await detail(await owned(user.id, id)) };
  });

  app.post("/api/generations/:id/retry", async (req) => {
    const user = currentUser(req);
    const { id } = idParam.parse(req.params);
    const { confirmBudgetOverride } = generationRetrySchema.parse(req.body ?? {});
    await db.transaction(async (tx) => {
      const r = await owned(user.id, id, tx);
      if (r.status !== "failed") throw new HttpError(409, "not_failed", "Seule une génération échouée peut être relancée");
      if (r.outcomeUnknown && !r.unknownResolution) {
        throw new HttpError(409, "unknown_outcome_unresolved", "Résultat inconnu : indique d'abord si la génération a eu lieu chez le fournisseur (aucune relance tant que ce n'est pas tranché)");
      }
      await requeue(tx, r, user.id, confirmBudgetOverride, "relance manuelle");
    });
    await logActivity(db, req, "generation.retry", { entityType: "generation", entityId: id });
    return { generation: await detail(await owned(user.id, id)) };
  });

  /** Remet une génération échouée en file (relance manuelle ou résolution « relancer ») : clé, budget et autorisations revérifiés. */
  async function requeue(tx: Tx, r: RequestRow, userId: string, confirmBudgetOverride: boolean | undefined, reason: string) {
      if (r.manualRetries >= 20) throw new HttpError(409, "too_many_retries", "Trop de relances manuelles pour cette génération");
      await resolveUsableCredential(tx as unknown as Database, providers, userId, r.adapterId);
      const est = (await tx.select().from(costRecords).where(and(eq(costRecords.requestId, r.id), eq(costRecords.type, "estimated"))))[0];
      const checks = await evaluateBudgets(tx, userId, { projectId: r.projectId, episodeId: r.episodeId }, r.costNature, num(est?.amount), { lock: true, currency: est?.currency, excludeRequestId: r.id });
      const exceeded = checks.filter((c) => c.exceeded);
      if (exceeded.length && !confirmBudgetOverride) throw Object.assign(new HttpError(409, "budget_exceeded", budgetMessage(checks)), { budgets: exceeded });
      for (const b of exceeded) {
        await tx.insert(budgetOverrides).values({ ownerId: userId, requestId: r.id, budgetId: b.budgetId, limitAmount: String(b.limit), projectedAmount: b.projected === null ? null : String(b.projected), reason: "relance" })
          .onConflictDoNothing();
      }
      await setActor(tx, reason);
      await tx.update(generationRequests).set({
        status: "queued", finishedAt: null, nextRunAt: new Date(), manualRetries: r.manualRetries + 1,
        maxAttempts: Math.min(50, r.attemptCount + config.GENERATION_MAX_ATTEMPTS), budgetOverride: r.budgetOverride || exceeded.length > 0,
        deadlineAt: new Date(Date.now() + config.GENERATION_DEADLINE_MS), cancelRequestedAt: null,
      }).where(and(eq(generationRequests.id, r.id), eq(generationRequests.status, "failed")));
  }

  /**
   * Résolution contrôlée d'un « résultat inconnu » (fournisseur sans idempotence). Une seule résolution, définitive.
   *  - not_executed : rien n'a tourné → aucun coût, la demande reste échouée (relance normale ensuite possible) ;
   *  - executed     : a tourné, résultat perdu → coût CONFIRMÉ pour la tentative en cause ;
   *  - resubmit     : relance malgré le risque de doublon (acceptation explicite) → coût PRÉSUMÉ de la tentative
   *                   en cause compté dans les budgets, puis nouvelle tentative avec une NOUVELLE clé.
   */
  app.post("/api/generations/:id/resolve-unknown", async (req) => {
    const user = currentUser(req);
    const { id } = idParam.parse(req.params);
    const body = unknownResolveSchema.parse(req.body);
    await db.transaction(async (tx) => {
      const r = await owned(user.id, id, tx);
      const cancelledUnknown = r.status === "cancelled" && r.cancelState === "remote_unknown";
      if (!r.outcomeUnknown || (r.status !== "failed" && !cancelledUnknown)) throw new HttpError(409, "not_unknown_outcome", "Cette génération n'est pas en « résultat inconnu »");
      if (r.unknownResolution) throw new HttpError(409, "already_resolved", "Ce résultat inconnu a déjà été tranché");
      // Une génération annulée n'est jamais relancée d'ici : seulement « rien n'a tourné » ou « a tourné ».
      if (cancelledUnknown && body.decision === "resubmit") throw new HttpError(409, "cancelled_no_resubmit", "Génération annulée : elle ne peut pas être relancée, seulement tranchée (exécutée ou non)");
      const [att] = await tx.select().from(generationAttempts)
        .where(and(eq(generationAttempts.requestId, r.id), eq(generationAttempts.errorCode, "unknown_outcome")))
        .orderBy(desc(generationAttempts.attemptNo)).limit(1);
      if (!att) throw new HttpError(409, "not_unknown_outcome", "Tentative en cause introuvable");
      const resolution = body.decision === "resubmit" ? "resubmitted" : body.decision;
      if (body.decision === "executed") await engineCost(tx, r, att.id, "confirmed");
      if (body.decision === "resubmit") await engineCost(tx, r, att.id, "presumed");
      await tx.update(generationRequests).set({ unknownResolution: resolution, unknownResolvedAt: new Date() }).where(eq(generationRequests.id, r.id));
      await tx.insert(generationEvents).values({
        requestId: r.id, fromStatus: r.status, toStatus: r.status, attemptNo: att.attemptNo, actor: "user",
        reason: body.decision === "not_executed" ? "résultat inconnu tranché : rien n'a été exécuté (déclaré par l'utilisateur)"
          : body.decision === "executed" ? "résultat inconnu tranché : exécuté sans résultat récupérable, coût confirmé"
          : "résultat inconnu : relance acceptée malgré le risque de doublon (coût présumé compté)",
      });
      if (body.decision === "resubmit") {
        await requeue(tx, { ...r, unknownResolution: resolution }, user.id, body.confirmBudgetOverride, "relance après résultat inconnu (risque de doublon accepté)");
      }
    });
    await logActivity(db, req, "generation.resolve_unknown", { entityType: "generation", entityId: id, meta: { decision: body.decision } });
    return { generation: await detail(await owned(user.id, id)) };
  });

  /**
   * Phase 4.5 bis — déclarer un remboursement constaté dans le relevé du fournisseur (ou son absence).
   * Seul l'utilisateur peut le confirmer : aucun fournisseur actuel ne documente de confirmation automatique.
   * Montant ≤ coût, même devise, état final définitif (contrôlés aussi par la base). Propriétaire vérifié.
   */
  app.post("/api/costs/:id/refund", async (req) => {
    const user = currentUser(req);
    const { id } = idParam.parse(req.params);
    const body = refundDeclareSchema.parse(req.body);
    const requestId = await db.transaction(async (tx) => {
      const [c] = await tx.select().from(costRecords).where(and(eq(costRecords.id, id), eq(costRecords.ownerId, user.id))).limit(1).for("update");
      if (!c) throw notFound("Coût introuvable");
      if (c.type !== "actual" || c.amount === null) throw new HttpError(409, "not_refundable", "Seul un coût réel chiffré peut être remboursé");
      const [last] = await tx.select().from(refundRecords).where(eq(refundRecords.costRecordId, c.id)).orderBy(desc(refundRecords.seq)).limit(1);
      if (last && last.status !== "unknown") throw new HttpError(409, "refund_final", "Le remboursement de ce coût est déjà tranché");
      if (body.decision === "confirmed" && body.amount > Number(c.amount) + 1e-10) throw badRequest("refund_above_cost", "Le remboursement ne peut pas dépasser le coût");
      await tx.insert(refundRecords).values({
        ownerId: user.id, requestId: c.requestId, costRecordId: c.id, nature: c.nature, status: body.decision,
        amount: body.decision === "confirmed" ? String(body.amount) : null, currency: c.currency, source: "user", note: body.note ?? null,
      });
      const [r] = await tx.select().from(generationRequests).where(eq(generationRequests.id, c.requestId)).limit(1);
      await tx.insert(generationEvents).values({
        requestId: c.requestId, fromStatus: r!.status, toStatus: r!.status, attemptNo: r!.attemptCount, actor: "user",
        reason: body.decision === "confirmed" ? `remboursement constaté : ${body.amount} ${c.currency}` : "aucun remboursement constaté",
      });
      return c.requestId;
    });
    await logActivity(db, req, "cost.refund", { entityType: "generation", entityId: requestId, meta: { decision: body.decision } });
    return { generation: await detail(await owned(user.id, requestId)) };
  });

  /** Coût de la tentative en cause (même calcul et même devise que le moteur ; une seule ligne par tentative). */
  async function engineCost(tx: Tx, r: RequestRow, attemptId: string, source: "presumed" | "confirmed") {
    const [est] = await tx.select().from(costRecords).where(and(eq(costRecords.requestId, r.id), eq(costRecords.type, "estimated")));
    await tx.insert(costRecords).values({
      ownerId: r.ownerId, requestId: r.id, attemptId, projectId: r.projectId, episodeId: r.episodeId, adapterId: r.adapterId, modelId: r.modelId,
      type: "actual", nature: r.costNature, amount: est?.amount ?? null, currency: est?.currency ?? "EUR", unit: est?.unit ?? null, quantity: est?.quantity ?? null, source,
    }).onConflictDoNothing();
  }

  // ------------------------------------------------------------ budgets

  const budgetView = async (userId: string) => {
    const rows = await db.select().from(budgets).where(and(eq(budgets.ownerId, userId), isNull(budgets.archivedAt))).orderBy(budgets.createdAt);
    const out = [];
    for (const b of rows) {
      const [c] = (await evaluateBudgets(db, userId, { projectId: b.projectId, episodeId: b.episodeId }, b.nature, 0, { currency: b.currency })).filter((x) => x.budgetId === b.id);
      out.push({ id: b.id, scope: b.scope, projectId: b.projectId, episodeId: b.episodeId, period: b.period, nature: b.nature, limitAmount: Number(b.limitAmount),
        currency: b.currency, targetName: c?.targetName ?? null, spent: c?.spent ?? 0, refunded: c?.refunded ?? 0, refundPending: c?.refundPending ?? 0, presumed: c?.presumed ?? 0, committed: c?.committed ?? 0 });
    }
    return out;
  };

  app.get("/api/budgets", async (req) => ({ items: await budgetView(currentUser(req).id) }));

  app.post("/api/budgets", async (req, reply) => {
    const user = currentUser(req);
    const b = budgetCreateSchema.parse(req.body);
    if (b.projectId) await ownedProject(db, user.id, b.projectId);
    if (b.episodeId) await ownedEpisode(db, user.id, b.episodeId);
    const [row] = await db.insert(budgets).values({
      ownerId: user.id, scope: b.scope, projectId: b.projectId ?? null, episodeId: b.episodeId ?? null, period: b.period, nature: b.nature, currency: b.currency, limitAmount: String(b.limitAmount),
    }).onConflictDoNothing().returning();
    if (!row) throw new HttpError(409, "budget_exists", "Un budget actif existe déjà pour cette portée, cette période et cette nature");
    await logActivity(db, req, "budget.create", { entityType: "budget", entityId: row.id, meta: { scope: b.scope, period: b.period, nature: b.nature, limit: b.limitAmount } });
    reply.code(201);
    return { budget: (await budgetView(user.id)).find((x) => x.id === row.id) };
  });

  const ownedBudget = async (userId: string, id: string) => {
    const [b] = await db.select().from(budgets).where(and(eq(budgets.id, id), eq(budgets.ownerId, userId), isNull(budgets.archivedAt))).limit(1);
    if (!b) throw notFound("Budget introuvable");
    return b;
  };

  app.patch("/api/budgets/:id", async (req) => {
    const user = currentUser(req);
    const { id } = idParam.parse(req.params);
    const { limitAmount } = budgetUpdateSchema.parse(req.body);
    const b = await ownedBudget(user.id, id);
    await db.update(budgets).set({ limitAmount: String(limitAmount) }).where(eq(budgets.id, b.id));
    await logActivity(db, req, "budget.update", { entityType: "budget", entityId: b.id, meta: { from: Number(b.limitAmount), to: limitAmount } });
    return { budget: (await budgetView(user.id)).find((x) => x.id === b.id) };
  });

  app.post("/api/budgets/:id/archive", async (req) => {
    const user = currentUser(req);
    const { id } = idParam.parse(req.params);
    const b = await ownedBudget(user.id, id);
    await db.update(budgets).set({ archivedAt: new Date() }).where(eq(budgets.id, b.id));
    await logActivity(db, req, "budget.archive", { entityType: "budget", entityId: b.id });
    return { ok: true };
  });

  // ------------------------------------------------------------ coûts : réel et simulé JAMAIS additionnés

  app.get("/api/costs/summary", async (req) => {
    const user = currentUser(req);
    const q = z.object({ projectId: z.string().uuid().optional(), episodeId: z.string().uuid().optional() }).parse(req.query);
    if (q.projectId) await ownedProject(db, user.id, q.projectId);
    if (q.episodeId) await ownedEpisode(db, user.id, q.episodeId);
    const scope = sql`${q.projectId ? sql`and c.project_id = ${q.projectId}::uuid` : sql``} ${q.episodeId ? sql`and c.episode_id = ${q.episodeId}::uuid` : sql``}`;
    const out: CostSummary[] = [];
    // Une ligne par (nature, devise) : réel/simulé et €/$ ne sont JAMAIS additionnés ensemble.
    const groups = (await db.execute<{ nature: "real" | "simulated"; currency: string }>(sql`
      select distinct nature, currency from cost_records c where c.owner_id = ${user.id} ${scope}`)).rows;
    for (const nature of ["real", "simulated"] as const) if (!groups.some((g) => g.nature === nature && g.currency === "EUR")) groups.push({ nature, currency: "EUR" });
    groups.sort((x, y) => (x.nature === y.nature ? x.currency.localeCompare(y.currency) : x.nature === "real" ? -1 : 1));
    for (const { nature, currency } of groups) {
      const [t] = (await db.execute<{ actual: string | null; refunded: string | null; refund_pending: string | null; presumed: string | null; open: string | null; unknown: number; unresolved: number }>(sql`
        select (select sum(amount) from cost_records c where c.owner_id = ${user.id} and c.type = 'actual' and c.source <> 'presumed' and c.nature = ${nature} and c.currency = ${currency} ${scope}) as actual,
               (select sum(f.amount) from refund_records f join cost_records c on c.id = f.cost_record_id
                 where f.owner_id = ${user.id} and f.status = 'confirmed' and c.nature = ${nature} and c.currency = ${currency} ${scope}) as refunded,
               (select sum(c.amount) from cost_records c where c.owner_id = ${user.id} and c.type = 'actual' and c.nature = ${nature} and c.currency = ${currency} ${scope} and ${REFUND_PENDING}) as refund_pending,
               (select sum(amount) from cost_records c where c.owner_id = ${user.id} and c.type = 'actual' and c.source = 'presumed' and c.nature = ${nature} and c.currency = ${currency} ${scope}) as presumed,
               (select sum(c.amount) from cost_records c join generation_requests r on r.id = c.request_id
                 where c.owner_id = ${user.id} and c.type = 'estimated' and c.nature = ${nature} and c.currency = ${currency}
                   and ${OPEN} ${scope}) as open,
               (select count(*)::int from cost_records c where c.owner_id = ${user.id} and c.nature = ${nature} and c.currency = ${currency} and c.amount is null ${scope}) as unknown,
               (select count(*)::int from generation_requests r join cost_records c on c.request_id = r.id and c.type = 'estimated'
                 where r.owner_id = ${user.id} and r.cost_nature = ${nature} and c.currency = ${currency} and r.status in ('failed','cancelled') and r.outcome_unknown and r.unknown_resolution is null ${scope}) as unresolved`)).rows;
      const by = (await db.execute<{ adapter_id: string; model_id: string; actual: string; n: number }>(sql`
        select adapter_id, model_id, coalesce(sum(amount), 0) as actual, count(*)::int as n from cost_records c
        where c.owner_id = ${user.id} and c.type = 'actual' and c.source <> 'presumed' and c.nature = ${nature} and c.currency = ${currency} ${scope}
        group by adapter_id, model_id order by 3 desc`)).rows;
      const actual = Number(t?.actual ?? 0), refunded = Number(t?.refunded ?? 0);
      out.push({ nature, currency, estimatedOpen: Number(t?.open ?? 0), actual, presumed: Number(t?.presumed ?? 0),
        refunded, refundPending: Number(t?.refund_pending ?? 0), net: Math.round((actual - refunded) * 1e10) / 1e10,
        unknownCount: t?.unknown ?? 0, unresolvedUnknown: t?.unresolved ?? 0,
        byProvider: by.map((x) => ({ adapterId: x.adapter_id, modelId: x.model_id, actual: Number(x.actual), count: x.n })) });
    }
    return { items: out };
  });
}


