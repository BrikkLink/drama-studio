import path from "node:path";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import {
  and, assetVersions, assets, desc, eq, isNull, projects, sql,
} from "@drama/database";
import type { AppContext } from "../app.js";
import { currentUser, requireUser } from "../lib/auth.js";
import { logActivity } from "../lib/activity.js";
import { HttpError, badRequest, notFound } from "../lib/errors.js";
import { ImportRejected } from "../lib/asset-import.js";

const idParam = z.object({ id: z.string().uuid() });
const versionParam = z.object({ id: z.string().uuid(), version: z.coerce.number().int().positive() });
const listQuery = z.object({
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
    if (q.q) conds.push(sql`${assets.name} ILIKE ${"%" + q.q.replace(/[%_\\]/g, "\\$&") + "%"}`);
    const items = await db.select({
      id: assets.id, name: assets.name, kind: assets.kind, projectId: assets.projectId,
      validationStatus: assets.validationStatus, isFavorite: assets.isFavorite, createdAt: assets.createdAt,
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
    return { asset: a, versions };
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
