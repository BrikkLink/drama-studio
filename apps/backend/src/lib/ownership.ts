import {
  and, assetVersions, assets, characters, desc, eq, isNull, projects, type Database,
} from "@drama/database";
import type { MediaKind } from "@drama/shared";
import { HttpError, notFound } from "./errors.js";

export async function ownedCharacter(db: Database, userId: string, id: string, opts: { allowArchived?: boolean } = {}) {
  const [c] = await db.select().from(characters).where(and(eq(characters.id, id), eq(characters.ownerId, userId))).limit(1);
  if (!c || (c.archivedAt && !opts.allowArchived)) throw notFound("Personnage introuvable");
  return c;
}

export async function ownedProject(db: Database, userId: string, id: string) {
  const [p] = await db.select().from(projects)
    .where(and(eq(projects.id, id), eq(projects.ownerId, userId), isNull(projects.archivedAt))).limit(1);
  if (!p) throw notFound("Projet introuvable");
  return p;
}

/**
 * Résout une ressource de l'Asset Vault vers une version précise de fichier.
 * Vérifie propriétaire, archivage et type (image / audio). Aucun fichier n'est copié.
 */
export async function resolveAssetVersion(
  db: Database, userId: string, assetId: string, kind: MediaKind, version?: number,
) {
  const [a] = await db.select().from(assets).where(and(eq(assets.id, assetId), eq(assets.ownerId, userId))).limit(1);
  if (!a || a.archivedAt) throw notFound("Média introuvable dans l'Asset Vault");
  if (a.kind !== kind) {
    throw new HttpError(400, "wrong_media_kind", kind === "image" ? "Ce média n'est pas une image" : "Ce média n'est pas un fichier audio");
  }
  const cond = version
    ? and(eq(assetVersions.assetId, assetId), eq(assetVersions.version, version))
    : eq(assetVersions.assetId, assetId);
  const [v] = await db.select().from(assetVersions).where(cond).orderBy(desc(assetVersions.version)).limit(1);
  if (!v) throw notFound("Version du média introuvable");
  return v;
}
