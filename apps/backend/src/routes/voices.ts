/**
 * Phase 4.6 — fiche vocale VERSIONNÉE d'un personnage (Character Vault).
 *
 *  - Une version fige : moteur, modèle, voix, langue et accent DÉCLARÉS par le moteur, réglages (seulement ceux que le
 *    moteur prend en charge), licence de la voix (copie de sa fiche, jamais déduite du moteur), échantillon.
 *  - Validée ou rejetée, une version ne change plus (garde-fou dans la base) ; on en crée une nouvelle.
 *  - La voix « en service » (version courante) ne change que sur demande EXPLICITE (`makeCurrent` ou /current),
 *    et c'est elle qu'utilisent toutes les générations, sur tous les épisodes, tant qu'on ne la change pas.
 *  - Aucun clonage : une voix marquée « clonée » ne reçoit pas de version.
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { and, asc, assetVersions, characterVoiceVersions, characterVoices, eq, isNull, sql, type Database } from "@drama/database";
import { checkVoiceParams } from "@drama/providers";
import {
  voiceCurrentSchema, voiceSampleSchema, voiceVersionCreateSchema, voiceVersionValidateSchema, type VoiceVersionInfo,
} from "@drama/shared";
import type { AppContext } from "../app.js";
import { currentUser, requireUser } from "../lib/auth.js";
import { logActivity } from "../lib/activity.js";
import { HttpError, badRequest, notFound } from "../lib/errors.js";
import { ownedCharacter, resolveAssetVersion } from "../lib/ownership.js";

const uuid = z.string().uuid();
const voiceParams = z.object({ id: uuid, voiceId: uuid });
const versionParams = voiceParams.extend({ versionId: uuid });
type VersionRow = typeof characterVoiceVersions.$inferSelect;

/** Versions d'une voix, prêtes pour l'affichage. */
export async function voiceVersions(db: Database, voiceIds: string[], currentByVoice: Map<string, string | null>): Promise<Map<string, VoiceVersionInfo[]>> {
  const out = new Map<string, VoiceVersionInfo[]>();
  if (!voiceIds.length) return out;
  const rows = await db.select({ v: characterVoiceVersions, sampleAssetId: assetVersions.assetId, sampleVersion: assetVersions.version })
    .from(characterVoiceVersions).leftJoin(assetVersions, eq(assetVersions.id, characterVoiceVersions.sampleAssetVersionId))
    .where(sql`${characterVoiceVersions.voiceId} in ${voiceIds}`).orderBy(asc(characterVoiceVersions.version));
  for (const r of rows) {
    const list = out.get(r.v.voiceId) ?? [];
    list.push(versionInfo(r.v, r.sampleAssetId ? { assetId: r.sampleAssetId, version: r.sampleVersion! } : null, currentByVoice.get(r.v.voiceId) === r.v.id));
    out.set(r.v.voiceId, list);
  }
  return out;
}
function versionInfo(v: VersionRow, sample: VoiceVersionInfo["sample"], isCurrent: boolean): VoiceVersionInfo {
  return {
    id: v.id, version: v.version, status: v.status, adapterId: v.adapterId, modelId: v.modelId, voiceKey: v.voiceKey,
    language: v.language, accent: v.accent, params: v.params as VoiceVersionInfo["params"], license: v.license as VoiceVersionInfo["license"],
    sample, basedOnVersionId: v.basedOnVersionId, note: v.note, validatedAt: v.validatedAt?.toISOString() ?? null,
    createdAt: v.createdAt.toISOString(), isCurrent,
  };
}

export async function voiceRoutes(app: FastifyInstance, { db, providers }: AppContext) {
  app.addHook("preHandler", requireUser);

  async function ownedVoice(userId: string, characterId: string, voiceId: string) {
    await ownedCharacter(db, userId, characterId);
    const [v] = await db.select().from(characterVoices)
      .where(and(eq(characterVoices.id, voiceId), eq(characterVoices.characterId, characterId), isNull(characterVoices.archivedAt))).limit(1);
    if (!v) throw notFound("Voix introuvable");
    return v;
  }
  async function ownedVersion(userId: string, p: z.infer<typeof versionParams>) {
    const voice = await ownedVoice(userId, p.id, p.voiceId);
    const [v] = await db.select().from(characterVoiceVersions)
      .where(and(eq(characterVoiceVersions.id, p.versionId), eq(characterVoiceVersions.voiceId, voice.id))).limit(1);
    if (!v) throw notFound("Version de voix introuvable");
    return { voice, version: v };
  }
  const respond = async (voiceId: string) => {
    const [voice] = await db.select().from(characterVoices).where(eq(characterVoices.id, voiceId)).limit(1);
    const map = await voiceVersions(db, [voiceId], new Map([[voiceId, voice!.currentVersionId]]));
    return { voiceId, currentVersionId: voice!.currentVersionId, versions: map.get(voiceId) ?? [] };
  };

  /** Nouvelle version (brouillon). Tout est vérifié contre la DÉCLARATION du moteur, rien n'est supposé. */
  app.post("/api/characters/:id/voices/:voiceId/versions", async (req, reply) => {
    const user = currentUser(req);
    const p = voiceParams.parse(req.params);
    const input = voiceVersionCreateSchema.parse(req.body);
    const voice = await ownedVoice(user.id, p.id, p.voiceId);
    if (voice.isCloned) throw new HttpError(409, "voice_clone_not_supported", "Voix clonée : aucun clonage n'est pris en charge, aucune version possible");
    const [adapterId, modelId] = input.model.split("/") as [string, string];
    const adapter = providers.registry.get(adapterId);
    if (!adapter) throw new HttpError(409, "adapter_unavailable", "Ce moteur vocal n'est pas disponible sur ce serveur");
    const spec = adapter.manifest.models.find((m) => m.id === modelId);
    if (!spec || spec.kind !== "voice" || !spec.voice) throw badRequest("not_a_voice_model", "Ce modèle ne produit pas de voix");
    const checked = checkVoiceParams(spec.voice, { voice_id: input.voiceKey, ...input.params });
    if (!checked.ok) throw badRequest(checked.code, checked.message);
    const row = await db.transaction(async (tx) => {
      await tx.execute(sql`select 1 from character_voices where id = ${voice.id} for update`);
      if (input.basedOnVersionId) {
        const [b] = await tx.select({ id: characterVoiceVersions.id }).from(characterVoiceVersions)
          .where(and(eq(characterVoiceVersions.id, input.basedOnVersionId), eq(characterVoiceVersions.voiceId, voice.id))).limit(1);
        if (!b) throw badRequest("based_on_other_voice", "La version d'origine n'appartient pas à cette voix");
      }
      const [{ next }] = (await tx.execute<{ next: number }>(sql`select coalesce(max(version), 0)::int + 1 as next from character_voice_versions where voice_id = ${voice.id}`)).rows as [{ next: number }];
      const { voice_id: _v, language: _l, ...params } = checked.params;
      const [v] = await tx.insert(characterVoiceVersions).values({
        voiceId: voice.id, characterId: voice.characterId, version: next, adapterId, modelId, voiceKey: checked.voice.id,
        language: checked.voice.language, accent: checked.voice.accent, params, license: checked.voice.license!,
        basedOnVersionId: input.basedOnVersionId ?? null, note: input.note ?? null,
      }).returning();
      return v!;
    });
    await logActivity(db, req, "character.voice_version_create", { entityType: "character", entityId: p.id, meta: { voiceId: voice.id, version: row.version, model: input.model } });
    return reply.code(201).send({ voice: await respond(voice.id) });
  });

  /** Valider : la version est FIGÉE. Elle ne devient la voix en service que si `makeCurrent` est vrai (ou s'il n'y en a pas). */
  app.post("/api/characters/:id/voices/:voiceId/versions/:versionId/validate", async (req) => {
    const user = currentUser(req);
    const p = versionParams.parse(req.params);
    const input = voiceVersionValidateSchema.parse(req.body);
    const { voice, version } = await ownedVersion(user.id, p);
    if (version.status !== "draft") throw new HttpError(409, "voice_version_frozen", "Cette version est déjà validée ou rejetée");
    const becameCurrent = await db.transaction(async (tx) => {
      await tx.update(characterVoiceVersions).set({ status: "validated", validatedAt: new Date() }).where(eq(characterVoiceVersions.id, version.id));
      const makeCurrent = input.makeCurrent || voice.currentVersionId === null;
      if (makeCurrent) await tx.update(characterVoices).set({ currentVersionId: version.id, updatedAt: new Date() }).where(eq(characterVoices.id, voice.id));
      return makeCurrent;
    });
    await logActivity(db, req, "character.voice_version_validate", { entityType: "character", entityId: p.id,
      meta: { voiceId: voice.id, version: version.version, becameCurrent, previousCurrent: voice.currentVersionId } });
    return { voice: await respond(voice.id) };
  });

  app.post("/api/characters/:id/voices/:voiceId/versions/:versionId/reject", async (req) => {
    const user = currentUser(req);
    const p = versionParams.parse(req.params);
    const { voice, version } = await ownedVersion(user.id, p);
    if (version.status !== "draft") throw new HttpError(409, "voice_version_frozen", "Cette version est déjà validée ou rejetée");
    await db.update(characterVoiceVersions).set({ status: "rejected" }).where(eq(characterVoiceVersions.id, version.id));
    await logActivity(db, req, "character.voice_version_reject", { entityType: "character", entityId: p.id, meta: { voiceId: voice.id, version: version.version } });
    return { voice: await respond(voice.id) };
  });

  /** Changer EXPLICITEMENT la voix en service (vers une autre version validée). */
  app.post("/api/characters/:id/voices/:voiceId/current", async (req) => {
    const user = currentUser(req);
    const p = voiceParams.parse(req.params);
    const input = voiceCurrentSchema.parse(req.body);
    const voice = await ownedVoice(user.id, p.id, p.voiceId);
    const [v] = await db.select().from(characterVoiceVersions)
      .where(and(eq(characterVoiceVersions.id, input.versionId), eq(characterVoiceVersions.voiceId, voice.id))).limit(1);
    if (!v) throw notFound("Version de voix introuvable");
    if (v.status !== "validated") throw new HttpError(409, "voice_version_not_validated", "Seule une version validée peut être mise en service");
    await db.update(characterVoices).set({ currentVersionId: v.id, updatedAt: new Date() }).where(eq(characterVoices.id, voice.id));
    await logActivity(db, req, "character.voice_current", { entityType: "character", entityId: p.id, meta: { voiceId: voice.id, from: voice.currentVersionId, to: v.id, version: v.version } });
    return { voice: await respond(voice.id) };
  });

  /** Échantillon d'écoute d'une version en BROUILLON (un fichier audio de l'Asset Vault du même compte). */
  app.post("/api/characters/:id/voices/:voiceId/versions/:versionId/sample", async (req) => {
    const user = currentUser(req);
    const p = versionParams.parse(req.params);
    const input = voiceSampleSchema.parse(req.body);
    const { voice, version } = await ownedVersion(user.id, p);
    if (version.status !== "draft") throw new HttpError(409, "voice_version_frozen", "Version figée : l'échantillon ne change plus");
    const av = await resolveAssetVersion(db, user.id, input.assetId, "audio", input.version);
    await db.update(characterVoiceVersions).set({ sampleAssetVersionId: av.id }).where(eq(characterVoiceVersions.id, version.id));
    await logActivity(db, req, "character.voice_version_sample", { entityType: "character", entityId: p.id, meta: { voiceId: voice.id, version: version.version } });
    return { voice: await respond(voice.id) };
  });
}
