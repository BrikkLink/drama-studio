/**
 * World Builder : décors réutilisables, variantes (jour/nuit, météo), angles de caméra,
 * mobilier et objets, références visuelles versionnées (module commun), cohérence, liens projets.
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import {
  and, asc, desc, environmentCameraAngles, environmentProjects, environmentProps, environmentReferences,
  environmentRevisions, environmentVariants, environments, episodeEnvironments, episodes, eq, isNull, projects,
  scenes, seasons, sequences, sql,
} from "@drama/database";
import {
  angleSchema, environmentCreateSchema, environmentReferenceCreateSchema, environmentUpdateSchema, propSchema, variantSchema,
} from "@drama/shared";
import type { AppContext } from "../app.js";
import { currentUser, requireUser } from "../lib/auth.js";
import { logActivity } from "../lib/activity.js";
import { HttpError, badRequest, notFound } from "../lib/errors.js";
import { ownedEnvironment, ownedProject, resolveAssetVersion } from "../lib/ownership.js";
import { ENVIRONMENT_REFERENCES, addVersion, registerReferenceRoutes, withVersions } from "../lib/references.js";

const uuid = z.string().uuid();
const idParam = z.object({ id: uuid });
const itemParams = z.object({ id: uuid, itemId: uuid });
const like = (q: string) => "%" + q.replace(/[%_\\]/g, "\\$&") + "%";

const SNAPSHOT_KEYS = [
  "name", "category", "description", "location", "palette", "lighting", "mood",
  "identityPrompt", "neverChange", "allowedVariations",
] as const;
const snapshot = (e: Record<string, unknown>) => Object.fromEntries(SNAPSHOT_KEYS.map((k) => [k, e[k] ?? null]));

export async function environmentRoutes(app: FastifyInstance, { db }: AppContext) {
  app.addHook("preHandler", requireUser);
  const log = (req: Parameters<typeof logActivity>[1], action: string, envId: string, meta: Record<string, unknown> = {}) =>
    logActivity(db, req, `environment.${action}`, { entityType: "environment", entityId: envId, meta });

  // ---------------------------------------------------------------- décors

  app.get("/api/environments", async (req) => {
    const user = currentUser(req);
    const q = z.object({ q: z.string().trim().max(100).optional(), projectId: uuid.optional(), category: z.string().max(30).optional() }).parse(req.query);
    const conds = [eq(environments.ownerId, user.id), isNull(environments.archivedAt)];
    if (q.q) conds.push(sql`(${environments.name} ILIKE ${like(q.q)} OR ${environments.location} ILIKE ${like(q.q)})`);
    if (q.category) conds.push(sql`${environments.category}::text = ${q.category}`);
    if (q.projectId) conds.push(sql`exists (select 1 from environment_projects ep where ep.environment_id = ${environments.id} and ep.project_id = ${q.projectId})`);
    const items = await db.select({
      id: environments.id, name: environments.name, category: environments.category, location: environments.location,
      projectCount: sql<number>`(select count(*) from environment_projects ep where ep.environment_id = "environments"."id")`.mapWith(Number),
      variantCount: sql<number>`(select count(*) from environment_variants v where v.environment_id = "environments"."id" and v.archived_at is null)`.mapWith(Number),
      sceneCount: sql<number>`(select count(*) from scenes s where s.environment_id = "environments"."id" and s.archived_at is null)`.mapWith(Number),
      cover: sql<{ assetId: string; version: number } | null>`(
        select json_build_object('assetId', av.asset_id, 'version', av.version)
        from environment_references r
        join environment_reference_versions rv on rv.id = r.current_version_id
        join asset_versions av on av.id = rv.asset_version_id
        where r.environment_id = "environments"."id" and r.archived_at is null
        order by (r.kind = 'establishing') desc, r.is_priority desc, r.created_at asc limit 1)`,
    }).from(environments).where(and(...conds)).orderBy(asc(environments.name)).limit(500);
    return { items };
  });

  app.post("/api/environments", async (req, reply) => {
    const user = currentUser(req);
    const input = environmentCreateSchema.parse(req.body);
    const env = await db.transaction(async (tx) => {
      const [e] = await tx.insert(environments).values({ ...input, ownerId: user.id }).returning();
      await tx.insert(environmentRevisions).values({ environmentId: e!.id, revision: 1, snapshot: snapshot(e!), createdBy: user.id });
      return e!;
    });
    await log(req, "create", env.id, { name: env.name });
    return reply.code(201).send({ environment: env });
  });

  app.get("/api/environments/:id", async (req) => {
    const user = currentUser(req);
    const { id } = idParam.parse(req.params);
    const env = await ownedEnvironment(db, user.id, id, { allowArchived: true });
    const [projectRows, variants, angles, props, refs, episodeRows, sceneRows] = await Promise.all([
      db.select({ id: projects.id, name: projects.name }).from(environmentProjects)
        .innerJoin(projects, eq(projects.id, environmentProjects.projectId)).where(eq(environmentProjects.environmentId, id)).orderBy(asc(projects.name)),
      db.select().from(environmentVariants).where(and(eq(environmentVariants.environmentId, id), isNull(environmentVariants.archivedAt))).orderBy(desc(environmentVariants.isDefault), asc(environmentVariants.createdAt)),
      db.select().from(environmentCameraAngles).where(and(eq(environmentCameraAngles.environmentId, id), isNull(environmentCameraAngles.archivedAt))).orderBy(asc(environmentCameraAngles.createdAt)),
      db.select().from(environmentProps).where(and(eq(environmentProps.environmentId, id), isNull(environmentProps.archivedAt))).orderBy(asc(environmentProps.createdAt)),
      db.select().from(environmentReferences).where(and(eq(environmentReferences.environmentId, id), isNull(environmentReferences.archivedAt))).orderBy(asc(environmentReferences.createdAt)),
      db.select({ id: episodes.id, number: episodes.number, title: episodes.title, seasonNumber: seasons.number,
        projectId: projects.id, projectName: projects.name, defaultVariantId: episodeEnvironments.defaultVariantId })
        .from(episodeEnvironments).innerJoin(episodes, eq(episodes.id, episodeEnvironments.episodeId))
        .innerJoin(seasons, eq(seasons.id, episodes.seasonId)).innerJoin(projects, eq(projects.id, seasons.projectId))
        .where(and(eq(episodeEnvironments.environmentId, id), isNull(episodes.archivedAt)))
        .orderBy(asc(projects.name), asc(seasons.number), asc(episodes.number)),
      db.select({ id: scenes.id, title: scenes.title, episodeId: scenes.episodeId, episodeTitle: episodes.title,
        sequenceTitle: sequences.title, variantId: scenes.environmentVariantId, angleId: scenes.cameraAngleId })
        .from(scenes).innerJoin(sequences, eq(sequences.id, scenes.sequenceId)).innerJoin(episodes, eq(episodes.id, scenes.episodeId))
        .where(and(eq(scenes.environmentId, id), isNull(scenes.archivedAt), isNull(sequences.archivedAt), isNull(episodes.archivedAt))),
    ]);
    return {
      environment: env, projects: projectRows, variants, angles, props,
      references: await withVersions(db, ENVIRONMENT_REFERENCES, refs), episodes: episodeRows, scenes: sceneRows,
    };
  });

  app.patch("/api/environments/:id", async (req) => {
    const user = currentUser(req);
    const { id } = idParam.parse(req.params);
    const patch = environmentUpdateSchema.parse(req.body);
    await ownedEnvironment(db, user.id, id);
    const env = await db.transaction(async (tx) => {
      const [e] = await tx.update(environments).set({ ...patch, revision: sql`${environments.revision} + 1` }).where(eq(environments.id, id)).returning();
      await tx.insert(environmentRevisions).values({ environmentId: id, revision: e!.revision, snapshot: snapshot(e!), createdBy: user.id });
      return e!;
    });
    await log(req, "update", id, { fields: Object.keys(patch), revision: env.revision });
    return { environment: env };
  });

  app.get("/api/environments/:id/revisions", async (req) => {
    const user = currentUser(req);
    const { id } = idParam.parse(req.params);
    await ownedEnvironment(db, user.id, id, { allowArchived: true });
    return { items: await db.select().from(environmentRevisions).where(eq(environmentRevisions.environmentId, id)).orderBy(desc(environmentRevisions.revision)) };
  });

  app.post("/api/environments/:id/archive", async (req) => {
    const user = currentUser(req);
    const { id } = idParam.parse(req.params);
    await ownedEnvironment(db, user.id, id);
    await db.update(environments).set({ archivedAt: new Date() }).where(eq(environments.id, id));
    await log(req, "archive", id);
    return { ok: true };
  });

  app.post("/api/environments/:id/restore", async (req) => {
    const user = currentUser(req);
    const { id } = idParam.parse(req.params);
    await ownedEnvironment(db, user.id, id, { allowArchived: true });
    await db.update(environments).set({ archivedAt: null }).where(eq(environments.id, id));
    await log(req, "restore", id);
    return { ok: true };
  });

  // ---------------------------------------------------------------- projets

  app.post("/api/environments/:id/projects", async (req, reply) => {
    const user = currentUser(req);
    const { id } = idParam.parse(req.params);
    const { projectId } = z.object({ projectId: uuid }).parse(req.body);
    await ownedEnvironment(db, user.id, id);
    await ownedProject(db, user.id, projectId);
    await db.insert(environmentProjects).values({ environmentId: id, projectId }).onConflictDoNothing();
    await log(req, "project_link", id, { projectId });
    return reply.code(201).send({ ok: true });
  });

  app.post("/api/environments/:id/projects/:projectId/remove", async (req) => {
    const user = currentUser(req);
    const { id, projectId } = z.object({ id: uuid, projectId: uuid }).parse(req.params);
    await ownedEnvironment(db, user.id, id);
    const used = await db.select({ e: episodeEnvironments.episodeId }).from(episodeEnvironments)
      .innerJoin(episodes, eq(episodes.id, episodeEnvironments.episodeId)).innerJoin(seasons, eq(seasons.id, episodes.seasonId))
      .where(and(eq(episodeEnvironments.environmentId, id), eq(seasons.projectId, projectId))).limit(1);
    if (used.length) throw new HttpError(409, "in_use", "Ce décor est utilisé dans un épisode de ce projet. Retire-le d'abord de l'épisode.");
    const res = await db.delete(environmentProjects)
      .where(and(eq(environmentProjects.environmentId, id), eq(environmentProjects.projectId, projectId))).returning();
    if (!res.length) throw notFound("Lien introuvable");
    await log(req, "project_unlink", id, { projectId });
    return { ok: true };
  });

  // ---------------------------------------------------------------- variantes, angles, objets

  const groups = [
    { path: "variants", table: environmentVariants, schema: variantSchema, label: "variant", usedBy: "environment_variant_id" },
    { path: "angles", table: environmentCameraAngles, schema: angleSchema, label: "angle", usedBy: "camera_angle_id" },
    { path: "props", table: environmentProps, schema: propSchema, label: "prop", usedBy: null },
  ] as const;

  for (const g of groups) {
    const table = g.table as typeof environmentVariants; // colonnes communes : id, environmentId, archivedAt
    const setDefault = async (tx: Parameters<Parameters<typeof db.transaction>[0]>[0], envId: string, values: Record<string, unknown>) => {
      if (g.label === "variant" && values.isDefault) {
        await tx.update(environmentVariants).set({ isDefault: false }).where(eq(environmentVariants.environmentId, envId));
      }
    };

    app.post(`/api/environments/:id/${g.path}`, async (req, reply) => {
      const user = currentUser(req);
      const { id } = idParam.parse(req.params);
      const input = g.schema.parse(req.body) as Record<string, unknown>;
      await ownedEnvironment(db, user.id, id);
      const row = await db.transaction(async (tx) => {
        await setDefault(tx, id, input);
        const [r] = await tx.insert(table).values({ ...(input as typeof environmentVariants.$inferInsert), environmentId: id }).returning();
        return r!;
      });
      await log(req, `${g.label}_create`, id, { name: input.name });
      return reply.code(201).send({ item: row });
    });

    app.patch(`/api/environments/:id/${g.path}/:itemId`, async (req) => {
      const user = currentUser(req);
      const { id, itemId } = itemParams.parse(req.params);
      const input = g.schema.partial().parse(req.body) as Record<string, unknown>;
      await ownedEnvironment(db, user.id, id);
      const row = await db.transaction(async (tx) => {
        await setDefault(tx, id, input);
        const [r] = await tx.update(table).set(input).where(and(eq(table.id, itemId), eq(table.environmentId, id), isNull(table.archivedAt))).returning();
        return r;
      });
      if (!row) throw notFound();
      await log(req, `${g.label}_update`, id);
      return { item: row };
    });

    app.post(`/api/environments/:id/${g.path}/:itemId/archive`, async (req) => {
      const user = currentUser(req);
      const { id, itemId } = itemParams.parse(req.params);
      await ownedEnvironment(db, user.id, id);
      if (g.usedBy) {
        const used = await db.execute(sql`select 1 from scenes where ${sql.identifier(g.usedBy)} = ${itemId} and archived_at is null limit 1`);
        if (used.rows.length) throw new HttpError(409, "in_use", "Utilisé par au moins une scène : change d'abord la scène.");
      }
      const [row] = await db.update(table).set({ archivedAt: new Date(), ...(g.label === "variant" ? { isDefault: false } : {}) })
        .where(and(eq(table.id, itemId), eq(table.environmentId, id), isNull(table.archivedAt))).returning();
      if (!row) throw notFound();
      await log(req, `${g.label}_archive`, id);
      return { ok: true };
    });
  }

  // ---------------------------------------------------------------- références visuelles

  registerReferenceRoutes(app, db, ENVIRONMENT_REFERENCES);

  app.post("/api/environments/:id/references", async (req, reply) => {
    const user = currentUser(req);
    const { id } = idParam.parse(req.params);
    const input = environmentReferenceCreateSchema.parse(req.body);
    await ownedEnvironment(db, user.id, id);

    // Chaque type exige (et seulement lui) son élément de rattachement, qui doit appartenir à CE décor.
    const parents = [
      { kind: "variant", value: input.variantId, table: environmentVariants, label: "Variante" },
      { kind: "angle", value: input.angleId, table: environmentCameraAngles, label: "Angle" },
      { kind: "prop", value: input.propId, table: environmentProps, label: "Objet" },
    ] as const;
    for (const p of parents) {
      if (input.kind === p.kind && !p.value) throw badRequest("bad_parent", `${p.label} manquant pour ce type de référence`);
      if (input.kind !== p.kind && p.value) throw badRequest("bad_parent", "Ce type de référence ne se rattache pas à cet élément");
      if (p.value) {
        const t = p.table as typeof environmentVariants;
        const [found] = await db.select({ id: t.id }).from(t).where(and(eq(t.id, p.value), eq(t.environmentId, id), isNull(t.archivedAt))).limit(1);
        if (!found) throw notFound(`${p.label} introuvable`);
      }
    }

    const av = await resolveAssetVersion(db, user.id, input.assetId, "image", input.assetVersion);
    const result = await db.transaction(async (tx) => {
      const [ref] = await tx.insert(environmentReferences).values({
        environmentId: id, kind: input.kind, label: input.label ?? null, isPriority: input.isPriority ?? false,
        variantId: input.variantId ?? null, angleId: input.angleId ?? null, propId: input.propId ?? null,
      }).returning();
      const v = await addVersion(tx, ENVIRONMENT_REFERENCES, ref!.id, av.id);
      return { reference: { ...ref!, currentVersionId: v.id }, version: v };
    });
    await log(req, "reference_create", id, { kind: input.kind, assetId: input.assetId });
    return reply.code(201).send(result);
  });
}
