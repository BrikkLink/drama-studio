/**
 * Phase 7 — Final Cut : timelines (création, révisions conservées, restauration), aperçu et export par le worker
 * média, création depuis une production. Aucun fichier d'origine n'est modifié.
 */
import { randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { and, assetVersions, assets, desc, eq, isNull, mediaJobs, productions, sql, timelineExports, timelineRevisions, timelines, type Database } from "@drama/database";
import { layoutTimeline, timelineCreateSchema, timelineDataSchema, timelineUpdateSchema, type MediaKind, type TimelineData } from "@drama/shared";
import type { AppContext } from "../app.js";
import { currentUser, requireUser } from "../lib/auth.js";
import { logActivity } from "../lib/activity.js";
import { HttpError, notFound } from "../lib/errors.js";
import { ownedProject } from "../lib/ownership.js";
import { productionTimeline } from "../lib/production.js";
import { createMediaJob, mediaJobInfo } from "./media.js";

const uuid = z.string().uuid();
const idParam = z.object({ id: uuid });
type Row = typeof timelines.$inferSelect;

/** Fige chaque référence sur une version précise du compte (type de média contrôlé) et renvoie les durées. */
async function freeze(db: Database, userId: string, data: TimelineData) {
  const durations: Record<string, number | null> = {};
  const one = async (ref: { assetId: string; version?: number | undefined }, kinds: MediaKind[]) => {
    const [a] = await db.select().from(assets).where(and(eq(assets.id, ref.assetId), eq(assets.ownerId, userId), isNull(assets.archivedAt))).limit(1);
    if (!a) throw notFound("Média introuvable dans l'Asset Vault");
    if (!kinds.includes(a.kind)) throw new HttpError(400, "wrong_media_kind", `Type de média refusé ici (${a.kind})`);
    const cond = ref.version ? and(eq(assetVersions.assetId, a.id), eq(assetVersions.version, ref.version)) : eq(assetVersions.assetId, a.id);
    const [v] = await db.select().from(assetVersions).where(cond).orderBy(desc(assetVersions.version)).limit(1);
    if (!v) throw notFound("Version du média introuvable");
    ref.version = v.version;
    durations[`${a.id}:${v.version}`] = v.durationMs;
  };
  for (const c of data.video) await one(c.source, ["video"]);
  for (const c of data.audio) await one(c.source, ["audio", "video"]);
  return durations;
}

export async function finalCutRoutes(app: FastifyInstance, { db }: AppContext) {
  app.addHook("preHandler", requireUser);

  async function owned(userId: string, id: string) {
    const [t] = await db.select().from(timelines).where(and(eq(timelines.id, id), eq(timelines.ownerId, userId))).limit(1);
    if (!t) throw notFound("Timeline introuvable");
    return t;
  }
  async function detail(t: Row) {
    const data = timelineDataSchema.parse(t.data);
    const durations: Record<string, number | null> = {};
    const names: Record<string, string> = {};
    for (const r of [...data.video.map((c) => c.source), ...data.audio.map((c) => c.source)]) {
      const [v] = await db.select({ d: assetVersions.durationMs, name: assets.name }).from(assetVersions).innerJoin(assets, eq(assets.id, assetVersions.assetId))
        .where(and(eq(assetVersions.assetId, r.assetId), eq(assetVersions.version, r.version ?? 1))).limit(1);
      durations[`${r.assetId}:${r.version ?? ""}`] = v?.d ?? null;
      names[r.assetId] = v?.name ?? "?";
    }
    const exps = await db.select({ e: timelineExports, j: mediaJobs }).from(timelineExports).innerJoin(mediaJobs, eq(mediaJobs.id, timelineExports.mediaJobId))
      .where(eq(timelineExports.timelineId, t.id)).orderBy(desc(timelineExports.createdAt)).limit(20);
    return {
      timeline: { id: t.id, title: t.title, projectId: t.projectId, productionId: t.productionId, revision: t.revision, data, updatedAt: t.updatedAt.toISOString(), archived: Boolean(t.archivedAt) },
      layout: layoutTimeline(data, durations), names, durations,
      exports: exps.map(({ e, j }) => ({ id: e.id, revision: e.revision, preview: e.preview, createdAt: e.createdAt.toISOString(), job: mediaJobInfo(j) })),
    };
  }

  app.get("/api/timelines", async (req) => {
    const user = currentUser(req);
    const q = z.object({ projectId: uuid.optional() }).parse(req.query);
    if (q.projectId) await ownedProject(db, user.id, q.projectId);
    const rows = await db.select().from(timelines).where(and(eq(timelines.ownerId, user.id), isNull(timelines.archivedAt), q.projectId ? eq(timelines.projectId, q.projectId) : undefined)).orderBy(desc(timelines.updatedAt));
    return { items: rows.map((t) => ({ id: t.id, title: t.title, projectId: t.projectId, revision: t.revision, clips: (t.data as TimelineData).video?.length ?? 0, updatedAt: t.updatedAt.toISOString() })) };
  });

  async function insert(userId: string, projectId: string, title: string, data: TimelineData, productionId: string | null) {
    await freeze(db, userId, data);
    return db.transaction(async (tx) => {
      const [t] = await tx.insert(timelines).values({ ownerId: userId, projectId, title, data, productionId }).returning();
      await tx.insert(timelineRevisions).values({ timelineId: t!.id, revision: 1, title, data });
      return t!;
    });
  }

  app.post("/api/timelines", async (req, reply) => {
    const user = currentUser(req);
    const input = timelineCreateSchema.parse(req.body);
    await ownedProject(db, user.id, input.projectId);
    const t = await insert(user.id, input.projectId, input.title, timelineDataSchema.parse(input.data ?? {}), null);
    await logActivity(db, req, "timeline.create", { entityType: "timeline", entityId: t.id });
    return reply.code(201).send(await detail(t));
  });

  /** Timeline pré-remplie depuis une production (résultats actifs de chaque plan + sous-titres des dialogues). */
  app.post("/api/productions/:id/timeline", async (req, reply) => {
    const user = currentUser(req);
    const { id } = idParam.parse(req.params);
    const [p] = await db.select().from(productions).where(and(eq(productions.id, id), eq(productions.ownerId, user.id))).limit(1);
    if (!p) throw notFound("Production introuvable");
    const data = await productionTimeline(db, p);
    if (!data.video.length) throw new HttpError(409, "nothing_to_edit", "Aucun plan validé dans cette production");
    const t = await insert(user.id, p.projectId, `Montage — ${p.title}`, data, p.id);
    await logActivity(db, req, "timeline.from_production", { entityType: "timeline", entityId: t.id, meta: { productionId: id } });
    return reply.code(201).send(await detail(t));
  });

  app.get("/api/timelines/:id", async (req) => {
    const { id } = idParam.parse(req.params);
    return detail(await owned(currentUser(req).id, id));
  });

  /** Enregistrer : refusé si quelqu'un (un autre onglet) a enregistré entre-temps ; chaque révision est conservée. */
  app.put("/api/timelines/:id", async (req) => {
    const user = currentUser(req);
    const { id } = idParam.parse(req.params);
    const input = timelineUpdateSchema.parse(req.body);
    const t = await owned(user.id, id);
    if (t.archivedAt) throw new HttpError(409, "timeline_archived", "Timeline archivée");
    await freeze(db, user.id, input.data);
    const row = await db.transaction(async (tx) => {
      const [u] = await tx.update(timelines).set({ data: input.data, title: input.title ?? t.title, revision: sql`${timelines.revision} + 1`, updatedAt: new Date() })
        .where(and(eq(timelines.id, id), eq(timelines.revision, input.baseRevision))).returning();
      if (!u) return null;
      await tx.insert(timelineRevisions).values({ timelineId: id, revision: u.revision, title: u.title, data: input.data });
      return u;
    });
    if (!row) throw new HttpError(409, "revision_conflict", "La timeline a été modifiée ailleurs : recharge-la avant d'enregistrer");
    return detail(row);
  });

  app.get("/api/timelines/:id/revisions", async (req) => {
    const { id } = idParam.parse(req.params);
    await owned(currentUser(req).id, id);
    const rows = await db.select().from(timelineRevisions).where(eq(timelineRevisions.timelineId, id)).orderBy(desc(timelineRevisions.revision));
    return { items: rows.map((r) => ({ revision: r.revision, title: r.title, clips: (r.data as TimelineData).video.length, createdAt: r.createdAt.toISOString() })) };
  });

  /** Restaurer une ancienne révision = nouvelle révision avec l'ancien contenu (l'historique reste intact). */
  app.post("/api/timelines/:id/restore", async (req) => {
    const user = currentUser(req);
    const { id } = idParam.parse(req.params);
    const { revision } = z.object({ revision: z.number().int().min(1) }).strict().parse(req.body);
    const t = await owned(user.id, id);
    const [old] = await db.select().from(timelineRevisions).where(and(eq(timelineRevisions.timelineId, id), eq(timelineRevisions.revision, revision))).limit(1);
    if (!old) throw notFound("Révision introuvable");
    const data = timelineDataSchema.parse(old.data);
    await freeze(db, user.id, data);
    const row = await db.transaction(async (tx) => {
      const [u] = await tx.update(timelines).set({ data, title: old.title, revision: t.revision + 1, updatedAt: new Date() }).where(and(eq(timelines.id, id), eq(timelines.revision, t.revision))).returning();
      if (!u) return null;
      await tx.insert(timelineRevisions).values({ timelineId: id, revision: u.revision, title: u.title, data });
      return u;
    });
    if (!row) throw new HttpError(409, "revision_conflict", "La timeline a été modifiée ailleurs");
    return detail(row);
  });

  /** Aperçu rapide (720p) ou export final de la révision actuelle, par le worker média. */
  app.post("/api/timelines/:id/render", async (req, reply) => {
    const user = currentUser(req);
    const { id } = idParam.parse(req.params);
    const { preview } = z.object({ preview: z.boolean().default(false) }).strict().parse(req.body ?? {});
    const t = await owned(user.id, id);
    const data = timelineDataSchema.parse(t.data);
    if (!data.video.length) throw new HttpError(409, "empty_timeline", "Ajoute au moins un clip vidéo");
    const { job } = await createMediaJob(db, user.id, { idempotencyKey: `tl-${randomUUID()}`, projectId: t.projectId, spec: { op: "render_timeline", timeline: data, preview } });
    await db.insert(timelineExports).values({ timelineId: id, revision: t.revision, preview, mediaJobId: job.id });
    await logActivity(db, req, preview ? "timeline.preview" : "timeline.export", { entityType: "timeline", entityId: id, meta: { revision: t.revision } });
    return reply.code(201).send(await detail(t));
  });

  app.post("/api/timelines/:id/archive", async (req) => {
    const { id } = idParam.parse(req.params);
    await owned(currentUser(req).id, id);
    await db.update(timelines).set({ archivedAt: new Date() }).where(eq(timelines.id, id));
    return { ok: true };
  });
}
