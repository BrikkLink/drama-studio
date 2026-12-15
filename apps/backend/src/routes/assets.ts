import path from "node:path";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { assetMetaSchema, assetTagsSchema, collectionSchema } from "@drama/shared";
import {
  and, assetTags, assetVersions, assets, collectionItems, collections, desc, eq, isNull, projects, sql,
} from "@drama/database";
import type { AppContext } from "../app.js";
import { currentUser, requireUser } from "../lib/auth.js";
import { logActivity } from "../lib/activity.js";
import { HttpError, badRequest, notFound } from "../lib/errors.js";
import { ImportRejected } from "../lib/asset-import.js";

const idParam = z.object({ id: z.string().uuid() });
const versionParam = z.object({ id: z.string().uuid(), version: z.coerce.number().int().positive() });
const listQuery = z.object({
  category: z.string().regex(/^[a-z_]{2,30}$/).optional(),
  tag: z.string().trim().min(1).max(40).optional(),
  collectionId: z.string().uuid().optional(),
  favorite: z.enum(["true", "false"]).optional(),
  kind: z.enum(["image", "video", "audio"]).optional(),
  projectId: z.string().uuid().optional(),
  q: z.string().trim().max(100).optional(),
});

export async function assetRoutes(app: FastifyInstance, { db, storage, importer }: AppContext) {
  app.addHook("preHandler", requireUser);

  /**
   * Import d'un fichier (multipart, champ "file"). Champs optionnels : name, projectId.
   * Le type est détecté sur le contenu réel. Doublon exact (même SHA-256) => renvoie l'existant.
   */
  app.post("/api/assets", async (req, reply) => {
    const user = currentUser(req);
    const part = await req.file();
    if (!part) throw badRequest("no_file", "Aucun fichier reçu");

    // Circuit unique (le même que celui des générations) : format réel, tailles, lecture technique, stockage.
    let staged;
    try {
      staged = await importer.stage(part.file, { wasTruncated: () => part.file.truncated, origin: "upload" });
    } catch (e) {
      if (e instanceof ImportRejected) throw new HttpError(e.statusCode, e.code === "wrong_kind" ? "unsupported_format" : e.code, e.message);
      throw e;
    }

    const fields = part.fields as Record<string, { value?: unknown } | undefined>;
    const rawName = typeof fields.name?.value === "string" ? fields.name.value : "";
    const rawProject = typeof fields.projectId?.value === "string" ? fields.projectId.value : "";
    const originalName = path.basename(part.filename || "fichier").slice(0, 200);
    const name = (rawName.trim() || originalName.replace(/\.[^.]+$/, "")).slice(0, 200) || "Sans nom";

    let projectId: string | null = null;
    if (rawProject) {
      const pid = z.string().uuid().safeParse(rawProject);
      if (!pid.success) throw badRequest("bad_project", "Projet invalide");
      const owned = await db.select({ id: projects.id }).from(projects)
        .where(and(eq(projects.id, pid.data), eq(projects.ownerId, user.id))).limit(1);
      if (!owned.length) throw notFound("Projet introuvable");
      projectId = pid.data;
    }

    const rec = await db.transaction((tx) => importer.record(tx, user.id, staged, { name, projectId, originalName, sourceProvider: "import" }));
    if (rec.duplicate) return reply.code(200).send({ duplicate: true, asset: { id: rec.assetId, name: rec.assetName } });

    const [asset] = await db.select().from(assets).where(eq(assets.id, rec.assetId));
    const [version] = await db.select().from(assetVersions).where(eq(assetVersions.id, rec.versionId));
    await logActivity(db, req, "asset.import", {
      entityType: "asset", entityId: rec.assetId,
      meta: { name, format: staged.media.format, size: staged.size },
    });
    return reply.code(201).send({ duplicate: false, asset, version });
  });

  app.get("/api/assets", async (req) => {
    const user = currentUser(req);
    const q = listQuery.parse(req.query);
    const conds = [eq(assets.ownerId, user.id), isNull(assets.archivedAt)];
    if (q.kind) conds.push(eq(assets.kind, q.kind));
    if (q.projectId) conds.push(eq(assets.projectId, q.projectId));
    if (q.category) conds.push(eq(assets.category, q.category));
    if (q.favorite === "true") conds.push(eq(assets.isFavorite, true));
    if (q.tag) conds.push(sql`exists (select 1 from asset_tags t where t.asset_id = "assets"."id" and t.tag = ${q.tag.toLowerCase()})`);
    if (q.collectionId) conds.push(sql`exists (select 1 from collection_items ci join collections c on c.id = ci.collection_id where ci.asset_id = "assets"."id" and c.id = ${q.collectionId} and c.owner_id = ${user.id})`);
    if (q.q) conds.push(sql`${assets.name} ILIKE ${"%" + q.q.replace(/[%_\\]/g, "\\$&") + "%"}`);
    const items = await db.select({
      id: assets.id, name: assets.name, kind: assets.kind, projectId: assets.projectId,
      validationStatus: assets.validationStatus, isFavorite: assets.isFavorite, category: assets.category, createdAt: assets.createdAt,
      // Requête corrélée écrite en SQL explicite : les colonnes doivent être qualifiées par leur table.
      latestVersion: sql<number>`(select max(av.version) from asset_versions av where av.asset_id = "assets"."id")`.mapWith(Number),
    }).from(assets).where(and(...conds)).orderBy(desc(assets.createdAt)).limit(200);
    return { items };
  });

  app.get("/api/assets/:id", async (req) => {
    const user = currentUser(req);
    const { id } = idParam.parse(req.params);
    const [a] = await db.select().from(assets).where(and(eq(assets.id, id), eq(assets.ownerId, user.id))).limit(1);
    if (!a) throw notFound("Ressource introuvable");
    const versions = await db.select().from(assetVersions)
      .where(eq(assetVersions.assetId, id)).orderBy(desc(assetVersions.version));
    const tags = (await db.select({ tag: assetTags.tag }).from(assetTags).where(eq(assetTags.assetId, id))).map((t) => t.tag).sort();
    const inCollections = (await db.select({ id: collections.id, name: collections.name }).from(collectionItems).innerJoin(collections, eq(collections.id, collectionItems.collectionId))
      .where(and(eq(collectionItems.assetId, id), isNull(collections.archivedAt)))).map((c) => ({ id: c.id, name: c.name }));
    return { asset: a, versions, tags, collections: inCollections };
  });

  /** Téléchargement / prévisualisation d'une version. */
  app.get("/api/assets/:id/versions/:version/file", async (req, reply) => {
    const user = currentUser(req);
    const { id, version } = versionParam.parse(req.params);
    const [row] = await db.select({ v: assetVersions }).from(assetVersions)
      .innerJoin(assets, eq(assets.id, assetVersions.assetId))
      .where(and(eq(assetVersions.assetId, id), eq(assetVersions.version, version), eq(assets.ownerId, user.id)))
      .limit(1);
    if (!row) throw notFound("Fichier introuvable");
    const v = row.v;
    reply.header("Content-Type", v.mimeType);
    reply.header("Content-Length", String(v.sizeBytes));
    reply.header("X-Content-Type-Options", "nosniff");
    reply.header("Cache-Control", "private, max-age=31536000, immutable");
    // Un SVG peut contenir du script : on l'isole totalement.
    if (v.format === "svg") reply.header("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; sandbox");
    const safeName = v.originalName.replace(/[^\w.\- ]/g, "_");
    reply.header("Content-Disposition", `inline; filename="${safeName}"`);
    return reply.send(storage.open(v.storageKey));
  });

  /** Métadonnées (nom, description, catégorie, licence, favori). Le fichier lui-même ne change jamais. */
  app.patch("/api/assets/:id", async (req) => {
    const user = currentUser(req);
    const { id } = idParam.parse(req.params);
    const input = assetMetaSchema.parse(req.body);
    const [a] = await db.update(assets).set({ ...input, updatedAt: new Date() })
      .where(and(eq(assets.id, id), eq(assets.ownerId, user.id), isNull(assets.archivedAt))).returning();
    if (!a) throw notFound("Ressource introuvable");
    await logActivity(db, req, "asset.update", { entityType: "asset", entityId: id, meta: { fields: Object.keys(input) } });
    return { asset: a };
  });

  // ---------------------------------------------------------------- Phase 2b

  /** Nouvelle version d'un fichier (même type) ; les versions précédentes et ce qui les utilise ne changent pas. */
  app.post("/api/assets/:id/versions", async (req, reply) => {
    const user = currentUser(req);
    const { id } = idParam.parse(req.params);
    const [own] = await db.select({ id: assets.id }).from(assets).where(and(eq(assets.id, id), eq(assets.ownerId, user.id), isNull(assets.archivedAt))).limit(1);
    if (!own) throw notFound("Ressource introuvable");
    const part = await req.file();
    if (!part) throw badRequest("no_file", "Aucun fichier reçu");
    let staged;
    try { staged = await importer.stage(part.file, { wasTruncated: () => part.file.truncated, origin: "upload-version" }); } catch (e) {
      if (e instanceof ImportRejected) throw new HttpError(e.statusCode, e.code === "wrong_kind" ? "unsupported_format" : e.code, e.message);
      throw e;
    }
    let rec;
    try { rec = await db.transaction((tx) => importer.recordVersion(tx, user.id, id, staged, path.basename(part.filename || "fichier"))); } catch (e) {
      if (e instanceof ImportRejected) throw new HttpError(e.statusCode, e.statusCode === 415 ? "wrong_media_kind" : "not_found", e.message);
      throw e;
    }
    if (!rec.duplicate) await logActivity(db, req, "asset.new_version", { entityType: "asset", entityId: id, meta: { version: rec.version } });
    return reply.code(rec.duplicate ? 200 : 201).send({ duplicate: rec.duplicate, version: rec.version });
  });

  app.put("/api/assets/:id/tags", async (req) => {
    const user = currentUser(req);
    const { id } = idParam.parse(req.params);
    const { tags } = assetTagsSchema.parse(req.body);
    const [own] = await db.select({ id: assets.id }).from(assets).where(and(eq(assets.id, id), eq(assets.ownerId, user.id))).limit(1);
    if (!own) throw notFound("Ressource introuvable");
    const uniq = [...new Set(tags)];
    await db.transaction(async (tx) => {
      await tx.delete(assetTags).where(eq(assetTags.assetId, id));
      if (uniq.length) await tx.insert(assetTags).values(uniq.map((tag) => ({ assetId: id, tag })));
    });
    return { tags: uniq.sort() };
  });

  app.get("/api/tags", async (req) => {
    const user = currentUser(req);
    const rows = await db.execute<{ tag: string; n: number }>(sql`select t.tag, count(*)::int as n from asset_tags t join assets a on a.id = t.asset_id
      where a.owner_id = ${user.id} and a.archived_at is null group by t.tag order by n desc, t.tag limit 200`);
    return { items: rows.rows };
  });

  app.get("/api/collections", async (req) => {
    const user = currentUser(req);
    const rows = await db.execute<{ id: string; name: string; description: string | null; n: number }>(sql`select c.id, c.name, c.description,
      (select count(*)::int from collection_items ci join assets a on a.id = ci.asset_id where ci.collection_id = c.id and a.archived_at is null) as n
      from collections c where c.owner_id = ${user.id} and c.archived_at is null order by c.name`);
    return { items: rows.rows };
  });

  app.post("/api/collections", async (req, reply) => {
    const user = currentUser(req);
    const input = collectionSchema.parse(req.body);
    const [c] = await db.insert(collections).values({ ownerId: user.id, name: input.name, description: input.description ?? null }).returning();
    return reply.code(201).send({ collection: c });
  });

  async function ownedCollection(userId: string, id: string) {
    const [c] = await db.select().from(collections).where(and(eq(collections.id, id), eq(collections.ownerId, userId), isNull(collections.archivedAt))).limit(1);
    if (!c) throw notFound("Collection introuvable");
    return c;
  }
  app.patch("/api/collections/:id", async (req) => {
    const user = currentUser(req);
    const { id } = idParam.parse(req.params);
    const input = collectionSchema.parse(req.body);
    await ownedCollection(user.id, id);
    const [c] = await db.update(collections).set({ name: input.name, description: input.description ?? null, updatedAt: new Date() }).where(eq(collections.id, id)).returning();
    return { collection: c };
  });
  /** Archiver une collection ne touche à aucun fichier. */
  app.post("/api/collections/:id/archive", async (req) => {
    const user = currentUser(req);
    const { id } = idParam.parse(req.params);
    await ownedCollection(user.id, id);
    await db.update(collections).set({ archivedAt: new Date() }).where(eq(collections.id, id));
    return { ok: true };
  });
  app.post("/api/collections/:id/items", async (req) => {
    const user = currentUser(req);
    const { id } = idParam.parse(req.params);
    const { assetId } = z.object({ assetId: z.string().uuid() }).strict().parse(req.body);
    await ownedCollection(user.id, id);
    const [a] = await db.select({ id: assets.id }).from(assets).where(and(eq(assets.id, assetId), eq(assets.ownerId, user.id), isNull(assets.archivedAt))).limit(1);
    if (!a) throw notFound("Ressource introuvable");
    await db.insert(collectionItems).values({ collectionId: id, assetId }).onConflictDoNothing();
    return { ok: true };
  });
  app.post("/api/collections/:id/items/:assetId/remove", async (req) => {
    const user = currentUser(req);
    const { id, assetId } = z.object({ id: z.string().uuid(), assetId: z.string().uuid() }).parse(req.params);
    await ownedCollection(user.id, id);
    await db.delete(collectionItems).where(and(eq(collectionItems.collectionId, id), eq(collectionItems.assetId, assetId)));
    return { ok: true };
  });

  /** Archivage (aucune suppression définitive). */
  app.post("/api/assets/:id/archive", async (req) => {
    const user = currentUser(req);
    const { id } = idParam.parse(req.params);
    const [a] = await db.update(assets).set({ archivedAt: new Date() })
      .where(and(eq(assets.id, id), eq(assets.ownerId, user.id), isNull(assets.archivedAt)))
      .returning({ id: assets.id });
    if (!a) throw notFound("Ressource introuvable");
    await logActivity(db, req, "asset.archive", { entityType: "asset", entityId: id });
    return { ok: true };
  });
}
