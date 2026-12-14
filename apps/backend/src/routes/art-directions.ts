/**
 * Phase 4.7 — bible artistique d'une série (projet), VERSIONNÉE et protégée, sur le modèle des voix (4.6) :
 *  - plusieurs bibles possibles par projet (multi-styles), une seule principale ;
 *  - une version validée ou rejetée ne change plus (garde-fou dans la base) : on en crée une nouvelle ;
 *  - la version en service ne change que sur demande EXPLICITE (`makeCurrent` ou /current) ;
 *  - les plans verrouillés gardent la version figée à leur verrouillage, quoi qu'il arrive ensuite.
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { and, artDirectionReferences, artDirectionVersions, artDirections, eq, isNull, sql } from "@drama/database";
import {
  artDirectionCreateSchema, artDirectionCurrentSchema, artDirectionReferenceSchema, artDirectionUpdateSchema,
  artDirectionValidateSchema, artDirectionVersionCreateSchema, artDirectionVersionUpdateSchema,
} from "@drama/shared";
import type { AppContext } from "../app.js";
import { currentUser, requireUser } from "../lib/auth.js";
import { logActivity } from "../lib/activity.js";
import { HttpError, badRequest, notFound } from "../lib/errors.js";
import { ownedProject, resolveAssetVersion } from "../lib/ownership.js";
import { artDirectionInfos, type Tx } from "../lib/staging.js";

const uuid = z.string().uuid();
const idParam = z.object({ id: uuid });
const versionParams = z.object({ id: uuid, versionId: uuid });
const frozen = () => new HttpError(409, "art_direction_version_frozen", "Version figée (validée ou rejetée) : crée une nouvelle version");

export async function artDirectionRoutes(app: FastifyInstance, { db }: AppContext) {
  app.addHook("preHandler", requireUser);

  async function owned(userId: string, id: string) {
    const [a] = await db.select().from(artDirections).where(eq(artDirections.id, id)).limit(1);
    if (!a || a.archivedAt) throw notFound("Bible introuvable");
    await ownedProject(db, userId, a.projectId).catch(() => { throw notFound("Bible introuvable"); });
    return a;
  }
  async function ownedVersion(userId: string, p: z.infer<typeof versionParams>) {
    const a = await owned(userId, p.id);
    const [v] = await db.select().from(artDirectionVersions)
      .where(and(eq(artDirectionVersions.id, p.versionId), eq(artDirectionVersions.artDirectionId, a.id))).limit(1);
    if (!v) throw notFound("Version introuvable");
    return { a, v };
  }
  const respond = async (projectId: string, id: string) => ({ artDirection: (await artDirectionInfos(db, projectId)).find((x) => x.id === id) ?? null });
  const log = (req: Parameters<typeof logActivity>[1], action: string, projectId: string, meta: Record<string, unknown>) =>
    logActivity(db, req, action, { entityType: "project", entityId: projectId, meta });

  async function nextVersion(tx: Tx, adId: string) {
    await tx.execute(sql`select 1 from art_directions where id = ${adId} for update`);
    const [{ next }] = (await tx.execute<{ next: number }>(sql`select coalesce(max(version), 0)::int + 1 as next from art_direction_versions where art_direction_id = ${adId}`)).rows as [{ next: number }];
    return next;
  }
  const versionValues = (input: z.infer<typeof artDirectionVersionUpdateSchema>) => Object.fromEntries(
    Object.entries(input).filter(([, v]) => v !== undefined),
  ) as Partial<typeof artDirectionVersions.$inferInsert>;

  app.get("/api/projects/:id/art-directions", async (req) => {
    const user = currentUser(req);
    const { id } = idParam.parse(req.params);
    await ownedProject(db, user.id, id);
    return { artDirections: await artDirectionInfos(db, id) };
  });

  /** Nouvelle bible + sa première version (brouillon). La première bible d'un projet devient la principale. */
  app.post("/api/projects/:id/art-directions", async (req, reply) => {
    const user = currentUser(req);
    const { id } = idParam.parse(req.params);
    const { name, isPrimary, ...fields } = artDirectionCreateSchema.parse(req.body);
    await ownedProject(db, user.id, id);
    const created = await db.transaction(async (tx) => {
      await tx.execute(sql`select 1 from projects where id = ${id} for update`);
      const [existing] = await tx.select({ id: artDirections.id }).from(artDirections)
        .where(and(eq(artDirections.projectId, id), eq(artDirections.isPrimary, true), isNull(artDirections.archivedAt))).limit(1);
      const primary = !existing || isPrimary === true;
      if (primary && existing) await tx.update(artDirections).set({ isPrimary: false }).where(eq(artDirections.id, existing.id));
      const [a] = await tx.insert(artDirections).values({ projectId: id, name, isPrimary: primary }).returning();
      await tx.insert(artDirectionVersions).values({ artDirectionId: a!.id, version: 1, ...versionValues(fields), styleFamily: fields.styleFamily, stylePrompt: fields.stylePrompt });
      return a!;
    });
    await log(req, "art_direction.create", id, { artDirectionId: created.id, name, primary: created.isPrimary });
    return reply.code(201).send(await respond(id, created.id));
  });

  app.get("/api/art-directions/:id", async (req) => {
    const user = currentUser(req);
    const { id } = idParam.parse(req.params);
    const a = await owned(user.id, id);
    return respond(a.projectId, id);
  });

  /** Renommer, ou en faire EXPLICITEMENT la bible principale de la série. */
  app.patch("/api/art-directions/:id", async (req) => {
    const user = currentUser(req);
    const { id } = idParam.parse(req.params);
    const input = artDirectionUpdateSchema.parse(req.body);
    const a = await owned(user.id, id);
    await db.transaction(async (tx) => {
      if (input.isPrimary && !a.isPrimary) {
        await tx.update(artDirections).set({ isPrimary: false }).where(and(eq(artDirections.projectId, a.projectId), eq(artDirections.isPrimary, true)));
        await tx.update(artDirections).set({ isPrimary: true }).where(eq(artDirections.id, id));
      }
      if (input.name) await tx.update(artDirections).set({ name: input.name }).where(eq(artDirections.id, id));
    });
    await log(req, "art_direction.update", a.projectId, { artDirectionId: id, fields: Object.keys(input) });
    return respond(a.projectId, id);
  });

  /** Archiver une bible secondaire (la principale doit d'abord être remplacée). Les plans verrouillés gardent leur version. */
  app.post("/api/art-directions/:id/archive", async (req) => {
    const user = currentUser(req);
    const { id } = idParam.parse(req.params);
    const a = await owned(user.id, id);
    if (a.isPrimary) throw new HttpError(409, "primary_art_direction", "C'est la bible principale de la série : choisis-en d'abord une autre");
    await db.update(artDirections).set({ archivedAt: new Date() }).where(eq(artDirections.id, id));
    await log(req, "art_direction.archive", a.projectId, { artDirectionId: id });
    return { ok: true };
  });

  app.post("/api/art-directions/:id/versions", async (req, reply) => {
    const user = currentUser(req);
    const { id } = idParam.parse(req.params);
    const { basedOnVersionId, ...fields } = artDirectionVersionCreateSchema.parse(req.body);
    const a = await owned(user.id, id);
    const v = await db.transaction(async (tx) => {
      if (basedOnVersionId) {
        const [b] = await tx.select({ id: artDirectionVersions.id }).from(artDirectionVersions)
          .where(and(eq(artDirectionVersions.id, basedOnVersionId), eq(artDirectionVersions.artDirectionId, id))).limit(1);
        if (!b) throw badRequest("based_on_other_art_direction", "La version d'origine n'appartient pas à cette bible");
      }
      const version = await nextVersion(tx, id);
      const [row] = await tx.insert(artDirectionVersions).values({
        artDirectionId: id, version, basedOnVersionId: basedOnVersionId ?? null, ...versionValues(fields),
        styleFamily: fields.styleFamily, stylePrompt: fields.stylePrompt,
      }).returning();
      // Les références de style de la version d'origine sont reprises (mêmes fichiers, aucune copie).
      if (basedOnVersionId) {
        await tx.execute(sql`insert into art_direction_references (version_id, asset_version_id, note)
          select ${row!.id}, asset_version_id, note from art_direction_references where version_id = ${basedOnVersionId}`);
      }
      return row!;
    });
    await log(req, "art_direction.version_create", a.projectId, { artDirectionId: id, version: v.version });
    return reply.code(201).send(await respond(a.projectId, id));
  });

  /** Modifier un BROUILLON (une version validée ou rejetée ne change plus). */
  app.patch("/api/art-directions/:id/versions/:versionId", async (req) => {
    const user = currentUser(req);
    const p = versionParams.parse(req.params);
    const input = artDirectionVersionUpdateSchema.parse(req.body);
    const { a, v } = await ownedVersion(user.id, p);
    if (v.status !== "draft") throw frozen();
    await db.update(artDirectionVersions).set(versionValues(input)).where(eq(artDirectionVersions.id, v.id));
    await log(req, "art_direction.version_update", a.projectId, { artDirectionId: a.id, version: v.version, fields: Object.keys(input) });
    return respond(a.projectId, a.id);
  });

  app.post("/api/art-directions/:id/versions/:versionId/validate", async (req) => {
    const user = currentUser(req);
    const p = versionParams.parse(req.params);
    const input = artDirectionValidateSchema.parse(req.body);
    const { a, v } = await ownedVersion(user.id, p);
    if (v.status !== "draft") throw frozen();
    const becameCurrent = await db.transaction(async (tx) => {
      await tx.update(artDirectionVersions).set({ status: "validated", validatedAt: new Date() }).where(eq(artDirectionVersions.id, v.id));
      const makeCurrent = input.makeCurrent || a.currentVersionId === null;
      if (makeCurrent) await tx.update(artDirections).set({ currentVersionId: v.id, updatedAt: new Date() }).where(eq(artDirections.id, a.id));
      return makeCurrent;
    });
    await log(req, "art_direction.version_validate", a.projectId, { artDirectionId: a.id, version: v.version, becameCurrent, previousCurrent: a.currentVersionId });
    return respond(a.projectId, a.id);
  });

  app.post("/api/art-directions/:id/versions/:versionId/reject", async (req) => {
    const user = currentUser(req);
    const p = versionParams.parse(req.params);
    const { a, v } = await ownedVersion(user.id, p);
    if (v.status !== "draft") throw frozen();
    await db.update(artDirectionVersions).set({ status: "rejected" }).where(eq(artDirectionVersions.id, v.id));
    await log(req, "art_direction.version_reject", a.projectId, { artDirectionId: a.id, version: v.version });
    return respond(a.projectId, a.id);
  });

  app.post("/api/art-directions/:id/current", async (req) => {
    const user = currentUser(req);
    const { id } = idParam.parse(req.params);
    const input = artDirectionCurrentSchema.parse(req.body);
    const a = await owned(user.id, id);
    const [v] = await db.select().from(artDirectionVersions)
      .where(and(eq(artDirectionVersions.id, input.versionId), eq(artDirectionVersions.artDirectionId, id))).limit(1);
    if (!v) throw notFound("Version introuvable");
    if (v.status !== "validated") throw new HttpError(409, "art_direction_version_not_validated", "Seule une version validée peut être mise en service");
    await db.update(artDirections).set({ currentVersionId: v.id, updatedAt: new Date() }).where(eq(artDirections.id, id));
    await log(req, "art_direction.current", a.projectId, { artDirectionId: id, from: a.currentVersionId, to: v.id, version: v.version });
    return respond(a.projectId, id);
  });

  /** Référence de style (image de l'Asset Vault du même compte), sur un BROUILLON seulement. */
  app.post("/api/art-directions/:id/versions/:versionId/references", async (req, reply) => {
    const user = currentUser(req);
    const p = versionParams.parse(req.params);
    const input = artDirectionReferenceSchema.parse(req.body);
    const { a, v } = await ownedVersion(user.id, p);
    if (v.status !== "draft") throw frozen();
    const av = await resolveAssetVersion(db, user.id, input.assetId, "image", input.version);
    await db.insert(artDirectionReferences).values({ versionId: v.id, assetVersionId: av.id, note: input.note ?? null }).onConflictDoNothing();
    await log(req, "art_direction.reference_add", a.projectId, { artDirectionId: a.id, version: v.version });
    return reply.code(201).send(await respond(a.projectId, a.id));
  });

  app.post("/api/art-directions/:id/versions/:versionId/references/:referenceId/remove", async (req) => {
    const user = currentUser(req);
    const p = versionParams.extend({ referenceId: uuid }).parse(req.params);
    const { a, v } = await ownedVersion(user.id, p);
    if (v.status !== "draft") throw frozen();
    const res = await db.delete(artDirectionReferences)
      .where(and(eq(artDirectionReferences.id, p.referenceId), eq(artDirectionReferences.versionId, v.id))).returning();
    if (!res.length) throw notFound("Référence introuvable");
    await log(req, "art_direction.reference_remove", a.projectId, { artDirectionId: a.id, version: v.version });
    return respond(a.projectId, a.id);
  });
}
