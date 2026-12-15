/**
 * Phase 4.9 — routes du worker média. Le navigateur ne choisit qu'une opération de la liste fermée et des
 * ressources de son Asset Vault ; le serveur fige les versions, vérifie le propriétaire et met la tâche en file.
 * Aucun argument FFmpeg, aucun chemin et aucune commande ne viennent du navigateur.
 */
import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { and, asc, assetVersions, assets, desc, eq, isNull, mediaJobEvents, mediaJobs, sql, type Database } from "@drama/database";
import { MEDIA_ASPECTS, MEDIA_CODECS, MEDIA_FPS, MEDIA_HEIGHTS, MEDIA_OP_LABELS, mediaJobCreateSchema, type AssetRef, type MediaKind, type MediaOp } from "@drama/shared";
import type { AppContext } from "../app.js";
import { currentUser, requireUser } from "../lib/auth.js";
import { logActivity } from "../lib/activity.js";
import { HttpError, badRequest, notFound } from "../lib/errors.js";
import { ownedProject, ownedScene, ownedShot } from "../lib/ownership.js";
import { canonical } from "../lib/staging.js";

const uuid = z.string().uuid();
const idParam = z.object({ id: uuid });
const sha = (v: unknown) => createHash("sha256").update(canonical(v)).digest("hex");
type JobRow = typeof mediaJobs.$inferSelect;

let ffmpegVersion: Promise<string | null> | null = null;
const ffmpegInfo = () => (ffmpegVersion ??= promisify(execFile)("ffmpeg", ["-hide_banner", "-version"], { timeout: 5000 })
  .then((r) => r.stdout.split("\n")[0]?.replace(/ Copyright.*$/, "") ?? null, () => null));

export function mediaJobInfo(j: JobRow) {
  const r = j.result as null | { qc?: { ok: boolean }; warnings?: string[]; asset?: { id: string; version: number; duplicate: boolean } };
  return {
    id: j.id, op: j.op, label: MEDIA_OP_LABELS[j.op as MediaOp["op"]] ?? j.op, status: j.status, attemptCount: j.attemptCount, maxAttempts: j.maxAttempts,
    projectId: j.projectId, sceneId: j.sceneId, shotId: j.shotId, spec: j.spec, result: j.result, output: r?.asset ?? null,
    cancelRequested: Boolean(j.cancelRequestedAt), lastErrorCode: j.lastErrorCode, lastErrorMessage: j.lastErrorMessage,
    createdAt: j.createdAt.toISOString(), startedAt: j.startedAt?.toISOString() ?? null, finishedAt: j.finishedAt?.toISOString() ?? null,
  };
}

/** Références de l'opération, dans l'ordre attendu par le moteur, avec le type de média accepté. */
function refsOf(spec: MediaOp): Array<{ ref: AssetRef; kinds: MediaKind[]; set: (r: AssetRef) => void }> {
  switch (spec.op) {
    case "check": return [{ ref: spec.source, kinds: ["video", "audio", "image"], set: (r) => { spec.source = r; } }];
    case "analyze": return [{ ref: spec.source, kinds: ["video", "image"], set: (r) => { spec.source = r; } },
      ...spec.references.map((x, i) => ({ ref: x, kinds: ["video", "image"] as MediaKind[], set: (r: AssetRef) => { spec.references[i] = r; } }))];
    case "trim": return [{ ref: spec.source, kinds: ["video", "audio"], set: (r) => { spec.source = r; } }];
    case "mix_lines": return [{ ref: spec.video, kinds: ["video"], set: (r) => { spec.video = r; } },
      ...spec.lines.map((l) => ({ ref: l.audio, kinds: ["audio"] as MediaKind[], set: (r: AssetRef) => { l.audio = r; } }))];
    case "assemble": return spec.clips.map((c) => ({ ref: c.source, kinds: ["video"] as MediaKind[], set: (r: AssetRef) => { c.source = r; } }));
    case "render_final": return [{ ref: spec.source, kinds: ["video"], set: (r) => { spec.source = r; } }];
    case "clean_audio": return [{ ref: spec.source, kinds: ["audio", "video"], set: (r) => { spec.source = r; } }];
    case "render_timeline": return [
      ...spec.timeline.video.map((c) => ({ ref: c.source, kinds: ["video"] as MediaKind[], set: (r: AssetRef) => { c.source = r; } })),
      ...spec.timeline.audio.map((c) => ({ ref: c.source, kinds: ["audio", "video"] as MediaKind[], set: (r: AssetRef) => { c.source = r; } })),
    ];
  }
}

/**
 * Création d'une tâche média (route ET graphe de production) : propriétaire vérifié pour chaque fichier, projet,
 * scène et plan ; versions figées ; idempotence par clé.
 */
export async function createMediaJob(db: Database, userId: string, input: z.infer<typeof mediaJobCreateSchema>): Promise<{ job: JobRow; replay: boolean }> {
  const spec = structuredClone(input.spec) as MediaOp;
  let projectId = input.projectId ?? null;
  let sceneId = input.sceneId ?? null;
  if (input.shotId) {
    const s = await ownedShot(db, userId, input.shotId);
    if (sceneId && sceneId !== s.scene.id) throw badRequest("shot_not_in_scene", "Ce plan n'appartient pas à cette scène");
    sceneId = s.scene.id; projectId ??= s.projectId;
    if (projectId !== s.projectId) throw badRequest("wrong_project", "Ce plan n'appartient pas à ce projet");
  } else if (sceneId) {
    const s = await ownedScene(db, userId, sceneId);
    projectId ??= s.projectId;
    if (projectId !== s.projectId) throw badRequest("wrong_project", "Cette scène n'appartient pas à ce projet");
  } else if (projectId) await ownedProject(db, userId, projectId);
  const versionIds: string[] = [];
  for (const r of refsOf(spec)) {
    const [a] = await db.select().from(assets).where(and(eq(assets.id, r.ref.assetId), eq(assets.ownerId, userId), isNull(assets.archivedAt))).limit(1);
    if (!a) throw notFound("Média introuvable dans l'Asset Vault");
    if (!r.kinds.includes(a.kind)) throw new HttpError(400, "wrong_media_kind", `Type de média refusé pour cette opération (${a.kind})`);
    const cond = r.ref.version ? and(eq(assetVersions.assetId, a.id), eq(assetVersions.version, r.ref.version)) : eq(assetVersions.assetId, a.id);
    const [v] = await db.select().from(assetVersions).where(cond).orderBy(desc(assetVersions.version)).limit(1);
    if (!v) throw notFound("Version du média introuvable");
    r.set({ assetId: a.id, version: v.version });
    versionIds.push(v.id);
  }
  const requestHash = sha({ spec, projectId, sceneId, shotId: input.shotId ?? null });
  const existing = async () => (await db.select().from(mediaJobs).where(and(eq(mediaJobs.ownerId, userId), eq(mediaJobs.idempotencyKey, input.idempotencyKey))).limit(1))[0];
  const prev = await existing();
  if (prev) {
    if (prev.requestHash !== requestHash) throw new HttpError(409, "idempotency_conflict", "Cette clé a déjà servi pour une autre demande");
    return { job: prev, replay: true };
  }
  const row = await db.transaction(async (tx) => {
    await tx.execute(sql`select set_config('drama.actor', 'utilisateur', true), set_config('drama.reason', 'création', true)`);
    const [j] = await tx.insert(mediaJobs).values({
      ownerId: userId, projectId, sceneId, shotId: input.shotId ?? null, op: spec.op, spec, inputVersionIds: versionIds,
      idempotencyKey: input.idempotencyKey, requestHash,
    }).onConflictDoNothing({ target: [mediaJobs.ownerId, mediaJobs.idempotencyKey] }).returning();
    return j ?? null;
  });
  const job = row ?? (await existing());
  if (!job || job.requestHash !== requestHash) throw new HttpError(409, "idempotency_conflict", "Demande concurrente");
  return { job, replay: !row };
}

export async function mediaRoutes(app: FastifyInstance, { db, config }: AppContext) {
  app.addHook("preHandler", requireUser);

  app.get("/api/media/capabilities", async () => ({
    ffmpeg: await ffmpegInfo(),
    operations: Object.entries(MEDIA_OP_LABELS).map(([id, label]) => ({ id, label })),
    aspects: MEDIA_ASPECTS, resolutions: MEDIA_HEIGHTS, fps: MEDIA_FPS, codecs: MEDIA_CODECS,
    limits: { timeoutSec: config.MEDIA_TIMEOUT_SEC, maxMemoryMb: config.MEDIA_MAX_MEMORY_MB, maxOutputMb: config.MAX_VIDEO_MB, threads: config.MEDIA_THREADS },
  }));

  /** Crée une tâche (idempotente). Les versions des fichiers sont figées ici. */
  app.post("/api/media-jobs", { config: { rateLimit: { max: config.GENERATION_RATE_LIMIT_PER_MIN, timeWindow: "1 minute" } } }, async (req, reply) => {
    const user = currentUser(req);
    const input = mediaJobCreateSchema.parse(req.body);
    const { job, replay } = await createMediaJob(db, user.id, input);
    if (!replay) await logActivity(db, req, "media.job_create", { entityType: "media_job", entityId: job.id, meta: { op: job.op } });
    return reply.code(replay ? 200 : 201).send({ job: mediaJobInfo(job), replay });
  });

  app.get("/api/media-jobs", async (req) => {
    const user = currentUser(req);
    const q = z.object({ shotId: uuid.optional(), sceneId: uuid.optional(), limit: z.coerce.number().int().min(1).max(200).default(50) }).parse(req.query);
    if (q.shotId) await ownedShot(db, user.id, q.shotId, { allowArchived: true });
    if (q.sceneId) await ownedScene(db, user.id, q.sceneId);
    const rows = await db.select().from(mediaJobs)
      .where(and(eq(mediaJobs.ownerId, user.id), q.shotId ? eq(mediaJobs.shotId, q.shotId) : undefined, q.sceneId ? eq(mediaJobs.sceneId, q.sceneId) : undefined))
      .orderBy(desc(mediaJobs.createdAt)).limit(q.limit);
    return { items: rows.map(mediaJobInfo) };
  });

  async function owned(userId: string, id: string) {
    const [j] = await db.select().from(mediaJobs).where(and(eq(mediaJobs.id, id), eq(mediaJobs.ownerId, userId))).limit(1);
    if (!j) throw notFound("Tâche introuvable");
    return j;
  }

  app.get("/api/media-jobs/:id", async (req) => {
    const { id } = idParam.parse(req.params);
    const j = await owned(currentUser(req).id, id);
    const events = await db.select().from(mediaJobEvents).where(eq(mediaJobEvents.jobId, id)).orderBy(asc(mediaJobEvents.at));
    return { job: mediaJobInfo(j), events: events.map((e) => ({ from: e.fromStatus, to: e.toStatus, actor: e.actor, note: e.note, at: e.at.toISOString() })) };
  });

  app.post("/api/media-jobs/:id/cancel", async (req) => {
    const { id } = idParam.parse(req.params);
    const j = await owned(currentUser(req).id, id);
    if (!["pending", "running"].includes(j.status)) throw new HttpError(409, "job_finished", "Tâche déjà terminée");
    await db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('drama.actor', 'utilisateur', true), set_config('drama.reason', 'annulation demandée', true)`);
      if (j.status === "pending") {
        await tx.update(mediaJobs).set({ status: "canceled", cancelRequestedAt: new Date(), finishedAt: new Date(), lastErrorCode: "canceled", lastErrorMessage: "Annulée avant traitement" })
          .where(and(eq(mediaJobs.id, id), eq(mediaJobs.status, "pending")));
      } else await tx.update(mediaJobs).set({ cancelRequestedAt: new Date() }).where(eq(mediaJobs.id, id));
    });
    return { job: mediaJobInfo(await owned(currentUser(req).id, id)) };
  });

  /** Relancer une tâche échouée : nouvelle tentative, mêmes entrées figées. */
  app.post("/api/media-jobs/:id/retry", async (req) => {
    const { id } = idParam.parse(req.params);
    const j = await owned(currentUser(req).id, id);
    if (j.status !== "failed") throw new HttpError(409, "not_failed", "Seule une tâche échouée se relance");
    if (j.attemptCount >= 10) throw new HttpError(409, "too_many_attempts", "Trop de tentatives : crée une nouvelle tâche");
    await db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('drama.actor', 'utilisateur', true), set_config('drama.reason', 'relance manuelle', true)`);
      await tx.update(mediaJobs).set({ status: "pending", finishedAt: null, nextRunAt: new Date(), maxAttempts: Math.min(10, j.attemptCount + 1), lastErrorCode: null, lastErrorMessage: null, result: null })
        .where(eq(mediaJobs.id, id));
    });
    return { job: mediaJobInfo(await owned(currentUser(req).id, id)) };
  });
}
