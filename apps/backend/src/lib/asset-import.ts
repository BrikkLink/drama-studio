/**
 * Circuit UNIQUE d'entrée dans l'Asset Vault.
 * Utilisé à l'identique par l'import manuel (POST /api/assets) et par le moteur de génération (simulé ou réel) :
 * détection du format réel, tailles maximales, lecture technique (ffprobe), stockage adressé par contenu,
 * détection des doublons chez le propriétaire, création asset + version 1.
 * Il n'existe aucun autre chemin d'écriture dans `assets` / `asset_versions` pour un fichier nouveau.
 */
import type { Readable } from "node:stream";
import { and, assetVersions, assets, eq, isNull, sql, type Database } from "@drama/database";
import type { MediaKind } from "@drama/shared";
import { detectMedia, probeMedia, type DetectedMedia, type ProbeResult } from "./media.js";
import type { StorageDriver } from "./storage.js";

type Tx = Parameters<Parameters<Database["transaction"]>[0]>[0];

export type ImportRejectCode = "empty_file" | "unsupported_format" | "too_large" | "wrong_kind";
export class ImportRejected extends Error {
  constructor(public code: ImportRejectCode, public statusCode: number, message: string) { super(message); }
}

export interface StagedFile {
  sha256: string; size: number; storageKey: string; media: DetectedMedia; probe: ProbeResult;
}

export interface RecordMeta {
  name: string;
  projectId: string | null;
  originalName: string;
  /** "import" pour un fichier envoyé, "<adaptateur>/<modèle>" pour une génération. */
  sourceProvider: string;
  generationParams?: Record<string, unknown>;
}

export interface RecordResult { duplicate: boolean; assetId: string; assetName: string; versionId: string; version: number }

/** Compteur d'appels (preuve dans les tests que les deux origines passent par ce module). */
export const importStats = { staged: 0, recorded: 0, byOrigin: new Map<string, number>() };

export class AssetImporter {
  constructor(private storage: StorageDriver, private maxBytes: Record<MediaKind, number>) {}

  /**
   * Étape 1, hors transaction : écrit le flux, vérifie le contenu réel et la taille, puis range le fichier
   * dans le stockage adressé par contenu (idempotent : même contenu = même clé, rien n'est réécrit).
   */
  async stage(stream: Readable, opts: { expectedKind?: MediaKind; wasTruncated?: () => boolean; origin: string }): Promise<StagedFile> {
    const temp = await this.storage.writeTemp(stream);
    try {
      if (opts.wasTruncated?.()) throw new ImportRejected("too_large", 413, "Fichier trop volumineux");
      if (temp.size === 0) throw new ImportRejected("empty_file", 400, "Fichier vide");
      const media = await detectMedia(temp.tempPath);
      if (!media) throw new ImportRejected("unsupported_format", 415, "Format non accepté (PNG, JPG, WEBP, SVG, MP4, MOV, MP3, WAV, AAC, FLAC)");
      if (temp.size > this.maxBytes[media.kind]) throw new ImportRejected("too_large", 413, `Fichier trop volumineux pour un ${media.kind}`);
      if (opts.expectedKind && media.kind !== opts.expectedKind) throw new ImportRejected("wrong_kind", 415, `Type de fichier inattendu (${media.kind} au lieu de ${opts.expectedKind})`);
      const probe = await probeMedia(temp.tempPath);
      const storageKey = await this.storage.commit(temp.tempPath, temp.sha256);
      importStats.staged++;
      importStats.byOrigin.set(opts.origin, (importStats.byOrigin.get(opts.origin) ?? 0) + 1);
      return { sha256: temp.sha256, size: temp.size, storageKey, media, probe };
    } catch (e) {
      await this.storage.discard(temp.tempPath);
      throw e;
    }
  }

  /**
   * Étape 2, DANS la transaction de l'appelant : même contenu déjà présent chez ce propriétaire → version existante
   * (aucune copie) ; sinon nouvel asset en brouillon + version 1.
   */
  async record(tx: Tx | Database, ownerId: string, f: StagedFile, meta: RecordMeta): Promise<RecordResult> {
    importStats.recorded++;
    const [dup] = await tx.select({ assetId: assets.id, name: assets.name, versionId: assetVersions.id, version: assetVersions.version })
      .from(assetVersions).innerJoin(assets, eq(assets.id, assetVersions.assetId))
      .where(and(eq(assetVersions.sha256, f.sha256), eq(assets.ownerId, ownerId), isNull(assets.archivedAt))).limit(1);
    if (dup) return { duplicate: true, assetId: dup.assetId, assetName: dup.name, versionId: dup.versionId, version: dup.version };
    const [a] = await tx.insert(assets).values({
      ownerId, projectId: meta.projectId, name: meta.name.slice(0, 200) || "Sans nom", kind: f.media.kind, sourceProvider: meta.sourceProvider,
      ...(meta.generationParams ? { generationParams: meta.generationParams } : {}), validationStatus: "draft",
    }).returning();
    const [v] = await tx.insert(assetVersions).values({
      assetId: a!.id, version: 1, sha256: f.sha256, storageKey: f.storageKey, originalName: meta.originalName.slice(0, 200),
      mimeType: f.media.mime, format: f.media.format, sizeBytes: f.size,
      width: f.probe.width, height: f.probe.height, durationMs: f.probe.durationMs,
      metadata: f.probe.raw ? { probe: f.probe.raw } : {},
    }).returning();
    return { duplicate: false, assetId: a!.id, assetName: a!.name, versionId: v!.id, version: v!.version };
  }

  /**
   * Phase 2b — NOUVELLE VERSION d'une ressource existante (même type de média). Les versions précédentes restent
   * intactes (les références, plans et productions qui les utilisent ne changent pas). Contenu identique à une
   * version existante de cette ressource → cette version, sans copie.
   */
  async recordVersion(tx: Tx, ownerId: string, assetId: string, f: StagedFile, originalName: string): Promise<RecordResult> {
    importStats.recorded++;
    const rows = await tx.execute<{ id: string; name: string; kind: MediaKind }>(sql`select id, name, kind from assets where id = ${assetId} and owner_id = ${ownerId} and archived_at is null for update`);
    const a = rows.rows[0];
    if (!a) throw new ImportRejected("wrong_kind", 404, "Ressource introuvable");
    if (a.kind !== f.media.kind) throw new ImportRejected("wrong_kind", 415, `Une nouvelle version doit être du même type (${a.kind})`);
    const [same] = await tx.select({ id: assetVersions.id, version: assetVersions.version }).from(assetVersions).where(and(eq(assetVersions.assetId, assetId), eq(assetVersions.sha256, f.sha256))).limit(1);
    if (same) return { duplicate: true, assetId, assetName: a.name, versionId: same.id, version: same.version };
    const n = (await tx.execute<{ n: number }>(sql`select coalesce(max(version), 0)::int + 1 as n from asset_versions where asset_id = ${assetId}`)).rows[0]!.n;
    const [v] = await tx.insert(assetVersions).values({
      assetId, version: n, sha256: f.sha256, storageKey: f.storageKey, originalName: originalName.slice(0, 200),
      mimeType: f.media.mime, format: f.media.format, sizeBytes: f.size, width: f.probe.width, height: f.probe.height, durationMs: f.probe.durationMs,
      metadata: f.probe.raw ? { probe: f.probe.raw } : {},
    }).returning();
    await tx.update(assets).set({ updatedAt: new Date() }).where(eq(assets.id, assetId));
    return { duplicate: false, assetId, assetName: a.name, versionId: v!.id, version: v!.version };
  }
}

