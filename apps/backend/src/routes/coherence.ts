/**
 * Phase 4.11 — contrôle de cohérence : profil par série (jeu de référence + seuils), contrôle d'un fichier,
 * historique des contrôles. Les mesures tournent dans le worker média (opération fermée « analyze »).
 */
import { randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import {
  and, artDirectionReferences, artDirections, assetVersions, assets, characterProjects, characterReferenceVersions, characterReferences, characters,
  coherenceProfiles, desc, eq, inArray, isNull, mediaJobs, sql, type Database,
} from "@drama/database";
import { DEFAULT_COHERENCE_THRESHOLDS, assetRefSchema, coherenceThresholdsSchema, type CoherenceThresholds } from "@drama/shared";
import type { AppContext } from "../app.js";
import { currentUser, requireUser } from "../lib/auth.js";
import { logActivity } from "../lib/activity.js";
import { HttpError, notFound } from "../lib/errors.js";
import { ownedProject } from "../lib/ownership.js";
import { createMediaJob, mediaJobInfo } from "./media.js";

const uuid = z.string().uuid();
const idParam = z.object({ id: uuid });
const profileSchema = z.object({
  references: z.array(assetRefSchema).min(1).max(12),
  thresholds: coherenceThresholdsSchema.default(DEFAULT_COHERENCE_THRESHOLDS),
  autoCheck: z.boolean().default(true),
}).strict();

/** Versions → références « assetId + version » (pour l'opération du worker média). */
async function refsOf(db: Database, versionIds: string[]) {
  if (!versionIds.length) return [];
  const rows = await db.select({ id: assetVersions.id, assetId: assetVersions.assetId, version: assetVersions.version, name: assets.name, kind: assets.kind, archivedAt: assets.archivedAt })
    .from(assetVersions).innerJoin(assets, eq(assets.id, assetVersions.assetId)).where(inArray(assetVersions.id, versionIds));
  return versionIds.map((v) => rows.find((r) => r.id === v)).filter((r): r is NonNullable<typeof r> => !!r);
}

export async function projectProfile(db: Database, projectId: string) {
  return (await db.select().from(coherenceProfiles).where(eq(coherenceProfiles.projectId, projectId)).limit(1))[0] ?? null;
}

/** Lance un contrôle de cohérence d'un fichier face au profil du projet (utilisé aussi par le graphe de production). */
export async function startCoherenceCheck(db: Database, userId: string, projectId: string, asset: { assetId: string; version: number }, extra: { sceneId?: string; shotId?: string } = {}) {
  const profile = await projectProfile(db, projectId);
  if (!profile) throw new HttpError(409, "no_coherence_profile", "Définis d'abord le jeu de référence de la série");
  const refs = (await refsOf(db, profile.referenceVersionIds as string[])).filter((r) => !r.archivedAt);
  if (!refs.length) throw new HttpError(409, "no_references", "Le jeu de référence ne contient plus aucun fichier disponible");
  return createMediaJob(db, userId, {
    idempotencyKey: `coh-${randomUUID()}`, projectId, ...extra,
    spec: { op: "analyze", source: asset, references: refs.map((r) => ({ assetId: r.assetId, version: r.version })), samples: 5, thresholds: profile.thresholds as CoherenceThresholds },
  });
}

export async function coherenceRoutes(app: FastifyInstance, { db }: AppContext) {
  app.addHook("preHandler", requireUser);

  /** Profil actuel + suggestions (références validées des personnages du projet et de la bible en service). */
  app.get("/api/projects/:id/coherence-profile", async (req) => {
    const user = currentUser(req);
    const { id } = idParam.parse(req.params);
    await ownedProject(db, user.id, id);
    const p = await projectProfile(db, id);
    const charRefs = await db.select({ versionId: characterReferenceVersions.assetVersionId, character: characters.name, priority: characterReferences.isPriority })
      .from(characterProjects).innerJoin(characters, eq(characters.id, characterProjects.characterId))
      .innerJoin(characterReferences, and(eq(characterReferences.characterId, characters.id), isNull(characterReferences.archivedAt)))
      .innerJoin(characterReferenceVersions, eq(characterReferenceVersions.id, characterReferences.currentVersionId))
      .where(and(eq(characterProjects.projectId, id), eq(characterReferenceVersions.status, "validated"), isNull(characters.archivedAt)));
    const styleRefs = await db.select({ versionId: artDirectionReferences.assetVersionId, bible: artDirections.name }).from(artDirections)
      .innerJoin(artDirectionReferences, eq(artDirectionReferences.versionId, artDirections.currentVersionId))
      .where(and(eq(artDirections.projectId, id), isNull(artDirections.archivedAt)));
    const suggest = await refsOf(db, [...new Set([...charRefs.map((r) => r.versionId), ...styleRefs.map((r) => r.versionId)])]);
    const label = (v: string) => { const c = charRefs.find((r) => r.versionId === v); if (c) return `${c.character}${c.priority ? " (prioritaire)" : ""}`; const s = styleRefs.find((r) => r.versionId === v); return s ? `Style — ${s.bible}` : ""; };
    return {
      profile: p ? { version: p.version, thresholds: p.thresholds, autoCheck: p.autoCheck, references: (await refsOf(db, p.referenceVersionIds as string[])).map((r) => ({ assetId: r.assetId, version: r.version, name: r.name, kind: r.kind, archived: Boolean(r.archivedAt) })), updatedAt: p.updatedAt.toISOString() } : null,
      suggestions: suggest.filter((r) => !r.archivedAt).map((r) => ({ assetId: r.assetId, version: r.version, name: r.name, kind: r.kind, from: label(r.id) })),
      defaults: DEFAULT_COHERENCE_THRESHOLDS,
    };
  });

  app.put("/api/projects/:id/coherence-profile", async (req) => {
    const user = currentUser(req);
    const { id } = idParam.parse(req.params);
    const input = profileSchema.parse(req.body);
    await ownedProject(db, user.id, id);
    const versionIds: string[] = [];
    for (const r of input.references) {
      const [a] = await db.select().from(assets).where(and(eq(assets.id, r.assetId), eq(assets.ownerId, user.id), isNull(assets.archivedAt))).limit(1);
      if (!a) throw notFound("Média introuvable dans l'Asset Vault");
      if (a.kind !== "image" && a.kind !== "video") throw new HttpError(400, "wrong_media_kind", "Une référence est une image ou une vidéo");
      const cond = r.version ? and(eq(assetVersions.assetId, a.id), eq(assetVersions.version, r.version)) : eq(assetVersions.assetId, a.id);
      const [v] = await db.select().from(assetVersions).where(cond).orderBy(desc(assetVersions.version)).limit(1);
      if (!v) throw notFound("Version du média introuvable");
      if (!versionIds.includes(v.id)) versionIds.push(v.id);
    }
    const prev = await projectProfile(db, id);
    if (prev) {
      await db.update(coherenceProfiles).set({ thresholds: input.thresholds, referenceVersionIds: versionIds, autoCheck: input.autoCheck, version: prev.version + 1, updatedAt: new Date() }).where(eq(coherenceProfiles.id, prev.id));
    } else await db.insert(coherenceProfiles).values({ projectId: id, ownerId: user.id, thresholds: input.thresholds, referenceVersionIds: versionIds, autoCheck: input.autoCheck });
    // L'ancien profil reste lisible dans le journal (rien n'est écrasé silencieusement).
    await logActivity(db, req, "coherence.profile_save", { entityType: "project", entityId: id, meta: { previous: prev ? { version: prev.version, thresholds: prev.thresholds, references: prev.referenceVersionIds } : null, references: versionIds.length } });
    return { ok: true, version: (prev?.version ?? 0) + 1 };
  });

  app.post("/api/assets/:id/coherence-check", async (req, reply) => {
    const user = currentUser(req);
    const { id } = idParam.parse(req.params);
    const { projectId, version } = z.object({ projectId: uuid, version: z.number().int().positive().optional() }).strict().parse(req.body);
    await ownedProject(db, user.id, projectId);
    const [a] = await db.select().from(assets).where(and(eq(assets.id, id), eq(assets.ownerId, user.id), isNull(assets.archivedAt))).limit(1);
    if (!a) throw notFound("Média introuvable dans l'Asset Vault");
    const cond = version ? and(eq(assetVersions.assetId, id), eq(assetVersions.version, version)) : eq(assetVersions.assetId, id);
    const [v] = await db.select().from(assetVersions).where(cond).orderBy(desc(assetVersions.version)).limit(1);
    if (!v) throw notFound("Version du média introuvable");
    const { job } = await startCoherenceCheck(db, user.id, projectId, { assetId: id, version: v.version });
    return reply.code(201).send({ job: mediaJobInfo(job) });
  });

  app.get("/api/assets/:id/coherence-checks", async (req) => {
    const user = currentUser(req);
    const { id } = idParam.parse(req.params);
    const [a] = await db.select({ id: assets.id }).from(assets).where(and(eq(assets.id, id), eq(assets.ownerId, user.id))).limit(1);
    if (!a) throw notFound("Média introuvable dans l'Asset Vault");
    const rows = await db.select().from(mediaJobs)
      .where(and(eq(mediaJobs.ownerId, user.id), eq(mediaJobs.op, "analyze"), sql`${mediaJobs.spec}->'source'->>'assetId' = ${id}`)).orderBy(desc(mediaJobs.createdAt)).limit(20);
    return { items: rows.map(mediaJobInfo) };
  });
}
