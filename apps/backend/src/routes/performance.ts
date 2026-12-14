/**
 * Phase 4.8 — pistes labiales, performance de personnage, tâches de lip sync (moteur simulé seulement).
 *
 *  - Piste labiale : CALCULÉE depuis la réplique (texte, rythme, articulation, langue, audio mesuré), versionnée,
 *    validée = figée. Une piste dont les entrées ont changé est « obsolète » et ne peut plus être validée.
 *  - Performance : calculée depuis le plan, les pistes et les directions de jeu ; validée = verrouillée. On ne valide
 *    ni une performance obsolète, ni une performance avec une erreur bloquante, ni sans pistes validées.
 *  - Tâche de lip sync : sur une piste VALIDÉE d'une réplique à l'image ; entrées figées ; idempotence par clé.
 * Aucune de ces opérations ne modifie un personnage, une référence, une voix ou un plan verrouillé.
 */
import { createHash } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import {
  and, artDirectionVersions, artDirections, asc, characterExpressions, characterReferenceVersions, characterReferences, characters, desc,
  dialogueLines, eq, inArray, isNull, lipsyncJobEvents, lipsyncJobs, lipsyncTracks, max, shotPerformances, sql,
} from "@drama/database";
import { LIPSYNC_CANDIDATES } from "@drama/providers";
import {
  buildLipTrack, buildPerformance, idempotencyKeySchema, performanceCreateSchema, performanceUpdateSchema, unknownResolveSchema,
  type CharacterMeta, type LipTrackData, type PerformanceDirections, type ShotInfo,
} from "@drama/shared";
import type { AppContext } from "../app.js";
import { currentUser, requireUser } from "../lib/auth.js";
import { logActivity } from "../lib/activity.js";
import { HttpError, badRequest, notFound } from "../lib/errors.js";
import { ownedShot } from "../lib/ownership.js";
import { canonical, loadShots } from "../lib/staging.js";

const uuid = z.string().uuid();
const idParam = z.object({ id: uuid });
const sha = (v: unknown) => createHash("sha256").update(canonical(v)).digest("hex");
type TrackRow = typeof lipsyncTracks.$inferSelect;
type Line = NonNullable<ShotInfo["beats"][number]["line"]>;

/** Empreinte des ENTRÉES d'une piste : la changer rend la piste obsolète. */
export const trackInputHash = (l: Line) => sha({ text: l.text, rate: l.rate, articulation: l.articulation, language: l.language ?? "fr",
  audio: l.audio?.assetVersionId ?? null, measured: l.measuredDurationMs ?? null });

const jobCreateSchema = z.object({
  trackId: uuid,
  engine: z.string().regex(/^[a-z0-9][a-z0-9-]{1,40}$/),
  idempotencyKey: idempotencyKeySchema,
  /** Moteur SIMULÉ uniquement : scénario de test (refusé pour un vrai moteur). */
  simulate: z.enum(["ok", "slow", "fail_retry", "fail", "lost", "garbage"]).optional(),
}).strict();

export async function performanceRoutes(app: FastifyInstance, { db, lipsync }: AppContext) {
  app.addHook("preHandler", requireUser);
  const log = (req: Parameters<typeof logActivity>[1], action: string, episodeId: string, meta: Record<string, unknown>) =>
    logActivity(db, req, action, { entityType: "episode", entityId: episodeId, meta });

  // ---------------------------------------------------------------- contexte de calcul

  async function context(shotId: string, projectId: string, directions: PerformanceDirections) {
    const shot = (await loadShots(db, [shotId]))[0]!;
    const rows = await db.select().from(lipsyncTracks).where(eq(lipsyncTracks.shotId, shotId)).orderBy(desc(lipsyncTracks.version));
    const tracks = new Map<string, { id: string; status: "draft" | "validated" | "rejected"; stale: boolean; data: LipTrackData }>();
    for (const b of shot.beats.filter((x) => x.kind === "line" && x.line)) {
      const t = rows.find((r) => r.beatId === b.id && r.status !== "rejected");
      if (t) tracks.set(b.id, { id: t.id, status: t.status, stale: t.inputHash !== trackInputHash(b.line!), data: t.data as LipTrackData });
    }
    const ids = shot.characters.map((c) => c.characterId);
    const metas: CharacterMeta[] = [];
    if (ids.length) {
      const [chars, refs, exprs] = await Promise.all([
        db.select({ id: characters.id, neverChange: characters.neverChange }).from(characters).where(inArray(characters.id, ids)),
        db.select({ characterId: characterReferences.characterId, isPriority: characterReferences.isPriority, expressionId: characterReferences.expressionId, status: characterReferenceVersions.status })
          .from(characterReferences).innerJoin(characterReferenceVersions, eq(characterReferenceVersions.id, characterReferences.currentVersionId))
          .where(and(inArray(characterReferences.characterId, ids), isNull(characterReferences.archivedAt))),
        db.select().from(characterExpressions).where(and(inArray(characterExpressions.characterId, ids), isNull(characterExpressions.archivedAt))),
      ]);
      for (const c of chars) {
        metas.push({
          characterId: c.id, neverChange: (c.neverChange as string[] | null) ?? [],
          identityValidated: refs.some((r) => r.characterId === c.id && r.isPriority && r.status === "validated"),
          expressions: exprs.filter((e) => e.characterId === c.id).map((e) => ({ id: e.id, name: e.name, validatedReference: refs.some((r) => r.expressionId === e.id && r.status === "validated") })),
        });
      }
    }
    const [bible] = await db.select({ family: artDirectionVersions.styleFamily, id: artDirectionVersions.id }).from(artDirections)
      .innerJoin(artDirectionVersions, eq(artDirectionVersions.id, sql`coalesce(${shot.lockedArtDirectionVersionId}::uuid, ${artDirections.currentVersionId})`))
      .where(and(eq(artDirections.projectId, projectId), eq(artDirections.isPrimary, true), isNull(artDirections.archivedAt))).limit(1);
    return { shot, rows, tracks, performance: buildPerformance({ shot, tracks, characters: metas, directions, styleFamily: bible?.family ?? null }), bibleVersionId: bible?.id ?? null };
  }

  function checkDirections(shot: ShotInfo, d: PerformanceDirections) {
    for (const id of Object.keys(d.characters)) if (!shot.characters.some((c) => c.characterId === id)) throw badRequest("not_in_shot", "Direction pour un personnage absent du plan");
  }
  const trackInfo = (t: TrackRow, stale: boolean) => ({
    id: t.id, beatId: t.beatId, characterId: t.characterId, version: t.version, status: t.status, durationMs: t.durationMs, durationSource: t.durationSource,
    generator: t.generator, voiceVersionId: t.voiceVersionId, audioAssetVersionId: t.audioAssetVersionId, stale, validatedAt: t.validatedAt?.toISOString() ?? null,
    createdAt: t.createdAt.toISOString(), data: t.data,
  });
  const perfInfo = (p: typeof shotPerformances.$inferSelect, currentRevision: number) => ({
    id: p.id, version: p.version, status: p.status, shotRevision: p.shotRevision, stale: p.shotRevision !== currentRevision, hash: p.hash,
    directions: p.directions, data: p.data, note: p.note, validatedAt: p.validatedAt?.toISOString() ?? null, createdAt: p.createdAt.toISOString(),
  });
  const engines = () => ({
    available: [...lipsync.values()].map((p) => p.manifest),
    candidates: LIPSYNC_CANDIDATES,
  });

  // ---------------------------------------------------------------- vue d'ensemble d'un plan

  app.get("/api/shots/:id/performance", async (req) => {
    const user = currentUser(req);
    const { id } = idParam.parse(req.params);
    const { projectId, scene } = await ownedShot(db, user.id, id);
    const versions = await db.select().from(shotPerformances).where(eq(shotPerformances.shotId, id)).orderBy(desc(shotPerformances.version));
    const draft = versions.find((v) => v.status === "draft");
    const directions = (draft?.directions ?? versions[0]?.directions ?? { characters: {} }) as PerformanceDirections;
    const ctx = await context(id, projectId, directions);
    const jobs = await db.select().from(lipsyncJobs).where(and(eq(lipsyncJobs.shotId, id), eq(lipsyncJobs.ownerId, user.id))).orderBy(desc(lipsyncJobs.createdAt)).limit(50);
    return {
      shot: ctx.shot, episodeId: scene.episodeId, live: ctx.performance,
      tracks: ctx.rows.map((t) => {
        const b = ctx.shot.beats.find((x) => x.id === t.beatId);
        return trackInfo(t, b?.line ? t.inputHash !== trackInputHash(b.line) : true);
      }),
      performances: versions.map((v) => perfInfo(v, ctx.shot.revision)),
      jobs: jobs.map(jobInfo),
      engines: engines(),
    };
  });

  app.get("/api/lipsync/engines", async () => engines());

  // ---------------------------------------------------------------- pistes labiales

  app.post("/api/beats/:id/lipsync-tracks", async (req, reply) => {
    const user = currentUser(req);
    const { id } = idParam.parse(req.params);
    const [line] = await db.select().from(dialogueLines).where(eq(dialogueLines.beatId, id)).limit(1);
    if (!line) throw notFound("Réplique introuvable");
    const { scene } = await ownedShot(db, user.id, line.shotId).catch(() => { throw notFound("Réplique introuvable"); });
    const shot = (await loadShots(db, [line.shotId]))[0]!;
    const l = shot.beats.find((b) => b.id === id)!.line!;
    const data = buildLipTrack(l.text, {
      speechMs: l.measuredDurationMs, speechSource: l.measuredDurationMs ? "measured" : "estimated",
      rate: l.rate, articulation: l.articulation, language: l.language ?? "fr",
    });
    const row = await db.transaction(async (tx) => {
      await tx.execute(sql`select 1 from dialogue_lines where beat_id = ${id} for update`);
      const [m] = await tx.select({ n: max(lipsyncTracks.version) }).from(lipsyncTracks).where(eq(lipsyncTracks.beatId, id));
      const [t] = await tx.insert(lipsyncTracks).values({
        beatId: id, shotId: line.shotId, characterId: line.characterId, version: (m?.n ?? 0) + 1, voiceVersionId: line.voiceVersionId,
        audioAssetVersionId: line.audioAssetVersionId, durationMs: data.durationMs, durationSource: data.durationSource, generator: data.generator,
        inputHash: trackInputHash(l), data,
      }).returning();
      return t!;
    });
    await log(req, "lipsync.track_create", scene.episodeId, { shotId: line.shotId, beatId: id, version: row.version, durationSource: row.durationSource });
    return reply.code(201).send({ track: trackInfo(row, false) });
  });

  async function ownedTrack(userId: string, id: string) {
    const [t] = await db.select().from(lipsyncTracks).where(eq(lipsyncTracks.id, id)).limit(1);
    if (!t) throw notFound("Piste introuvable");
    const row = await ownedShot(db, userId, t.shotId, { allowArchived: true }).catch(() => { throw notFound("Piste introuvable"); });
    const shot = (await loadShots(db, [t.shotId]))[0]!;
    const line = shot.beats.find((b) => b.id === t.beatId)?.line ?? null;
    return { t, line, stale: !line || t.inputHash !== trackInputHash(line), ...row };
  }

  app.get("/api/lipsync-tracks/:id", async (req) => {
    const { id } = idParam.parse(req.params);
    const { t, stale } = await ownedTrack(currentUser(req).id, id);
    return { track: trackInfo(t, stale) };
  });

  app.post("/api/lipsync-tracks/:id/validate", async (req) => {
    const { id } = idParam.parse(req.params);
    const { t, stale, scene } = await ownedTrack(currentUser(req).id, id);
    if (t.status !== "draft") throw new HttpError(409, "lipsync_tracks_frozen", "Piste déjà validée ou rejetée");
    if (stale) throw new HttpError(409, "track_stale", "La réplique a changé depuis le calcul : recalcule la piste");
    const [v] = await db.update(lipsyncTracks).set({ status: "validated", validatedAt: new Date() }).where(eq(lipsyncTracks.id, id)).returning();
    await log(req, "lipsync.track_validate", scene.episodeId, { trackId: id, version: t.version });
    return { track: trackInfo(v!, false) };
  });

  app.post("/api/lipsync-tracks/:id/reject", async (req) => {
    const { id } = idParam.parse(req.params);
    const { t, stale, scene } = await ownedTrack(currentUser(req).id, id);
    if (t.status !== "draft") throw new HttpError(409, "lipsync_tracks_frozen", "Piste déjà validée ou rejetée");
    const [v] = await db.update(lipsyncTracks).set({ status: "rejected" }).where(eq(lipsyncTracks.id, id)).returning();
    await log(req, "lipsync.track_reject", scene.episodeId, { trackId: id, version: t.version });
    return { track: trackInfo(v!, stale) };
  });

  // ---------------------------------------------------------------- performances

  app.post("/api/shots/:id/performances", async (req, reply) => {
    const user = currentUser(req);
    const { id } = idParam.parse(req.params);
    const input = performanceCreateSchema.parse(req.body);
    const { projectId, scene } = await ownedShot(db, user.id, id);
    const ctx = await context(id, projectId, input.directions);
    checkDirections(ctx.shot, input.directions);
    const row = await db.transaction(async (tx) => {
      await tx.execute(sql`select 1 from shots where id = ${id} for update`);
      const [m] = await tx.select({ n: max(shotPerformances.version) }).from(shotPerformances).where(eq(shotPerformances.shotId, id));
      const [p] = await tx.insert(shotPerformances).values({
        shotId: id, version: (m?.n ?? 0) + 1, shotRevision: ctx.shot.revision, artDirectionVersionId: ctx.bibleVersionId,
        directions: input.directions, data: ctx.performance, hash: sha(ctx.performance), note: input.note ?? null,
      }).returning();
      return p!;
    });
    await log(req, "performance.create", scene.episodeId, { shotId: id, version: row.version });
    return reply.code(201).send({ performance: perfInfo(row, ctx.shot.revision) });
  });

  async function ownedPerformance(userId: string, id: string) {
    const [p] = await db.select().from(shotPerformances).where(eq(shotPerformances.id, id)).limit(1);
    if (!p) throw notFound("Performance introuvable");
    const row = await ownedShot(db, userId, p.shotId, { allowArchived: true }).catch(() => { throw notFound("Performance introuvable"); });
    return { p, ...row };
  }

  app.get("/api/performances/:id", async (req) => {
    const { id } = idParam.parse(req.params);
    const { p, shot } = await ownedPerformance(currentUser(req).id, id);
    return { performance: perfInfo(p, shot.revision) };
  });

  /** Modifier les directions d'un BROUILLON : la performance est recalculée sur l'état actuel du plan. */
  app.patch("/api/performances/:id", async (req) => {
    const { id } = idParam.parse(req.params);
    const input = performanceUpdateSchema.parse(req.body);
    const { p, projectId, scene } = await ownedPerformance(currentUser(req).id, id);
    if (p.status !== "draft") throw new HttpError(409, "shot_performances_frozen", "Performance verrouillée : crée une nouvelle version");
    const ctx = await context(p.shotId, projectId, input.directions);
    checkDirections(ctx.shot, input.directions);
    const [v] = await db.update(shotPerformances).set({
      directions: input.directions, data: ctx.performance, hash: sha(ctx.performance), shotRevision: ctx.shot.revision, artDirectionVersionId: ctx.bibleVersionId,
    }).where(eq(shotPerformances.id, id)).returning();
    await log(req, "performance.update", scene.episodeId, { performanceId: id });
    return { performance: perfInfo(v!, ctx.shot.revision) };
  });

  /**
   * Verrouiller (valider) une performance : refusée si le plan a changé depuis le calcul, s'il reste une erreur
   * bloquante, ou si une réplique à l'image n'a pas de piste labiale validée et à jour.
   */
  app.post("/api/performances/:id/validate", async (req) => {
    const { id } = idParam.parse(req.params);
    const { p, projectId, scene } = await ownedPerformance(currentUser(req).id, id);
    if (p.status !== "draft") throw new HttpError(409, "shot_performances_frozen", "Performance déjà verrouillée ou rejetée");
    const ctx = await context(p.shotId, projectId, p.directions as PerformanceDirections);
    if (p.shotRevision !== ctx.shot.revision || p.hash !== sha(ctx.performance)) throw new HttpError(409, "performance_stale", "Le plan ou ses pistes ont changé depuis le calcul : recalcule la performance");
    const errors = ctx.performance.issues.filter((i) => i.level === "error");
    if (errors.length) throw new HttpError(409, "performance_has_errors", `À corriger avant de verrouiller : ${errors.map((e) => e.message).join(" · ")}`);
    const missing = ctx.performance.dialogue.filter((d) => d.mouthDriven && (!d.track || d.track.status !== "validated" || d.track.stale));
    if (missing.length) throw new HttpError(409, "tracks_not_validated", `Piste labiale validée et à jour manquante pour : ${missing.map((d) => d.name).join(", ")}`);
    const [v] = await db.update(shotPerformances).set({ status: "validated", validatedAt: new Date() }).where(eq(shotPerformances.id, id)).returning();
    await log(req, "performance.validate", scene.episodeId, { performanceId: id, version: p.version });
    return { performance: perfInfo(v!, ctx.shot.revision) };
  });

  app.post("/api/performances/:id/reject", async (req) => {
    const { id } = idParam.parse(req.params);
    const { p, shot, scene } = await ownedPerformance(currentUser(req).id, id);
    if (p.status !== "draft") throw new HttpError(409, "shot_performances_frozen", "Performance déjà verrouillée ou rejetée");
    const [v] = await db.update(shotPerformances).set({ status: "rejected" }).where(eq(shotPerformances.id, id)).returning();
    await log(req, "performance.reject", scene.episodeId, { performanceId: id });
    return { performance: perfInfo(v!, shot.revision) };
  });

  // ---------------------------------------------------------------- tâches de lip sync

  app.post("/api/lipsync-jobs", async (req, reply) => {
    const user = currentUser(req);
    const input = jobCreateSchema.parse(req.body);
    const { t, line, stale, scene } = await ownedTrack(user.id, input.trackId);
    const adapter = lipsync.get(input.engine);
    if (!adapter) throw new HttpError(409, "engine_unavailable", "Ce moteur de lip sync n'est pas disponible sur ce serveur (aucun moteur réel n'est activé)");
    if (input.simulate && !adapter.manifest.simulated) throw badRequest("simulate_not_allowed", "Les scénarios de test sont réservés au moteur simulé");
    if (t.status !== "validated") throw new HttpError(409, "track_not_validated", "Valide d'abord la piste labiale");
    if (stale || !line) throw new HttpError(409, "track_stale", "La réplique a changé depuis la piste : recalcule et revalide-la");
    const shot = (await loadShots(db, [t.shotId]))[0]!;
    const visible = shot.characters.find((c) => c.characterId === t.characterId)?.screenPosition !== "off_screen";
    if (line.lipSync !== "on_screen" || !visible) throw new HttpError(409, "not_lip_synced", "Cette réplique n'est pas dite à l'image : aucune synchronisation labiale");
    if (adapter.manifest.maxDurationSec && t.durationMs > adapter.manifest.maxDurationSec * 1000) throw badRequest("too_long_for_engine", `Ce moteur accepte ${adapter.manifest.maxDurationSec} s au maximum`);
    const data = t.data as LipTrackData;
    const frozen = {
      track: { durationMs: t.durationMs, durationSource: t.durationSource as "estimated" | "measured", visemeCount: data.visemes.length, offsetMs: line.syncOffsetMs, language: data.language },
      trackId: t.id, beatId: t.beatId, voiceVersionId: t.voiceVersionId, audioAssetVersionId: t.audioAssetVersionId,
      params: input.simulate ? { simulate: input.simulate } : {},
    };
    const requestHash = sha({ engine: input.engine, ...frozen });
    const existing = async () => (await db.select().from(lipsyncJobs).where(and(eq(lipsyncJobs.ownerId, user.id), eq(lipsyncJobs.idempotencyKey, input.idempotencyKey))).limit(1))[0];
    const prev = await existing();
    if (prev) {
      if (prev.requestHash !== requestHash) throw new HttpError(409, "idempotency_conflict", "Cette clé a déjà servi pour une autre demande");
      return reply.code(200).send({ job: jobInfo(prev), replay: true });
    }
    const est = adapter.estimate({ modelId: "default", track: frozen.track, params: frozen.params });
    const row = await db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('drama.actor', 'utilisateur', true), set_config('drama.reason', 'création', true)`);
      const [j] = await tx.insert(lipsyncJobs).values({
        ownerId: user.id, shotId: t.shotId, trackId: t.id, adapterId: input.engine, modelId: "default", idempotencyKey: input.idempotencyKey, requestHash,
        input: frozen, costNature: adapter.manifest.simulated ? "simulated" : "real", estimatedAmount: est ? String(est.amount) : null,
        currency: est?.currency ?? "EUR", deadlineAt: new Date(Date.now() + 3600_000),
      }).onConflictDoNothing({ target: [lipsyncJobs.ownerId, lipsyncJobs.idempotencyKey] }).returning();
      return j ?? null;
    });
    const job = row ?? (await existing());
    if (!job || job.requestHash !== requestHash) throw new HttpError(409, "idempotency_conflict", "Demande concurrente");
    if (!row) return reply.code(200).send({ job: jobInfo(job), replay: true });
    await log(req, "lipsync.job_create", scene.episodeId, { jobId: job.id, engine: input.engine, simulated: adapter.manifest.simulated });
    return reply.code(201).send({ job: jobInfo(job), replay: false });
  });

  app.get("/api/lipsync-jobs", async (req) => {
    const user = currentUser(req);
    const q = z.object({ shotId: uuid.optional(), limit: z.coerce.number().int().min(1).max(200).default(50) }).parse(req.query);
    if (q.shotId) await ownedShot(db, user.id, q.shotId, { allowArchived: true });
    const rows = await db.select().from(lipsyncJobs)
      .where(and(eq(lipsyncJobs.ownerId, user.id), q.shotId ? eq(lipsyncJobs.shotId, q.shotId) : undefined))
      .orderBy(desc(lipsyncJobs.createdAt)).limit(q.limit);
    return { items: rows.map(jobInfo) };
  });

  async function ownedJob(userId: string, id: string) {
    const [j] = await db.select().from(lipsyncJobs).where(and(eq(lipsyncJobs.id, id), eq(lipsyncJobs.ownerId, userId))).limit(1);
    if (!j) throw notFound("Tâche introuvable");
    return j;
  }

  app.get("/api/lipsync-jobs/:id", async (req) => {
    const { id } = idParam.parse(req.params);
    const j = await ownedJob(currentUser(req).id, id);
    const events = await db.select().from(lipsyncJobEvents).where(eq(lipsyncJobEvents.jobId, id)).orderBy(asc(lipsyncJobEvents.at));
    return { job: jobInfo(j), events: events.map((e) => ({ from: e.fromStatus, to: e.toStatus, actor: e.actor, note: e.note, at: e.at.toISOString() })) };
  });

  app.post("/api/lipsync-jobs/:id/cancel", async (req) => {
    const { id } = idParam.parse(req.params);
    const j = await ownedJob(currentUser(req).id, id);
    if (["completed", "failed", "canceled"].includes(j.status)) throw new HttpError(409, "job_finished", "Tâche déjà terminée");
    await db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('drama.actor', 'utilisateur', true), set_config('drama.reason', 'annulation demandée', true)`);
      if (j.status === "pending" && j.submitTries === 0) {
        await tx.update(lipsyncJobs).set({ status: "canceled", cancelRequestedAt: new Date(), finishedAt: new Date(), lastErrorCode: "canceled", lastErrorMessage: "annulée avant tout envoi" }).where(eq(lipsyncJobs.id, id));
      } else await tx.update(lipsyncJobs).set({ cancelRequestedAt: new Date(), nextRunAt: new Date() }).where(eq(lipsyncJobs.id, id));
    });
    return { job: jobInfo(await ownedJob(currentUser(req).id, id)) };
  });

  /** Résultat inconnu : l'utilisateur tranche (rien exécuté / exécuté / relancer en acceptant le risque de doublon). */
  app.post("/api/lipsync-jobs/:id/resolve-unknown", async (req) => {
    const { id } = idParam.parse(req.params);
    const input = unknownResolveSchema.parse(req.body);
    const j = await ownedJob(currentUser(req).id, id);
    if (j.status !== "failed" || !j.outcomeUnknown || j.unknownResolution) throw new HttpError(409, "not_unknown", "Cette tâche n'attend pas de décision");
    await db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('drama.actor', 'utilisateur', true), set_config('drama.reason', ${`résultat inconnu : ${input.decision}`}, true)`);
      if (input.decision === "resubmit") {
        await tx.update(lipsyncJobs).set({ status: "pending", unknownResolution: "resubmitted", finishedAt: null, submitTries: 0, nextRunAt: new Date(), lastErrorCode: null, lastErrorMessage: null }).where(eq(lipsyncJobs.id, id));
      } else {
        await tx.update(lipsyncJobs).set({ unknownResolution: input.decision, ...(input.decision === "executed" ? { actualAmount: j.estimatedAmount } : { actualAmount: "0" }) }).where(eq(lipsyncJobs.id, id));
      }
    });
    return { job: jobInfo(await ownedJob(currentUser(req).id, id)) };
  });
}

export function jobInfo(j: typeof lipsyncJobs.$inferSelect) {
  return {
    id: j.id, shotId: j.shotId, trackId: j.trackId, engine: j.adapterId, status: j.status, attemptCount: j.attemptCount, maxAttempts: j.maxAttempts,
    simulated: j.costNature === "simulated", costNature: j.costNature, estimatedAmount: j.estimatedAmount === null ? null : Number(j.estimatedAmount),
    actualAmount: j.actualAmount === null ? null : Number(j.actualAmount), currency: j.currency, outcomeUnknown: j.outcomeUnknown,
    unknownResolution: j.unknownResolution, cancelRequested: Boolean(j.cancelRequestedAt), result: j.result, input: j.input,
    lastErrorCode: j.lastErrorCode, lastErrorMessage: j.lastErrorMessage, createdAt: j.createdAt.toISOString(), finishedAt: j.finishedAt?.toISOString() ?? null,
  };
}
