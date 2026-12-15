import type { FastifyInstance } from "fastify";
import {
  activityLogs, and, assetVersions, assets, characters, count, desc, environments, episodes, eq, isNull, projects, scenes, seasons, sql,
} from "@drama/database";
import type { DashboardStats } from "@drama/shared";
import type { AppContext } from "../app.js";
import { currentUser, requireUser } from "../lib/auth.js";

/** Chiffres réels uniquement — aucune valeur simulée. */
export async function dashboardRoutes(app: FastifyInstance, { db }: AppContext) {
  app.get("/api/dashboard", { preHandler: requireUser }, async (req): Promise<DashboardStats> => {
    const user = currentUser(req);
    const live = (t: typeof assets | typeof projects) => and(eq(t.ownerId, user.id), isNull(t.archivedAt));

    const [[p], [a], [s], recent, activity, [c], [e], [env], [sc]] = await Promise.all([
      db.select({ n: count() }).from(projects).where(live(projects)),
      db.select({ n: count() }).from(assets).where(live(assets)),
      db.select({ bytes: sql<string>`coalesce(sum(${assetVersions.sizeBytes}), 0)` })
        .from(assetVersions).innerJoin(assets, eq(assets.id, assetVersions.assetId)).where(live(assets)),
      db.select({ id: assets.id, name: assets.name, kind: assets.kind, createdAt: assets.createdAt })
        .from(assets).where(live(assets)).orderBy(desc(assets.createdAt)).limit(6),
      db.select({ id: activityLogs.id, action: activityLogs.action, createdAt: activityLogs.createdAt, meta: activityLogs.meta })
        .from(activityLogs).where(eq(activityLogs.userId, user.id)).orderBy(desc(activityLogs.createdAt)).limit(10),
      db.select({ n: count() }).from(characters).where(and(eq(characters.ownerId, user.id), isNull(characters.archivedAt))),
      db.select({ n: count() }).from(episodes)
        .innerJoin(seasons, eq(seasons.id, episodes.seasonId)).innerJoin(projects, eq(projects.id, seasons.projectId))
        .where(and(eq(projects.ownerId, user.id), isNull(projects.archivedAt), isNull(episodes.archivedAt))),
      db.select({ n: count() }).from(environments).where(and(eq(environments.ownerId, user.id), isNull(environments.archivedAt))),
      db.select({ n: count() }).from(scenes)
        .innerJoin(episodes, eq(episodes.id, scenes.episodeId)).innerJoin(seasons, eq(seasons.id, episodes.seasonId))
        .innerJoin(projects, eq(projects.id, seasons.projectId))
        .where(and(eq(projects.ownerId, user.id), isNull(projects.archivedAt), isNull(episodes.archivedAt), isNull(scenes.archivedAt))),
    ]);

    const extra = (await db.execute<{ pr: number; pc: number; mj: number; gp: number; tl: number }>(sql`select
      (select count(*)::int from productions where owner_id = ${user.id} and status in ('running','paused')) as pr,
      (select count(*)::int from productions where owner_id = ${user.id} and status = 'completed') as pc,
      (select count(*)::int from media_jobs where owner_id = ${user.id} and status in ('pending','running')) as mj,
      (select count(*)::int from generation_requests where owner_id = ${user.id} and status in ('queued','preparing','running')) as gp,
      (select count(*)::int from timelines where owner_id = ${user.id} and archived_at is null) as tl`)).rows[0]!;
    return {
      productionsRunning: extra.pr, productionsCompleted: extra.pc, mediaJobsActive: extra.mj, generationsPending: extra.gp, timelines: extra.tl,
      projects: p?.n ?? 0,
      assets: a?.n ?? 0,
      characters: c?.n ?? 0,
      episodes: e?.n ?? 0,
      environments: env?.n ?? 0,
      scenes: sc?.n ?? 0,
      storageBytes: Number(s?.bytes ?? 0),
      recentAssets: recent.map((r) => ({ ...r, createdAt: r.createdAt.toISOString() })),
      recentActivity: activity.map((r) => ({ ...r, createdAt: r.createdAt.toISOString() })),
    };
  });
}
