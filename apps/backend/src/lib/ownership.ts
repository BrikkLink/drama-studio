import {
  and, assetVersions, assets, characters, desc, environments, episodes, eq, isNull, projects, scenes, seasons, sequences, shots,
  type Database,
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

export async function ownedEnvironment(db: Database, userId: string, id: string, opts: { allowArchived?: boolean } = {}) {
  const [e] = await db.select().from(environments).where(and(eq(environments.id, id), eq(environments.ownerId, userId))).limit(1);
  if (!e || (e.archivedAt && !opts.allowArchived)) throw notFound("Décor introuvable");
  return e;
}

/** Épisode actif d'un projet actif appartenant au compte. */
export async function ownedEpisode(db: Database, userId: string, episodeId: string) {
  const [row] = await db.select({ episode: episodes, projectId: seasons.projectId, seasonNumber: seasons.number, projectName: projects.name })
    .from(episodes).innerJoin(seasons, eq(seasons.id, episodes.seasonId)).innerJoin(projects, eq(projects.id, seasons.projectId))
    .where(and(eq(episodes.id, episodeId), eq(projects.ownerId, userId), isNull(episodes.archivedAt), isNull(projects.archivedAt)))
    .limit(1);
  if (!row) throw notFound("Épisode introuvable");
  return row;
}

export async function ownedSequence(db: Database, userId: string, sequenceId: string) {
  const [row] = await db.select({ sequence: sequences, projectId: seasons.projectId })
    .from(sequences).innerJoin(episodes, eq(episodes.id, sequences.episodeId))
    .innerJoin(seasons, eq(seasons.id, episodes.seasonId)).innerJoin(projects, eq(projects.id, seasons.projectId))
    .where(and(eq(sequences.id, sequenceId), eq(projects.ownerId, userId), isNull(sequences.archivedAt), isNull(episodes.archivedAt), isNull(projects.archivedAt)))
    .limit(1);
  if (!row) throw notFound("Séquence introuvable");
  return row;
}

export async function ownedScene(db: Database, userId: string, sceneId: string) {
  const [row] = await db.select({ scene: scenes, projectId: seasons.projectId })
    .from(scenes).innerJoin(sequences, eq(sequences.id, scenes.sequenceId)).innerJoin(episodes, eq(episodes.id, scenes.episodeId))
    .innerJoin(seasons, eq(seasons.id, episodes.seasonId)).innerJoin(projects, eq(projects.id, seasons.projectId))
    .where(and(eq(scenes.id, sceneId), eq(projects.ownerId, userId), isNull(scenes.archivedAt), isNull(sequences.archivedAt), isNull(episodes.archivedAt), isNull(projects.archivedAt)))
    .limit(1);
  if (!row) throw notFound("Scène introuvable");
  return row;
}

/** Plan actif d'une scène active du compte. */
export async function ownedShot(db: Database, userId: string, shotId: string, opts: { allowArchived?: boolean } = {}) {
  const [row] = await db.select({ shot: shots, scene: scenes, projectId: seasons.projectId })
    .from(shots).innerJoin(scenes, eq(scenes.id, shots.sceneId)).innerJoin(sequences, eq(sequences.id, scenes.sequenceId))
    .innerJoin(episodes, eq(episodes.id, scenes.episodeId)).innerJoin(seasons, eq(seasons.id, episodes.seasonId)).innerJoin(projects, eq(projects.id, seasons.projectId))
    .where(and(eq(shots.id, shotId), eq(projects.ownerId, userId), isNull(scenes.archivedAt), isNull(sequences.archivedAt), isNull(episodes.archivedAt), isNull(projects.archivedAt)))
    .limit(1);
  if (!row || (row.shot.archivedAt && !opts.allowArchived)) throw notFound("Plan introuvable");
  return row;
}
