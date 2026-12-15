/**
 * Phase 4.7 — plans et mise en scène.
 *  - Un plan appartient à une scène ; ses personnages sont un sous-ensemble de la scène (garanti par la base).
 *  - La mise en scène est une suite ORDONNÉE de temps de jeu (action, réaction, regard, geste, expression,
 *    déplacement, réplique, pause, caméra) avec enchaînement (après / en même temps) et minutage calculé.
 *  - Une réplique fige la version de voix EN SERVICE du personnage au moment où elle est écrite.
 *  - Chaque modification écrit un instantané complet du plan (historique en ajout seul).
 *  - Un plan verrouillé fige sa mise en scène et la version de bible appliquée (garde-fous dans la base).
 *  - Aucune génération réelle ici : la recette est une intention neutre, calculée à blanc.
 */
import type { FastifyInstance } from "fastify";
import { storyboardPdf } from "../lib/storyboard-pdf.js";
import { z } from "zod";
import {
  and, artDirections, asc, characterExpressions, characterOutfits, characterVoices, dialogueLines,
  environmentCameraAngles, environments, eq, inArray, isNull, max, projects, sceneCharacters, scenes, sequences,
  shotBeats, shotCharacters, shotRevisions, shots, sql, desc,
} from "@drama/database";
import {
  BEAT_KINDS_WITHOUT_CHARACTER, beatCreateSchema, beatUpdateSchema, orderSchema, shotCharacterSchema, shotCreateSchema,
  shotUnlockSchema, shotUpdateSchema, type BeatKind, type ShotInfo,
} from "@drama/shared";
import type { AppContext } from "../app.js";
import { currentUser, requireUser } from "../lib/auth.js";
import { logActivity } from "../lib/activity.js";
import { HttpError, badRequest, notFound } from "../lib/errors.js";
import { ownedCharacter, ownedEpisode, ownedScene, ownedShot, resolveAssetVersion } from "../lib/ownership.js";
import {
  artDirectionInfos, beatText, canonical, continuityWarnings, loadShots, recipeStages, recordRevision, resolveBible, sha256,
  shotValues, stageModels, type Tx,
} from "../lib/staging.js";

const uuid = z.string().uuid();
const idParam = z.object({ id: uuid });
const locked = () => new HttpError(409, "shots_locked_frozen", "Plan verrouillé : déverrouille-le d'abord");

export async function shotRoutes(app: FastifyInstance, { db }: AppContext) {
  app.addHook("preHandler", requireUser);
  const log = (req: Parameters<typeof logActivity>[1], action: string, episodeId: string, meta: Record<string, unknown>) =>
    logActivity(db, req, action, { entityType: "episode", entityId: episodeId, meta });
  const full = async (id: string) => (await loadShots(db, [id]))[0]!;

  /** Plan modifiable du compte (refus clair s'il est verrouillé). */
  async function editable(userId: string, id: string) {
    const row = await ownedShot(db, userId, id);
    if (row.shot.status === "locked") throw locked();
    return row;
  }

  /** Angle : doit appartenir au décor DE LA SCÈNE et ne pas être archivé. */
  async function checkAngle(scene: typeof scenes.$inferSelect, angleId: string | null | undefined) {
    if (!angleId) return;
    if (!scene.environmentId) throw badRequest("needs_environment", "La scène n'a pas de décor : aucun angle possible");
    const [a] = await db.select({ id: environmentCameraAngles.id }).from(environmentCameraAngles)
      .where(and(eq(environmentCameraAngles.id, angleId), eq(environmentCameraAngles.environmentId, scene.environmentId), isNull(environmentCameraAngles.archivedAt))).limit(1);
    if (!a) throw badRequest("not_in_environment", "Cet angle n'appartient pas au décor de la scène");
  }

  /** Tenue / expression : du personnage, non archivées. */
  async function checkWardrobe(characterId: string, outfitId: string | null | undefined, expressionId: string | null | undefined) {
    if (outfitId) {
      const [o] = await db.select({ id: characterOutfits.id }).from(characterOutfits)
        .where(and(eq(characterOutfits.id, outfitId), eq(characterOutfits.characterId, characterId), isNull(characterOutfits.archivedAt))).limit(1);
      if (!o) throw badRequest("outfit_not_of_character", "Cette tenue n'appartient pas à ce personnage");
    }
    if (expressionId) {
      const [e] = await db.select({ id: characterExpressions.id }).from(characterExpressions)
        .where(and(eq(characterExpressions.id, expressionId), eq(characterExpressions.characterId, characterId), isNull(characterExpressions.archivedAt))).limit(1);
      if (!e) throw badRequest("expression_not_of_character", "Cette expression n'appartient pas à ce personnage");
    }
  }

  /** Voix EN SERVICE du personnage (voix principale d'abord), ou null s'il n'en a aucune de validée. */
  async function currentVoiceVersion(characterId: string): Promise<string | null> {
    const [v] = await db.select({ id: characterVoices.currentVersionId }).from(characterVoices)
      .where(and(eq(characterVoices.characterId, characterId), isNull(characterVoices.archivedAt), sql`${characterVoices.currentVersionId} is not null`))
      .orderBy(desc(characterVoices.isPrimary), asc(characterVoices.createdAt)).limit(1);
    return v?.id ?? null;
  }

  // ---------------------------------------------------------------- plans d'une scène

  app.get("/api/scenes/:id/shots", async (req) => {
    const user = currentUser(req);
    const { id } = idParam.parse(req.params);
    await ownedScene(db, user.id, id);
    const ids = (await db.select({ id: shots.id }).from(shots).where(and(eq(shots.sceneId, id), isNull(shots.archivedAt)))
      .orderBy(asc(shots.position), asc(shots.createdAt))).map((r) => r.id);
    return { shots: await loadShots(db, ids) };
  });

  /** Nouveau plan, en fin de scène. Par défaut il HÉRITE de la continuité du plan précédent (personnages, tenues…). */
  app.post("/api/scenes/:id/shots", async (req, reply) => {
    const user = currentUser(req);
    const { id } = idParam.parse(req.params);
    const { inherit, ...input } = shotCreateSchema.parse(req.body);
    const { scene } = await ownedScene(db, user.id, id);
    await checkAngle(scene, input.cameraAngleId);
    const shotId = await db.transaction(async (tx) => {
      await tx.execute(sql`select 1 from scenes where id = ${id} for update`);
      const [m] = await tx.select({ n: max(shots.position) }).from(shots).where(eq(shots.sceneId, id));
      const [prev] = inherit ? await tx.select().from(shots).where(and(eq(shots.sceneId, id), isNull(shots.archivedAt)))
        .orderBy(desc(shots.position), desc(shots.createdAt)).limit(1) : [];
      const [s] = await tx.insert(shots).values({
        sceneId: id, episodeId: scene.episodeId, position: (m?.n ?? 0) + 1, title: input.title, description: input.description ?? null,
        shotSize: input.shotSize, cameraMovement: input.cameraMovement, cameraHeight: input.cameraHeight,
        cameraAngleId: input.cameraAngleId ?? prev?.cameraAngleId ?? null, lens: input.lens ?? null, durationMs: input.durationMs,
        transitionIn: input.transitionIn,
        timeOfDay: input.timeOfDay !== undefined ? input.timeOfDay : prev?.timeOfDay ?? null,
        weather: input.weather !== undefined ? input.weather : prev?.weather ?? null,
        continuityNote: input.continuityNote ?? null,
      }).returning();
      if (prev) {
        await tx.execute(sql`insert into shot_characters (shot_id, scene_id, character_id, outfit_id, expression_id, screen_position, props, marks)
          select ${s!.id}, scene_id, character_id, outfit_id, expression_id, screen_position, props, marks from shot_characters where shot_id = ${prev.id}`);
      }
      await tx.insert(shotRevisions).values({ shotId: s!.id, revision: 1, reason: prev ? "création (continuité héritée)" : "création", snapshot: (await loadShots(tx, [s!.id]))[0] as unknown as Record<string, unknown> });
      return s!.id;
    });
    await log(req, "shot.create", scene.episodeId, { sceneId: id, shotId, inherited: inherit });
    return reply.code(201).send({ shot: await full(shotId) });
  });

  app.post("/api/scenes/:id/shots/order", async (req) => {
    const user = currentUser(req);
    const { id } = idParam.parse(req.params);
    const { ids } = orderSchema.parse(req.body);
    const { scene } = await ownedScene(db, user.id, id);
    await db.transaction(async (tx) => {
      const rows = await tx.select({ id: shots.id }).from(shots).where(and(eq(shots.sceneId, id), isNull(shots.archivedAt)));
      assertSameSet(rows.map((r) => r.id), ids);
      for (const [i, sid] of ids.entries()) await tx.update(shots).set({ position: i + 1 }).where(eq(shots.id, sid));
    });
    await log(req, "shot.reorder", scene.episodeId, { sceneId: id });
    return { ok: true };
  });

  // ---------------------------------------------------------------- un plan

  app.get("/api/shots/:id", async (req) => {
    const user = currentUser(req);
    const { id } = idParam.parse(req.params);
    const { scene, projectId } = await ownedShot(db, user.id, id);
    const [sceneCast, env] = await Promise.all([
      db.execute<{ id: string; name: string }>(sql`select c.id, c.name from scene_characters sc join characters c on c.id = sc.character_id where sc.scene_id = ${scene.id} order by c.name`),
      scene.environmentId ? db.select({ id: environments.id, name: environments.name }).from(environments).where(eq(environments.id, scene.environmentId)).limit(1) : Promise.resolve([]),
    ]);
    const angles = scene.environmentId ? await db.select({ id: environmentCameraAngles.id, name: environmentCameraAngles.name }).from(environmentCameraAngles)
      .where(and(eq(environmentCameraAngles.environmentId, scene.environmentId), isNull(environmentCameraAngles.archivedAt))) : [];
    return {
      shot: await full(id), projectId,
      scene: { id: scene.id, title: scene.title, episodeId: scene.episodeId, environment: env[0] ?? null, characters: sceneCast.rows, angles },
    };
  });

  app.patch("/api/shots/:id", async (req) => {
    const user = currentUser(req);
    const { id } = idParam.parse(req.params);
    const input = shotUpdateSchema.parse(req.body);
    const { scene } = await editable(user.id, id);
    if (input.cameraAngleId !== undefined) await checkAngle(scene, input.cameraAngleId);
    await db.transaction(async (tx) => {
      const set = Object.fromEntries(Object.entries(input).filter(([, v]) => v !== undefined));
      await tx.update(shots).set(set).where(eq(shots.id, id));
      await recordRevision(tx, id, `modification : ${Object.keys(input).join(", ")}`);
    });
    await log(req, "shot.update", scene.episodeId, { shotId: id, fields: Object.keys(input) });
    return { shot: await full(id) };
  });

  /** Archiver un plan (même verrouillé) : il disparaît du storyboard mais garde son historique. */
  app.post("/api/shots/:id/archive", async (req) => {
    const user = currentUser(req);
    const { id } = idParam.parse(req.params);
    const { scene } = await ownedShot(db, user.id, id);
    await db.update(shots).set({ archivedAt: new Date() }).where(eq(shots.id, id));
    await log(req, "shot.archive", scene.episodeId, { shotId: id });
    return { ok: true };
  });

  /** Copie modifiable d'un plan (personnages, jeu, répliques et leurs voix figées), placée juste après. */
  app.post("/api/shots/:id/duplicate", async (req, reply) => {
    const user = currentUser(req);
    const { id } = idParam.parse(req.params);
    const { shot, scene } = await ownedShot(db, user.id, id);
    const newId = await db.transaction(async (tx) => {
      await tx.execute(sql`select 1 from scenes where id = ${scene.id} for update`);
      await tx.update(shots).set({ position: sql`${shots.position} + 1` }).where(and(eq(shots.sceneId, scene.id), sql`${shots.position} > ${shot.position}`));
      const [s] = await tx.insert(shots).values({
        sceneId: shot.sceneId, episodeId: shot.episodeId, position: shot.position + 1, title: `${shot.title} (copie)`.slice(0, 200),
        description: shot.description, shotSize: shot.shotSize, cameraMovement: shot.cameraMovement, cameraHeight: shot.cameraHeight,
        cameraAngleId: shot.cameraAngleId, lens: shot.lens, durationMs: shot.durationMs, transitionIn: shot.transitionIn,
        timeOfDay: shot.timeOfDay, weather: shot.weather, continuityNote: shot.continuityNote,
      }).returning();
      await tx.execute(sql`insert into shot_characters (shot_id, scene_id, character_id, outfit_id, expression_id, screen_position, props, marks, continuity_note)
        select ${s!.id}, scene_id, character_id, outfit_id, expression_id, screen_position, props, marks, continuity_note from shot_characters where shot_id = ${id}`);
      const beats = await tx.select().from(shotBeats).where(eq(shotBeats.shotId, id)).orderBy(asc(shotBeats.position), asc(shotBeats.createdAt));
      const lines = beats.length ? await tx.select().from(dialogueLines).where(inArray(dialogueLines.beatId, beats.map((b) => b.id))) : [];
      for (const b of beats) {
        const { id: oldId, createdAt: _c, updatedAt: _u, shotId: _s, ...rest } = b;
        const [nb] = await tx.insert(shotBeats).values({ ...rest, shotId: s!.id }).returning();
        const l = lines.find((x) => x.beatId === oldId);
        if (l) {
          const { createdAt: _lc, updatedAt: _lu, beatId: _b, shotId: _ls, ...lrest } = l;
          await tx.insert(dialogueLines).values({ ...lrest, beatId: nb!.id, shotId: s!.id });
        }
      }
      await tx.insert(shotRevisions).values({ shotId: s!.id, revision: 1, reason: `copie du plan « ${shot.title} »`, snapshot: (await loadShots(tx, [s!.id]))[0] as unknown as Record<string, unknown> });
      return s!.id;
    });
    await log(req, "shot.duplicate", scene.episodeId, { from: id, shotId: newId });
    return reply.code(201).send({ shot: await full(newId) });
  });

  /**
   * Verrouiller : fige la mise en scène et la version de bible EN SERVICE (validée obligatoire).
   * Les générations futures de ce plan utiliseront cette version, même si la bible change ensuite.
   */
  app.post("/api/shots/:id/lock", async (req) => {
    const user = currentUser(req);
    const { id } = idParam.parse(req.params);
    const { shot, scene, projectId } = await ownedShot(db, user.id, id);
    if (shot.status === "locked") throw locked();
    const [bible] = await db.select({ versionId: artDirections.currentVersionId }).from(artDirections)
      .where(and(eq(artDirections.projectId, projectId), eq(artDirections.isPrimary, true), isNull(artDirections.archivedAt))).limit(1);
    if (!bible?.versionId) throw new HttpError(409, "art_direction_required", "Valide d'abord la bible artistique de la série (aucune version en service)");
    await db.transaction(async (tx) => {
      await tx.update(shots).set({ status: "locked", lockedAt: new Date(), lockedArtDirectionVersionId: bible.versionId, revision: sql`${shots.revision} + 1` }).where(eq(shots.id, id));
      await recordRevision(tx, id, "verrouillage", { bumped: true });
    });
    await log(req, "shot.lock", scene.episodeId, { shotId: id, artDirectionVersionId: bible.versionId });
    return { shot: await full(id) };
  });

  /** Déverrouiller : choix EXPLICITE (confirmation obligatoire), tracé dans l'historique. */
  app.post("/api/shots/:id/unlock", async (req) => {
    const user = currentUser(req);
    const { id } = idParam.parse(req.params);
    shotUnlockSchema.parse(req.body);
    const { shot, scene } = await ownedShot(db, user.id, id);
    if (shot.status !== "locked") throw badRequest("not_locked", "Ce plan n'est pas verrouillé");
    await db.transaction(async (tx) => {
      await tx.update(shots).set({ status: "draft", lockedAt: null, lockedArtDirectionVersionId: null, revision: sql`${shots.revision} + 1` }).where(eq(shots.id, id));
      await recordRevision(tx, id, `déverrouillage (bible figée : ${shot.lockedArtDirectionVersionId})`, { bumped: true });
    });
    await log(req, "shot.unlock", scene.episodeId, { shotId: id, previousArtDirectionVersionId: shot.lockedArtDirectionVersionId });
    return { shot: await full(id) };
  });

  app.get("/api/shots/:id/revisions", async (req) => {
    const user = currentUser(req);
    const { id } = idParam.parse(req.params);
    await ownedShot(db, user.id, id, { allowArchived: true });
    const rows = await db.select().from(shotRevisions).where(eq(shotRevisions.shotId, id)).orderBy(desc(shotRevisions.revision));
    return { revisions: rows.map((r) => ({ revision: r.revision, reason: r.reason, createdAt: r.createdAt.toISOString(), snapshot: r.snapshot })) };
  });

  // ---------------------------------------------------------------- personnages du plan

  app.post("/api/shots/:id/characters", async (req, reply) => {
    const user = currentUser(req);
    const { id } = idParam.parse(req.params);
    const input = shotCharacterSchema.parse(req.body);
    const { shot, scene } = await editable(user.id, id);
    await ownedCharacter(db, user.id, input.characterId);
    const [inScene] = await db.select().from(sceneCharacters)
      .where(and(eq(sceneCharacters.sceneId, scene.id), eq(sceneCharacters.characterId, input.characterId))).limit(1);
    if (!inScene) throw badRequest("not_in_scene", "Ajoute d'abord ce personnage à la scène");
    await checkWardrobe(input.characterId, input.outfitId, input.expressionId);
    const [existing] = await db.select().from(shotCharacters).where(and(eq(shotCharacters.shotId, id), eq(shotCharacters.characterId, input.characterId))).limit(1);
    const values = {
      outfitId: input.outfitId !== undefined ? input.outfitId : existing?.outfitId ?? null,
      expressionId: input.expressionId !== undefined ? input.expressionId : existing?.expressionId ?? null,
      screenPosition: input.screenPosition ?? existing?.screenPosition ?? "center",
      props: input.props !== undefined ? input.props : existing?.props ?? null,
      marks: input.marks !== undefined ? input.marks : existing?.marks ?? null,
      continuityNote: input.continuityNote !== undefined ? input.continuityNote : existing?.continuityNote ?? null,
    };
    await db.transaction(async (tx) => {
      if (existing) await tx.update(shotCharacters).set(values).where(and(eq(shotCharacters.shotId, id), eq(shotCharacters.characterId, input.characterId)));
      else await tx.insert(shotCharacters).values({ shotId: id, sceneId: shot.sceneId, characterId: input.characterId, ...values });
      await recordRevision(tx, id, existing ? "personnage modifié" : "personnage ajouté");
    });
    await log(req, existing ? "shot.character_update" : "shot.character_add", scene.episodeId, { shotId: id, characterId: input.characterId });
    return reply.code(existing ? 200 : 201).send({ shot: await full(id) });
  });

  app.post("/api/shots/:id/characters/:characterId/remove", async (req) => {
    const user = currentUser(req);
    const { id, characterId } = z.object({ id: uuid, characterId: uuid }).parse(req.params);
    const { scene } = await editable(user.id, id);
    const [used] = await db.select({ id: shotBeats.id }).from(shotBeats)
      .where(and(eq(shotBeats.shotId, id), sql`(${shotBeats.characterId} = ${characterId} or ${shotBeats.targetCharacterId} = ${characterId})`)).limit(1);
    if (used) throw new HttpError(409, "has_beats", "Ce personnage joue dans ce plan : retire d'abord ses temps de jeu");
    await db.transaction(async (tx) => {
      const res = await tx.delete(shotCharacters).where(and(eq(shotCharacters.shotId, id), eq(shotCharacters.characterId, characterId))).returning();
      if (!res.length) throw notFound("Ce personnage n'est pas dans le plan");
      await recordRevision(tx, id, "personnage retiré");
    });
    await log(req, "shot.character_remove", scene.episodeId, { shotId: id, characterId });
    return { shot: await full(id) };
  });

  // ---------------------------------------------------------------- temps de jeu et répliques

  /**
   * Phase 4.8 — champs d'interprétation et de synchronisation d'une réplique.
   *  - audio : fichier AUDIO de l'Asset Vault du même compte ; sa durée lue techniquement devient la durée MESURÉE
   *    (sans durée lisible → refus, jamais une durée inventée) ;
   *  - continuesFromBeatId : la réplique continue celle d'un AUTRE plan du même épisode, même personnage.
   */
  type LineIn = { audio?: { assetId: string; version?: number } | null; continuesFromBeatId?: string | null; [k: string]: unknown };
  async function lineExtras(userId: string, shotId: string, episodeId: string, characterId: string, l: LineIn) {
    const { audio, continuesFromBeatId, ...rest } = l;
    const out: Record<string, unknown> = Object.fromEntries(Object.entries(rest).filter(([, v]) => v !== undefined));
    if (audio === null) Object.assign(out, { audioAssetVersionId: null, measuredDurationMs: null });
    else if (audio) {
      const av = await resolveAssetVersion(db, userId, audio.assetId, "audio", audio.version);
      if (!av.durationMs || av.durationMs < 100) throw new HttpError(422, "audio_unreadable", "Durée de ce fichier audio illisible : il ne peut pas servir de référence de synchronisation");
      if (av.durationMs > 120000) throw badRequest("audio_too_long", "Fichier audio trop long pour une réplique (2 min maximum)");
      Object.assign(out, { audioAssetVersionId: av.id, measuredDurationMs: av.durationMs });
    }
    if (continuesFromBeatId === null) out.continuesFromBeatId = null;
    else if (continuesFromBeatId) {
      const [src] = await db.select({ l: dialogueLines, episodeId: shots.episodeId }).from(dialogueLines).innerJoin(shots, eq(shots.id, dialogueLines.shotId))
        .where(eq(dialogueLines.beatId, continuesFromBeatId)).limit(1);
      if (!src || src.episodeId !== episodeId) throw badRequest("continuation_not_found", "Réplique d'origine introuvable dans cet épisode");
      if (src.l.shotId === shotId) throw badRequest("continuation_same_shot", "La suite d'une réplique se place dans un AUTRE plan");
      if (src.l.characterId !== characterId) throw badRequest("continuation_other_character", "La suite d'une réplique est dite par le même personnage");
      out.continuesFromBeatId = continuesFromBeatId;
    }
    return out;
  }

  /** Règles d'un temps de jeu (le reste est garanti par la base) : personnages DU PLAN, expression DU personnage. */
  async function checkBeat(shotId: string, b: { kind: BeatKind; characterId?: string | null; targetCharacterId?: string | null; expressionId?: string | null; description?: string | null }) {
    const noChar = BEAT_KINDS_WITHOUT_CHARACTER.includes(b.kind);
    if (noChar && (b.characterId || b.targetCharacterId || b.expressionId)) throw badRequest("beat_no_character", "Une pause ou un mouvement de caméra ne concerne pas un personnage");
    if (!noChar && !b.characterId) throw badRequest("beat_needs_character", "Choisis le personnage qui joue");
    const cast = (await db.select({ id: shotCharacters.characterId }).from(shotCharacters).where(eq(shotCharacters.shotId, shotId))).map((r) => r.id);
    for (const c of [b.characterId, b.targetCharacterId]) if (c && !cast.includes(c)) throw badRequest("not_in_shot", "Ajoute d'abord ce personnage au plan");
    if (b.targetCharacterId && b.targetCharacterId === b.characterId) throw badRequest("beat_target_self", "Un personnage ne se regarde pas lui-même");
    if (b.characterId) await checkWardrobe(b.characterId, null, b.expressionId);
    if (b.kind === "expression" && !b.expressionId && !b.description) throw badRequest("beat_needs_expression", "Choisis l'expression (ou décris-la)");
  }

  app.post("/api/shots/:id/beats", async (req, reply) => {
    const user = currentUser(req);
    const { id } = idParam.parse(req.params);
    const { line, afterBeatId, ...input } = beatCreateSchema.parse(req.body);
    const { scene } = await editable(user.id, id);
    await checkBeat(id, input);
    const voiceVersionId = line && input.characterId ? await currentVoiceVersion(input.characterId) : null;
    const extras = line && input.characterId ? await lineExtras(user.id, id, scene.episodeId, input.characterId, line) : {};
    const beatId = await db.transaction(async (tx) => {
      await tx.execute(sql`select 1 from shots where id = ${id} for update`);
      let position: number;
      if (afterBeatId) {
        const [after] = await tx.select().from(shotBeats).where(and(eq(shotBeats.id, afterBeatId), eq(shotBeats.shotId, id))).limit(1);
        if (!after) throw badRequest("beat_not_in_shot", "Ce temps de jeu n'appartient pas au plan");
        await tx.update(shotBeats).set({ position: sql`${shotBeats.position} + 1` }).where(and(eq(shotBeats.shotId, id), sql`${shotBeats.position} > ${after.position}`));
        position = after.position + 1;
      } else {
        const [m] = await tx.select({ n: max(shotBeats.position) }).from(shotBeats).where(eq(shotBeats.shotId, id));
        position = (m?.n ?? 0) + 1;
      }
      const [b] = await tx.insert(shotBeats).values({
        shotId: id, position, kind: input.kind, timing: input.timing ?? "after_previous", characterId: input.characterId ?? null,
        targetCharacterId: input.targetCharacterId ?? null, expressionId: input.expressionId ?? null, bodyRegion: input.bodyRegion ?? null,
        description: input.description ?? null, intention: input.intention ?? null, intensity: input.intensity ?? null, durationMs: input.durationMs ?? null,
      }).returning();
      if (line) {
        await tx.insert(dialogueLines).values({
          beatId: b!.id, shotId: id, characterId: input.characterId!, text: line.text, delivery: line.delivery ?? null,
          pronunciation: line.pronunciation ?? null, language: line.language ?? null, lipSync: line.lipSync ?? "on_screen", voiceVersionId,
          ...extras,
        } as typeof dialogueLines.$inferInsert);
      }
      await recordRevision(tx, id, line ? "réplique ajoutée" : "temps de jeu ajouté");
      return b!.id;
    });
    await log(req, "shot.beat_add", scene.episodeId, { shotId: id, beatId, kind: input.kind });
    return reply.code(201).send({ shot: await full(id), beatId });
  });

  async function ownedBeat(userId: string, beatId: string) {
    const [b] = await db.select().from(shotBeats).where(eq(shotBeats.id, beatId)).limit(1);
    if (!b) throw notFound("Temps de jeu introuvable");
    const row = await ownedShot(db, userId, b.shotId).catch(() => { throw notFound("Temps de jeu introuvable"); });
    if (row.shot.status === "locked") throw locked();
    return { beat: b, ...row };
  }

  app.patch("/api/beats/:id", async (req) => {
    const user = currentUser(req);
    const { id } = idParam.parse(req.params);
    const { line, ...input } = beatUpdateSchema.parse(req.body);
    const { beat, scene } = await ownedBeat(user.id, id);
    const [existingLine] = await db.select().from(dialogueLines).where(eq(dialogueLines.beatId, id)).limit(1);
    const merged = {
      kind: input.kind ?? beat.kind,
      characterId: input.characterId !== undefined ? input.characterId : beat.characterId,
      targetCharacterId: input.targetCharacterId !== undefined ? input.targetCharacterId : beat.targetCharacterId,
      expressionId: input.expressionId !== undefined ? input.expressionId : beat.expressionId,
      description: input.description !== undefined ? input.description : beat.description,
    };
    await checkBeat(beat.shotId, merged);
    if (existingLine && merged.kind !== "line") throw new HttpError(409, "dialogue_lines_beat_kind", "Retire d'abord la réplique de ce temps de jeu");
    if (existingLine && merged.characterId !== existingLine.characterId) throw badRequest("line_character_change", "Une réplique ne change pas de personnage : supprime-la et réécris-la");
    if (merged.kind === "line" && !existingLine && !line?.text) throw badRequest("line_text_required", "Une réplique demande un texte");
    const refreshedVoice = line?.refreshVoice && merged.characterId ? await currentVoiceVersion(merged.characterId) : undefined;
    const { refreshVoice: _rv, ...lineIn } = line ?? {};
    const extras = line && merged.characterId ? await lineExtras(user.id, beat.shotId, scene.episodeId, merged.characterId, lineIn) : {};
    await db.transaction(async (tx) => {
      const set = Object.fromEntries(Object.entries(input).filter(([, v]) => v !== undefined));
      if (Object.keys(set).length) await tx.update(shotBeats).set(set).where(eq(shotBeats.id, id));
      if (line) {
        const { refreshVoice: _r, ...lf } = line;
        const lset: Record<string, unknown> = { ...extras };
        if (existingLine) {
          if (refreshedVoice !== undefined) Object.assign(lset, { voiceVersionId: refreshedVoice });
          if (Object.keys(lset).length) await tx.update(dialogueLines).set(lset).where(eq(dialogueLines.beatId, id));
        } else if (merged.kind === "line") {
          await tx.insert(dialogueLines).values({
            beatId: id, shotId: beat.shotId, characterId: merged.characterId!, text: lf.text!, delivery: lf.delivery ?? null,
            pronunciation: lf.pronunciation ?? null, language: lf.language ?? null, lipSync: lf.lipSync ?? "on_screen",
            voiceVersionId: await currentVoiceVersion(merged.characterId!), ...extras,
          } as typeof dialogueLines.$inferInsert);
        }
      }
      await recordRevision(tx, beat.shotId, refreshedVoice !== undefined ? "voix de la réplique remplacée par la voix en service" : "temps de jeu modifié");
    });
    await log(req, "shot.beat_update", scene.episodeId, { shotId: beat.shotId, beatId: id, voiceRefreshed: refreshedVoice !== undefined });
    return { shot: await full(beat.shotId) };
  });

  app.post("/api/beats/:id/remove", async (req) => {
    const user = currentUser(req);
    const { id } = idParam.parse(req.params);
    const { beat, scene } = await ownedBeat(user.id, id);
    await db.transaction(async (tx) => {
      await tx.delete(dialogueLines).where(eq(dialogueLines.beatId, id));
      await tx.delete(shotBeats).where(eq(shotBeats.id, id));
      await recordRevision(tx, beat.shotId, `temps de jeu retiré (${beat.kind})`);
    });
    await log(req, "shot.beat_remove", scene.episodeId, { shotId: beat.shotId, beatId: id });
    return { shot: await full(beat.shotId) };
  });

  app.post("/api/shots/:id/beats/order", async (req) => {
    const user = currentUser(req);
    const { id } = idParam.parse(req.params);
    const { ids } = orderSchema.parse(req.body);
    const { scene } = await editable(user.id, id);
    await db.transaction(async (tx) => {
      const rows = await tx.select({ id: shotBeats.id }).from(shotBeats).where(eq(shotBeats.shotId, id));
      assertSameSet(rows.map((r) => r.id), ids);
      for (const [i, bid] of ids.entries()) await tx.update(shotBeats).set({ position: i + 1 }).where(eq(shotBeats.id, bid));
      await recordRevision(tx, id, "ordre du jeu modifié");
    });
    await log(req, "shot.beat_reorder", scene.episodeId, { shotId: id });
    return { shot: await full(id) };
  });

  // ---------------------------------------------------------------- recette (à blanc, aucun envoi)

  app.get("/api/shots/:id/recipe", async (req) => {
    const user = currentUser(req);
    const { id } = idParam.parse(req.params);
    const { scene, projectId } = await ownedShot(db, user.id, id);
    const shot = await full(id);
    const [bible, models, people, env, angle] = await Promise.all([
      resolveBible(db, projectId, shot.lockedArtDirectionVersionId),
      stageModels(db),
      shot.characters.length ? db.execute<Record<string, string | null>>(sql`
        select id, name, identity_prompt, never_change, allowed_variations, visual_traits from characters
        where id in (${sql.join(shot.characters.map((c) => sql`${c.characterId}`), sql`, `)})`) : Promise.resolve({ rows: [] }),
      scene.environmentId ? db.select().from(environments).where(eq(environments.id, scene.environmentId)).limit(1) : Promise.resolve([]),
      shot.cameraAngleId ? db.select().from(environmentCameraAngles).where(eq(environmentCameraAngles.id, shot.cameraAngleId)).limit(1) : Promise.resolve([]),
    ]);
    const warnings = continuityWarnings([shot]).map((w) => w.message);
    if (!bible) warnings.unshift("Aucune bible artistique validée en service : le style n'est pas fixé");
    const v = shotValues(shot);
    const e = (env as Array<typeof environments.$inferSelect>)[0];
    const a = (angle as Array<typeof environmentCameraAngles.$inferSelect>)[0];
    const charLines = shot.characters.map((c) => {
      const p = (people.rows as Array<Record<string, string | null>>).find((x) => x.id === c.characterId);
      return [
        `${c.name}`, p?.identity_prompt ? `identité : ${p.identity_prompt}` : null, p?.never_change ? `ne jamais changer : ${p.never_change}` : null,
        c.outfitName ? `tenue : ${c.outfitName}` : null, c.expressionName ? `expression : ${c.expressionName}` : null,
        `position : ${c.screenPosition}`, c.props ? `accessoires : ${c.props}` : null, c.marks ? `marques : ${c.marks}` : null,
      ].filter(Boolean).join(" ; ");
    });
    const header = [
      bible ? `STYLE : ${bible.version.stylePrompt}` : null,
      bible?.version.rendering ? `RENDU : ${bible.version.rendering}` : null,
      bible?.version.lighting ? `LUMIÈRE : ${bible.version.lighting}` : null,
      bible?.version.characterDesign ? `DESIGN DES PERSONNAGES : ${bible.version.characterDesign}` : null,
      e ? `DÉCOR : ${[e.name, e.identityPrompt ?? e.description].filter(Boolean).join(" — ")}` : null,
      `CADRE : ${[v["shot.size"], v["shot.camera_height"], a?.name].filter(Boolean).join(", ")}`,
      charLines.length ? `PERSONNAGES :\n- ${charLines.join("\n- ")}` : null,
      v["shot.continuity"] ? `CONTINUITÉ : ${v["shot.continuity"]}` : null,
    ];
    const footer = [
      bible?.version.forbidden ? `À ÉVITER : ${bible.version.forbidden}` : null,
      `FORMAT : ${bible?.version.aspectRatio ?? "non fixé"}`,
    ];
    const first = shot.beats.find((b) => b.kind !== "pause" && b.kind !== "camera");
    const keyframe = [...header, first ? `INSTANT CLÉ : ${beatText(shot, first)}` : shot.description ? `INSTANT CLÉ : ${shot.description}` : null, ...footer].filter(Boolean).join("\n");
    const video = [...header, `CAMÉRA : ${v["shot.camera_movement"]}, durée ${v["shot.duration"]}`,
      shot.beats.length ? `DÉROULÉ :\n${shot.beats.map((b) => `- ${beatText(shot, b)}`).join("\n")}` : null, ...footer].filter(Boolean).join("\n");
    const lines = shot.beats.filter((b) => b.kind === "line" && b.line).map((b) => ({
      beatId: b.id, characterId: b.characterId, startMs: b.startMs, plannedMs: b.plannedMs, timingSource: b.timingSource,
      text: b.line!.text, delivery: b.line!.delivery, pronunciation: b.line!.pronunciation, language: b.line!.language, lipSync: b.line!.lipSync,
      voiceVersionId: b.line!.voiceVersionId, voiceVersion: b.line!.voiceVersion,
    }));
    const recipe = {
      format: "drama-shot-recipe/1",
      dryRun: true,
      shotId: shot.id, revision: shot.revision, status: shot.status,
      bible: bible ? { artDirectionId: bible.artDirectionId, name: bible.name, versionId: bible.version.id, version: bible.version.version, frozenByShot: bible.frozenByShot, styleReferences: bible.version.references.length } : null,
      timeline: { totalMs: shot.timelineMs, shotMs: shot.durationMs, beats: shot.beats.map((b) => ({ id: b.id, kind: b.kind, characterId: b.characterId, startMs: b.startMs, durationMs: b.plannedMs, source: b.timingSource, bodyRegion: b.bodyRegion })) },
      prompts: { keyframe, video },
      lines,
      stages: recipeStages(shot, models),
    };
    return { recipe: { ...recipe, hash: sha256(canonical(recipe)) }, warnings };
  });

  // ---------------------------------------------------------------- épisode : continuité et export

  async function episodeShots(episodeId: string) {
    const rows = await db.select({ id: shots.id }).from(shots)
      .innerJoin(scenes, eq(scenes.id, shots.sceneId)).innerJoin(sequences, eq(sequences.id, scenes.sequenceId))
      .where(and(eq(shots.episodeId, episodeId), isNull(shots.archivedAt), isNull(scenes.archivedAt), isNull(sequences.archivedAt)))
      .orderBy(asc(sequences.position), asc(sequences.createdAt), asc(scenes.position), asc(scenes.createdAt), asc(shots.position), asc(shots.createdAt));
    return loadShots(db, rows.map((r) => r.id));
  }

  app.get("/api/episodes/:id/continuity", async (req) => {
    const user = currentUser(req);
    const { id } = idParam.parse(req.params);
    await ownedEpisode(db, user.id, id);
    const list = await episodeShots(id);
    return { shots: list.length, warnings: continuityWarnings(list) };
  });

  /** Export du storyboard (JSON) : structure, mise en scène et références figées. Aucun secret, aucun fichier copié. */
  async function buildStoryboard(userId: string, id: string) {
    const ep = await ownedEpisode(db, userId, id);
    const [seqs, sceneRows, list, bibles, project] = await Promise.all([
      db.select().from(sequences).where(and(eq(sequences.episodeId, id), isNull(sequences.archivedAt))).orderBy(asc(sequences.position), asc(sequences.createdAt)),
      db.select({ s: scenes, environmentName: environments.name }).from(scenes).leftJoin(environments, eq(environments.id, scenes.environmentId))
        .where(and(eq(scenes.episodeId, id), isNull(scenes.archivedAt))).orderBy(asc(scenes.position), asc(scenes.createdAt)),
      episodeShots(id),
      artDirectionInfos(db, ep.projectId),
      db.select({ name: projects.name }).from(projects).where(eq(projects.id, ep.projectId)).limit(1),
    ]);
    const primary = bibles.find((b) => b.isPrimary) ?? null;
    const current = primary?.versions.find((v) => v.id === primary.currentVersionId) ?? null;
    const doc = {
      format: "drama-storyboard/1",
      exportedAt: new Date().toISOString(),
      project: { id: ep.projectId, name: project[0]?.name ?? null },
      episode: { id, number: ep.episode.number, title: ep.episode.title, season: ep.seasonNumber },
      bible: primary && current ? { artDirectionId: primary.id, name: primary.name, ...current, isCurrent: undefined } : null,
      sequences: seqs.map((sq) => ({
        id: sq.id, position: sq.position, title: sq.title, description: sq.description,
        scenes: sceneRows.filter((x) => x.s.sequenceId === sq.id).map((x) => ({
          id: x.s.id, position: x.s.position, title: x.s.title, description: x.s.description, environment: x.environmentName,
          shots: list.filter((s) => s.sceneId === x.s.id) satisfies ShotInfo[],
        })),
      })),
      continuity: continuityWarnings(list),
    };
    return { doc, shots: list.length, number: ep.episode.number };
  }
  app.get("/api/episodes/:id/storyboard", async (req, reply) => {
    const { id } = idParam.parse(req.params);
    const { doc, shots, number } = await buildStoryboard(currentUser(req).id, id);
    await log(req, "episode.storyboard_export", id, { shots });
    reply.header("content-disposition", `attachment; filename="storyboard-ep${number}.json"`);
    return doc;
  });
  /** Même storyboard en PDF (texte seul, polices standard, aucun fichier ni image copiés). */
  app.get("/api/episodes/:id/storyboard.pdf", async (req, reply) => {
    const { id } = idParam.parse(req.params);
    const { doc, shots, number } = await buildStoryboard(currentUser(req).id, id);
    const pdf = await storyboardPdf(doc);
    await log(req, "episode.storyboard_export", id, { shots, format: "pdf" });
    return reply.type("application/pdf").header("content-disposition", `attachment; filename="storyboard-ep${number}.pdf"`).send(pdf);
  });

}

function assertSameSet(actual: string[], wanted: string[]) {
  const a = new Set(actual);
  if (wanted.length !== a.size || new Set(wanted).size !== wanted.length || !wanted.every((x) => a.has(x))) {
    throw badRequest("bad_order", "La liste doit contenir exactement les éléments actifs, chacun une fois");
  }
}
