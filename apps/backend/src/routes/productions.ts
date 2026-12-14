/**
 * Phase 4.10 — routes du graphe de production. Toutes les décisions importantes passent par l'utilisateur :
 * confirmation du plan, fourniture et validation des résultats, refaire une étape, valider l'export.
 */
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { and, asc, assetVersions, assets, desc, eq, inArray, isNull, mediaJobs, productionEvents, productionResults, productionTasks, productions, sql } from "@drama/database";
import { PROVIDED_KINDS, productionCreateSchema, provideResultSchema, type ProductionTaskKind } from "@drama/shared";
import type { AppContext } from "../app.js";
import { currentUser, requireUser } from "../lib/auth.js";
import { logActivity } from "../lib/activity.js";
import { HttpError, notFound } from "../lib/errors.js";
import { ownedScene } from "../lib/ownership.js";
import { activate, addCandidate, buildPlan, createProduction, invalidateDependents } from "../lib/production.js";

const uuid = z.string().uuid();
const idParam = z.object({ id: uuid });
type Task = typeof productionTasks.$inferSelect;
const asActor = (tx: { execute: (q: ReturnType<typeof sql>) => Promise<unknown> }, why: string) =>
  tx.execute(sql`select set_config('drama.actor', 'utilisateur', true), set_config('drama.reason', ${why}, true)`);

export async function productionRoutes(app: FastifyInstance, { db }: AppContext) {
  app.addHook("preHandler", requireUser);

  async function ownedProduction(userId: string, id: string) {
    const [p] = await db.select().from(productions).where(and(eq(productions.id, id), eq(productions.ownerId, userId))).limit(1);
    if (!p) throw notFound("Production introuvable");
    return p;
  }
  async function ownedTask(userId: string, id: string) {
    const [row] = await db.select({ t: productionTasks, p: productions }).from(productionTasks).innerJoin(productions, eq(productions.id, productionTasks.productionId))
      .where(and(eq(productionTasks.id, id), eq(productions.ownerId, userId))).limit(1);
    if (!row) throw notFound("Étape introuvable");
    return row;
  }
  const editable = (p: typeof productions.$inferSelect) => {
    if (p.status === "draft") throw new HttpError(409, "production_not_confirmed", "Confirme d'abord le plan de production");
    if (p.status === "canceled") throw new HttpError(409, "production_canceled", "Production annulée");
  };

  async function detail(id: string) {
    const [p] = await db.select().from(productions).where(eq(productions.id, id)).limit(1);
    const tasks = await db.select().from(productionTasks).where(eq(productionTasks.productionId, id)).orderBy(asc(productionTasks.position));
    const results = tasks.length ? await db.select({ r: productionResults, assetId: assetVersions.assetId, version: assetVersions.version, durationMs: assetVersions.durationMs, kind: assets.kind })
      .from(productionResults).leftJoin(assetVersions, eq(assetVersions.id, productionResults.assetVersionId)).leftJoin(assets, eq(assets.id, assetVersions.assetId))
      .where(sql`${productionResults.taskId} in (select id from production_tasks where production_id = ${id})`).orderBy(desc(productionResults.version)) : [];
    const cohIds = tasks.filter((t) => t.kind === "video" && t.mediaJobId).map((t) => t.mediaJobId!);
    const coh = cohIds.length ? await db.select({ id: mediaJobs.id, status: mediaJobs.status, result: mediaJobs.result }).from(mediaJobs).where(inArray(mediaJobs.id, cohIds)) : [];
    const events = await db.select().from(productionEvents).where(eq(productionEvents.productionId, id)).orderBy(desc(productionEvents.at)).limit(60);
    const res = (r: (typeof results)[number]) => ({
      id: r.r.id, version: r.r.version, status: r.r.status, origin: r.r.origin, note: r.r.note, data: r.r.data,
      asset: r.assetId ? { id: r.assetId, version: r.version!, durationMs: r.durationMs, kind: r.kind } : null, createdAt: r.r.createdAt.toISOString(),
    });
    return {
      production: { id: p!.id, title: p!.title, status: p!.status, sceneId: p!.sceneId, projectId: p!.projectId, settings: p!.settings, warnings: p!.planWarnings,
        confirmedAt: p!.confirmedAt?.toISOString() ?? null, completedAt: p!.completedAt?.toISOString() ?? null, createdAt: p!.createdAt.toISOString() },
      tasks: tasks.map((t) => {
        const mine = results.filter((r) => r.r.taskId === t.id);
        return {
          id: t.id, key: t.key, kind: t.kind, label: t.label, shotId: t.shotId, beatId: t.beatId, dependsOn: t.dependsOn, status: t.status, stale: t.stale,
          requiresValidation: t.requiresValidation, attempts: t.attempts, mediaJobId: t.mediaJobId, lastErrorCode: t.lastErrorCode, lastErrorMessage: t.lastErrorMessage,
          active: mine.find((r) => r.r.status === "active") ? res(mine.find((r) => r.r.status === "active")!) : null,
          candidate: mine.find((r) => r.r.status === "candidate") ? res(mine.find((r) => r.r.status === "candidate")!) : null,
          history: mine.map(res),
          coherence: t.kind === "video" && t.mediaJobId ? (() => {
            const j = coh.find((x) => x.id === t.mediaJobId);
            const r = (j?.result as { coherence?: { verdict: string; scores: unknown; findings: string[]; notice: string } } | null)?.coherence;
            return { status: j?.status ?? "pending", verdict: r?.verdict ?? null, scores: r?.scores ?? null, findings: r?.findings ?? [], notice: r?.notice ?? null };
          })() : null,
        };
      }),
      events: events.map((e) => ({ taskId: e.taskId, from: e.fromStatus, to: e.toStatus, actor: e.actor, note: e.note, at: e.at.toISOString() })),
      cost: { estimated: 0, currency: "EUR", note: "Traitements locaux (FFmpeg) et fichiers fournis : aucun fournisseur payant n'est appelé" },
    };
  }

  // ------------------------------------------------------------ plan

  /** Aperçu du plan (aucune écriture). */
  app.get("/api/scenes/:id/production-plan", async (req) => {
    const { id } = idParam.parse(req.params);
    await ownedScene(db, currentUser(req).id, id);
    const plan = await buildPlan(db, id);
    return { shots: plan.shots.map((s) => ({ id: s.id, title: s.title, durationMs: s.durationMs })), tasks: plan.tasks, warnings: plan.warnings, cost: { estimated: 0, currency: "EUR" } };
  });

  app.get("/api/scenes/:id/productions", async (req) => {
    const user = currentUser(req);
    const { id } = idParam.parse(req.params);
    await ownedScene(db, user.id, id);
    const rows = await db.select().from(productions).where(and(eq(productions.sceneId, id), eq(productions.ownerId, user.id))).orderBy(desc(productions.createdAt));
    return { items: rows.map((p) => ({ id: p.id, title: p.title, status: p.status, createdAt: p.createdAt.toISOString() })) };
  });

  app.post("/api/scenes/:id/productions", async (req, reply) => {
    const user = currentUser(req);
    const { id } = idParam.parse(req.params);
    const input = productionCreateSchema.parse(req.body ?? {});
    const { scene, projectId } = await ownedScene(db, user.id, id);
    const plan = await buildPlan(db, id);
    if (!plan.shots.length) throw new HttpError(409, "no_shots", "Cette scène n'a aucun plan");
    const open = await db.select({ id: productions.id }).from(productions).where(and(eq(productions.sceneId, id), sql`${productions.status} in ('draft','running','paused')`)).limit(1);
    if (open.length) throw new HttpError(409, "production_open", "Une production de cette scène est déjà ouverte : termine-la ou annule-la");
    const { production } = await createProduction(db, user.id, projectId, id, input.title ?? `Production — ${scene.title}`, input.settings);
    await logActivity(db, req, "production.create", { entityType: "production", entityId: production.id, meta: { sceneId: id, tasks: plan.tasks.length } });
    return reply.code(201).send(await detail(production.id));
  });

  app.get("/api/productions/:id", async (req) => {
    const { id } = idParam.parse(req.params);
    await ownedProduction(currentUser(req).id, id);
    return detail(id);
  });

  const transition = (to: "running" | "paused" | "canceled", from: string[], why: string) => async (req: FastifyRequest) => {
    const { id } = idParam.parse(req.params);
    const p = await ownedProduction(currentUser(req).id, id);
    if (!from.includes(p.status)) throw new HttpError(409, "production_transition", "Action impossible dans l'état actuel de la production");
    await db.transaction(async (tx) => {
      await asActor(tx, why);
      await tx.update(productions).set({ status: to, ...(p.status === "draft" ? { confirmedAt: new Date() } : {}) }).where(eq(productions.id, id));
    });
    await logActivity(db, req, `production.${why}`, { entityType: "production", entityId: id });
    return detail(id);
  };
  /** Étape 9 du cahier des charges : l'utilisateur confirme le plan présenté. */
  app.post("/api/productions/:id/confirm", transition("running", ["draft"], "confirm"));
  app.post("/api/productions/:id/pause", transition("paused", ["running"], "pause"));
  app.post("/api/productions/:id/resume", transition("running", ["paused"], "resume"));
  app.post("/api/productions/:id/cancel", transition("canceled", ["draft", "running", "paused"], "cancel"));

  // ------------------------------------------------------------ étapes

  /** Fournir le résultat d'une étape « vidéo » ou « voix » (fichier de l'Asset Vault du compte). */
  app.post("/api/production-tasks/:id/provide", async (req) => {
    const user = currentUser(req);
    const { id } = idParam.parse(req.params);
    const input = provideResultSchema.parse(req.body);
    const { t, p } = await ownedTask(user.id, id);
    editable(p);
    if (!PROVIDED_KINDS.includes(t.kind as ProductionTaskKind)) throw new HttpError(409, "not_provided_kind", "Le résultat de cette étape est calculé par le studio");
    if (t.status === "blocked" || t.status === "running") throw new HttpError(409, "task_not_ready", "Étape pas encore prête");
    const [a] = await db.select().from(assets).where(and(eq(assets.id, input.asset.assetId), eq(assets.ownerId, user.id), isNull(assets.archivedAt))).limit(1);
    if (!a) throw notFound("Média introuvable dans l'Asset Vault");
    const want = t.kind === "video" ? "video" : "audio";
    if (a.kind !== want) throw new HttpError(400, "wrong_media_kind", want === "video" ? "Il faut une vidéo" : "Il faut un fichier audio");
    const cond = input.asset.version ? and(eq(assetVersions.assetId, a.id), eq(assetVersions.version, input.asset.version)) : eq(assetVersions.assetId, a.id);
    const [v] = await db.select().from(assetVersions).where(cond).orderBy(desc(assetVersions.version)).limit(1);
    if (!v) throw notFound("Version du média introuvable");
    await db.transaction(async (tx) => {
      await addCandidate(tx, t, { assetVersionId: v.id, origin: "provided", note: input.note ?? null }, "utilisateur");
      await asActor(tx, "résultat fourni");
      await tx.update(productionTasks).set({ status: "awaiting_validation", mediaJobId: null, lastErrorCode: null, lastErrorMessage: null }).where(eq(productionTasks.id, t.id));
    });
    return detail(p.id);
  });

  /** Valider le candidat : il devient actif ; s'il remplace un résultat, seules les étapes dépendantes sont à refaire. */
  app.post("/api/production-tasks/:id/validate", async (req) => {
    const { id } = idParam.parse(req.params);
    const { t, p } = await ownedTask(currentUser(req).id, id);
    editable(p);
    const [c] = await db.select().from(productionResults).where(and(eq(productionResults.taskId, t.id), eq(productionResults.status, "candidate"))).limit(1);
    if (t.status !== "awaiting_validation" || !c) throw new HttpError(409, "nothing_to_validate", "Aucun résultat à valider");
    await db.transaction(async (tx) => activate(tx, t, c.id, "utilisateur", "validé par l'utilisateur"));
    await logActivity(db, req, "production.validate", { entityType: "production", entityId: p.id, meta: { task: t.key } });
    return detail(p.id);
  });

  /** Rejeter le candidat : l'étape est à refaire (à fournir à nouveau, ou relancée). Le résultat actif éventuel reste. */
  app.post("/api/production-tasks/:id/reject", async (req) => {
    const { id } = idParam.parse(req.params);
    const { t, p } = await ownedTask(currentUser(req).id, id);
    editable(p);
    if (t.status !== "awaiting_validation") throw new HttpError(409, "nothing_to_validate", "Aucun résultat à rejeter");
    await db.transaction(async (tx) => {
      await asActor(tx, "rejeté par l'utilisateur");
      await tx.update(productionResults).set({ status: "rejected", decidedAt: new Date() }).where(and(eq(productionResults.taskId, t.id), eq(productionResults.status, "candidate")));
      await tx.update(productionTasks).set({ status: PROVIDED_KINDS.includes(t.kind as ProductionTaskKind) ? "needs_input" : "queued" }).where(eq(productionTasks.id, t.id));
    });
    return detail(p.id);
  });

  /**
   * Refaire une étape déjà validée ou échouée (« modifier un seul plan sans refaire les autres ») : nouvelle
   * tentative ; le résultat actif reste en place jusqu'à la validation du nouveau.
   */
  app.post("/api/production-tasks/:id/redo", async (req) => {
    const { id } = idParam.parse(req.params);
    const { t, p } = await ownedTask(currentUser(req).id, id);
    editable(p);
    if (!["validated", "failed", "needs_input"].includes(t.status)) throw new HttpError(409, "task_busy", "Étape en cours : attends sa fin");
    if (t.kind === "lipsync") throw new HttpError(409, "not_redoable", "Cette étape suit la piste labiale validée dans l'éditeur de performance");
    const provided = PROVIDED_KINDS.includes(t.kind as ProductionTaskKind);
    await db.transaction(async (tx) => {
      await asActor(tx, "à refaire (demande de l'utilisateur)");
      await tx.update(productionTasks).set({ status: provided ? "needs_input" : "queued", mediaJobId: null, lastErrorCode: null, lastErrorMessage: null }).where(eq(productionTasks.id, t.id));
      if (p.status === "completed") await tx.update(productions).set({ status: "running", completedAt: null }).where(eq(productions.id, p.id));
      // L'étape n'est plus « validée » : ce qui en dépend attend son nouveau résultat.
      await invalidateDependents(tx, t as Task, "utilisateur");
    });
    return detail(p.id);
  });
}
