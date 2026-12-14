/**
 * Structure narrative réutilisable : épisode → séquences → scènes.
 * Une scène référence un décor (+ variante + angle), des personnages et des références visuelles.
 * Les règles sont vérifiées ici ET garanties par des contraintes PostgreSQL (clés composées).
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import {
  and, asc, characterProjects, characterReferences, characters, environmentCameraAngles, environmentProjects,
  environmentVariants, environments, episodeCharacters, episodeEnvironments, eq, inArray, isNull,
  max, sceneCharacters, sceneReferences, scenes, sequences, shotCharacters, shots, sql, type Database,
} from "@drama/database";
import {
  episodeEnvironmentSchema, orderSchema, sceneCharacterSchema, sceneCreateSchema, sceneReferenceSchema,
  sceneUpdateSchema, sequenceSchema,
} from "@drama/shared";
import type { AppContext } from "../app.js";
import { currentUser, requireUser } from "../lib/auth.js";
import { logActivity } from "../lib/activity.js";
import { HttpError, badRequest, notFound } from "../lib/errors.js";
import { ownedCharacter, ownedEnvironment, ownedEpisode, ownedScene, ownedSequence } from "../lib/ownership.js";
import { CHARACTER_REFERENCES, ENVIRONMENT_REFERENCES, ownedReference } from "../lib/references.js";

type Tx = Parameters<Parameters<Database["transaction"]>[0]>[0];
const uuid = z.string().uuid();
const idParam = z.object({ id: uuid });
const notInProject = (what: string) => badRequest("not_in_project", `Ajoute d'abord ${what} au projet`);

export async function sceneRoutes(app: FastifyInstance, { db }: AppContext) {
  app.addHook("preHandler", requireUser);
  const log = (req: Parameters<typeof logActivity>[1], action: string, entityId: string, meta: Record<string, unknown> = {}) =>
    logActivity(db, req, action, { entityType: "episode", entityId, meta });

  /** Le décor doit appartenir au compte et être relié au projet ; on le rattache à l'épisode au besoin. */
  async function attachEnvironment(tx: Tx | Database, userId: string, episodeId: string, projectId: string, environmentId: string) {
    await ownedEnvironment(db, userId, environmentId);
    const [link] = await tx.select().from(environmentProjects)
      .where(and(eq(environmentProjects.environmentId, environmentId), eq(environmentProjects.projectId, projectId))).limit(1);
    if (!link) throw notInProject("ce décor");
    await tx.insert(episodeEnvironments).values({ episodeId, environmentId }).onConflictDoNothing();
  }

  /** Variante / angle : doivent appartenir au décor choisi et ne pas être archivés (garanti aussi par la base). */
  async function checkEnvironmentParts(environmentId: string | null, variantId: string | null | undefined, angleId: string | null | undefined) {
    if ((variantId || angleId) && !environmentId) throw badRequest("needs_environment", "Choisis d'abord un décor");
    for (const [val, t, label] of [[variantId, environmentVariants, "Variante"], [angleId, environmentCameraAngles, "Angle"]] as const) {
      if (!val) continue;
      const tt = t as typeof environmentVariants;
      const [f] = await db.select({ id: tt.id }).from(tt).where(and(eq(tt.id, val), eq(tt.environmentId, environmentId!), isNull(tt.archivedAt))).limit(1);
      if (!f) throw badRequest("not_in_environment", `${label} n'appartient pas à ce décor`);
    }
  }

  // ---------------------------------------------------------------- épisode détaillé

  app.get("/api/episodes/:id", async (req) => {
    const user = currentUser(req);
    const { id } = idParam.parse(req.params);
    const ep = await ownedEpisode(db, user.id, id);
    const [seqs, sceneRows, cast, envs] = await Promise.all([
      db.select().from(sequences).where(and(eq(sequences.episodeId, id), isNull(sequences.archivedAt))).orderBy(asc(sequences.position), asc(sequences.createdAt)),
      db.select({
        scene: scenes, environmentName: environments.name, variantName: environmentVariants.name, angleName: environmentCameraAngles.name,
      }).from(scenes)
        .leftJoin(environments, eq(environments.id, scenes.environmentId))
        .leftJoin(environmentVariants, eq(environmentVariants.id, scenes.environmentVariantId))
        .leftJoin(environmentCameraAngles, eq(environmentCameraAngles.id, scenes.cameraAngleId))
        .where(and(eq(scenes.episodeId, id), isNull(scenes.archivedAt))).orderBy(asc(scenes.position), asc(scenes.createdAt)),
      db.select({ characterId: episodeCharacters.characterId, role: episodeCharacters.role, name: characters.name })
        .from(episodeCharacters).innerJoin(characters, eq(characters.id, episodeCharacters.characterId)).where(eq(episodeCharacters.episodeId, id)),
      db.select({ environmentId: episodeEnvironments.environmentId, name: environments.name, defaultVariantId: episodeEnvironments.defaultVariantId })
        .from(episodeEnvironments).innerJoin(environments, eq(environments.id, episodeEnvironments.environmentId)).where(eq(episodeEnvironments.episodeId, id)),
    ]);
    const sceneIds = sceneRows.map((s) => s.scene.id);
    const [sceneCast, sceneRefs] = sceneIds.length ? await Promise.all([
      db.select({ sceneId: sceneCharacters.sceneId, characterId: sceneCharacters.characterId, note: sceneCharacters.note, name: characters.name })
        .from(sceneCharacters).innerJoin(characters, eq(characters.id, sceneCharacters.characterId)).where(inArray(sceneCharacters.sceneId, sceneIds)),
      db.execute(sql`
        select sr.id, sr.scene_id, sr.note, sr.character_reference_id, sr.environment_reference_id,
               coalesce(cr.label, cr.kind::text, er.label, er.kind::text) as label,
               av.asset_id, av.version as asset_version
        from scene_references sr
        left join character_references cr on cr.id = sr.character_reference_id
        left join environment_references er on er.id = sr.environment_reference_id
        left join character_reference_versions cv on cv.id = cr.current_version_id
        left join environment_reference_versions ev on ev.id = er.current_version_id
        left join asset_versions av on av.id = coalesce(cv.asset_version_id, ev.asset_version_id)
        where sr.scene_id in (${sql.join(sceneIds.map((s) => sql`${s}`), sql`, `)})
        order by sr.created_at`),
    ]) : [[], { rows: [] }];
    const refs = (sceneRefs.rows as Array<Record<string, unknown>>).map((r) => ({
      id: r.id as string, sceneId: r.scene_id as string, note: (r.note as string) ?? null, label: r.label as string,
      characterReferenceId: (r.character_reference_id as string) ?? null, environmentReferenceId: (r.environment_reference_id as string) ?? null,
      image: r.asset_id ? { assetId: r.asset_id as string, version: Number(r.asset_version) } : null,
    }));
    return {
      episode: ep.episode, projectId: ep.projectId, projectName: ep.projectName, seasonNumber: ep.seasonNumber,
      cast, environments: envs,
      sequences: seqs.map((sq) => ({
        ...sq,
        scenes: sceneRows.filter((s) => s.scene.sequenceId === sq.id).map((s) => ({
          ...s.scene, environmentName: s.environmentName, variantName: s.variantName, angleName: s.angleName,
          characters: sceneCast.filter((c) => c.sceneId === s.scene.id),
          references: refs.filter((r) => r.sceneId === s.scene.id),
        })),
      })),
    };
  });

  // ---------------------------------------------------------------- décors de l'épisode

  app.post("/api/episodes/:id/environments", async (req, reply) => {
    const user = currentUser(req);
    const { id } = idParam.parse(req.params);
    const input = episodeEnvironmentSchema.parse(req.body);
    const ep = await ownedEpisode(db, user.id, id);
    await attachEnvironment(db, user.id, id, ep.projectId, input.environmentId);
    if (input.defaultVariantId !== undefined) {
      await checkEnvironmentParts(input.environmentId, input.defaultVariantId, null);
      await db.update(episodeEnvironments).set({ defaultVariantId: input.defaultVariantId })
        .where(and(eq(episodeEnvironments.episodeId, id), eq(episodeEnvironments.environmentId, input.environmentId)));
    }
    await log(req, "episode.environment_add", id, { environmentId: input.environmentId });
    return reply.code(201).send({ ok: true });
  });

  app.post("/api/episodes/:id/environments/:environmentId/remove", async (req) => {
    const user = currentUser(req);
    const { id, environmentId } = z.object({ id: uuid, environmentId: uuid }).parse(req.params);
    await ownedEpisode(db, user.id, id);
    const [used] = await db.select({ id: scenes.id }).from(scenes)
      .where(and(eq(scenes.episodeId, id), eq(scenes.environmentId, environmentId))).limit(1);
    if (used) throw new HttpError(409, "in_use", "Ce décor est utilisé par une scène de l'épisode. Change d'abord la scène.");
    const res = await db.delete(episodeEnvironments)
      .where(and(eq(episodeEnvironments.episodeId, id), eq(episodeEnvironments.environmentId, environmentId))).returning();
    if (!res.length) throw notFound("Ce décor n'est pas dans l'épisode");
    await log(req, "episode.environment_remove", id, { environmentId });
    return { ok: true };
  });

  // ---------------------------------------------------------------- séquences

  app.post("/api/episodes/:id/sequences", async (req, reply) => {
    const user = currentUser(req);
    const { id } = idParam.parse(req.params);
    const input = sequenceSchema.parse(req.body);
    await ownedEpisode(db, user.id, id);
    const seq = await db.transaction(async (tx) => {
      await tx.execute(sql`select 1 from episodes where id = ${id} for update`);
      const [m] = await tx.select({ n: max(sequences.position) }).from(sequences).where(eq(sequences.episodeId, id));
      const [s] = await tx.insert(sequences).values({ ...input, episodeId: id, position: (m?.n ?? 0) + 1 }).returning();
      return s!;
    });
    await log(req, "sequence.create", id, { title: input.title });
    return reply.code(201).send({ sequence: seq });
  });

  app.patch("/api/sequences/:id", async (req) => {
    const user = currentUser(req);
    const { id } = idParam.parse(req.params);
    const input = sequenceSchema.partial().parse(req.body);
    const { sequence } = await ownedSequence(db, user.id, id);
    const [s] = await db.update(sequences).set(input).where(eq(sequences.id, id)).returning();
    await log(req, "sequence.update", sequence.episodeId, { sequenceId: id });
    return { sequence: s };
  });

  app.post("/api/sequences/:id/archive", async (req) => {
    const user = currentUser(req);
    const { id } = idParam.parse(req.params);
    const { sequence } = await ownedSequence(db, user.id, id);
    await db.update(sequences).set({ archivedAt: new Date() }).where(eq(sequences.id, id));
    await log(req, "sequence.archive", sequence.episodeId, { sequenceId: id });
    return { ok: true };
  });

  /** Nouvel ordre des séquences : la liste doit contenir exactement les séquences actives de l'épisode. */
  app.post("/api/episodes/:id/sequences/order", async (req) => {
    const user = currentUser(req);
    const { id } = idParam.parse(req.params);
    const { ids } = orderSchema.parse(req.body);
    await ownedEpisode(db, user.id, id);
    await db.transaction(async (tx) => {
      const rows = await tx.select({ id: sequences.id }).from(sequences).where(and(eq(sequences.episodeId, id), isNull(sequences.archivedAt)));
      assertSameSet(rows.map((r) => r.id), ids);
      for (const [i, sid] of ids.entries()) await tx.update(sequences).set({ position: i + 1 }).where(eq(sequences.id, sid));
    });
    await log(req, "sequence.reorder", id);
    return { ok: true };
  });

  // ---------------------------------------------------------------- scènes

  app.post("/api/sequences/:id/scenes", async (req, reply) => {
    const user = currentUser(req);
    const { id } = idParam.parse(req.params);
    const input = sceneCreateSchema.parse(req.body);
    const { sequence, projectId } = await ownedSequence(db, user.id, id);
    await checkEnvironmentParts(input.environmentId ?? null, input.environmentVariantId, input.cameraAngleId);
    const scene = await db.transaction(async (tx) => {
      if (input.environmentId) await attachEnvironment(tx, user.id, sequence.episodeId, projectId, input.environmentId);
      await tx.execute(sql`select 1 from sequences where id = ${id} for update`);
      const [m] = await tx.select({ n: max(scenes.position) }).from(scenes).where(eq(scenes.sequenceId, id));
      const [s] = await tx.insert(scenes).values({
        sequenceId: id, episodeId: sequence.episodeId, position: (m?.n ?? 0) + 1, title: input.title,
        description: input.description ?? null, environmentId: input.environmentId ?? null,
        environmentVariantId: input.environmentVariantId ?? null, cameraAngleId: input.cameraAngleId ?? null,
      }).returning();
      return s!;
    });
    await log(req, "scene.create", sequence.episodeId, { sceneId: scene.id, title: scene.title });
    return reply.code(201).send({ scene });
  });

  app.patch("/api/scenes/:id", async (req) => {
    const user = currentUser(req);
    const { id } = idParam.parse(req.params);
    const input = sceneUpdateSchema.parse(req.body);
    const { scene, projectId } = await ownedScene(db, user.id, id);

    const envChanged = input.environmentId !== undefined && input.environmentId !== scene.environmentId;
    const environmentId = input.environmentId !== undefined ? input.environmentId : scene.environmentId;
    // Changer de décor remet variante et angle à zéro, sauf s'ils sont fournis.
    const variantId = input.environmentVariantId !== undefined ? input.environmentVariantId : envChanged ? null : scene.environmentVariantId;
    const angleId = input.cameraAngleId !== undefined ? input.cameraAngleId : envChanged ? null : scene.cameraAngleId;
    await checkEnvironmentParts(environmentId, variantId, angleId);

    if (envChanged) {
      const [pinned] = await db.select({ id: sceneReferences.id }).from(sceneReferences)
        .where(and(eq(sceneReferences.sceneId, id), sql`${sceneReferences.environmentReferenceId} is not null`)).limit(1);
      if (pinned) throw new HttpError(409, "has_environment_references", "Retire d'abord les références du décor épinglées sur cette scène.");
      // Phase 4.7 : les angles choisis dans les plans appartiennent à l'ancien décor.
      const [angled] = await db.select({ id: shots.id }).from(shots).where(and(eq(shots.sceneId, id), sql`${shots.cameraAngleId} is not null`)).limit(1);
      if (angled) throw new HttpError(409, "shots_use_angles", "Des plans de cette scène utilisent un angle de l'ancien décor : retire d'abord ces angles.");
    }
    let sequenceId = scene.sequenceId;
    if (input.sequenceId && input.sequenceId !== scene.sequenceId) {
      const target = await ownedSequence(db, user.id, input.sequenceId);
      if (target.sequence.episodeId !== scene.episodeId) throw badRequest("other_episode", "Une scène ne peut changer que de séquence dans le même épisode");
      sequenceId = input.sequenceId;
    }

    const updated = await db.transaction(async (tx) => {
      if (environmentId && envChanged) await attachEnvironment(tx, user.id, scene.episodeId, projectId, environmentId);
      let position = scene.position;
      if (sequenceId !== scene.sequenceId) {
        const [m] = await tx.select({ n: max(scenes.position) }).from(scenes).where(eq(scenes.sequenceId, sequenceId));
        position = (m?.n ?? 0) + 1;
      }
      const [s] = await tx.update(scenes).set({
        title: input.title ?? scene.title,
        description: input.description !== undefined ? input.description : scene.description,
        environmentId, environmentVariantId: variantId, cameraAngleId: angleId, sequenceId, position,
      }).where(eq(scenes.id, id)).returning();
      return s!;
    });
    await log(req, "scene.update", scene.episodeId, { sceneId: id, fields: Object.keys(input) });
    return { scene: updated };
  });

  app.post("/api/scenes/:id/archive", async (req) => {
    const user = currentUser(req);
    const { id } = idParam.parse(req.params);
    const { scene } = await ownedScene(db, user.id, id);
    await db.update(scenes).set({ archivedAt: new Date() }).where(eq(scenes.id, id));
    await log(req, "scene.archive", scene.episodeId, { sceneId: id });
    return { ok: true };
  });

  app.post("/api/sequences/:id/scenes/order", async (req) => {
    const user = currentUser(req);
    const { id } = idParam.parse(req.params);
    const { ids } = orderSchema.parse(req.body);
    const { sequence } = await ownedSequence(db, user.id, id);
    await db.transaction(async (tx) => {
      const rows = await tx.select({ id: scenes.id }).from(scenes).where(and(eq(scenes.sequenceId, id), isNull(scenes.archivedAt)));
      assertSameSet(rows.map((r) => r.id), ids);
      for (const [i, sid] of ids.entries()) await tx.update(scenes).set({ position: i + 1 }).where(eq(scenes.id, sid));
    });
    await log(req, "scene.reorder", sequence.episodeId, { sequenceId: id });
    return { ok: true };
  });

  // ---------------------------------------------------------------- personnages de la scène

  app.post("/api/scenes/:id/characters", async (req, reply) => {
    const user = currentUser(req);
    const { id } = idParam.parse(req.params);
    const input = sceneCharacterSchema.parse(req.body);
    const { scene, projectId } = await ownedScene(db, user.id, id);
    await ownedCharacter(db, user.id, input.characterId);
    const [link] = await db.select().from(characterProjects)
      .where(and(eq(characterProjects.characterId, input.characterId), eq(characterProjects.projectId, projectId))).limit(1);
    if (!link) throw notInProject("ce personnage");
    await db.transaction(async (tx) => {
      // Le personnage rejoint la distribution de l'épisode (exigé par la contrainte scene_characters_cast_fk).
      await tx.insert(episodeCharacters).values({ episodeId: scene.episodeId, characterId: input.characterId }).onConflictDoNothing();
      await tx.insert(sceneCharacters).values({ sceneId: id, episodeId: scene.episodeId, characterId: input.characterId, note: input.note ?? null })
        .onConflictDoUpdate({ target: [sceneCharacters.sceneId, sceneCharacters.characterId], set: { note: input.note ?? null } });
    });
    await log(req, "scene.character_add", scene.episodeId, { sceneId: id, characterId: input.characterId });
    return reply.code(201).send({ ok: true });
  });

  app.post("/api/scenes/:id/characters/:characterId/remove", async (req) => {
    const user = currentUser(req);
    const { id, characterId } = z.object({ id: uuid, characterId: uuid }).parse(req.params);
    const { scene } = await ownedScene(db, user.id, id);
    const [pinned] = await db.select({ id: sceneReferences.id }).from(sceneReferences)
      .innerJoin(characterReferences, eq(characterReferences.id, sceneReferences.characterReferenceId))
      .where(and(eq(sceneReferences.sceneId, id), eq(characterReferences.characterId, characterId))).limit(1);
    if (pinned) throw new HttpError(409, "has_character_references", "Retire d'abord les références de ce personnage épinglées sur la scène.");
    // Phase 4.7 : un personnage présent dans un plan (même archivé) reste dans la scène.
    const [inShot] = await db.select({ id: shotCharacters.shotId }).from(shotCharacters)
      .where(and(eq(shotCharacters.sceneId, id), eq(shotCharacters.characterId, characterId))).limit(1);
    if (inShot) throw new HttpError(409, "in_shots", "Ce personnage figure dans des plans de la scène : retire-le d'abord de ces plans.");
    const res = await db.delete(sceneCharacters).where(and(eq(sceneCharacters.sceneId, id), eq(sceneCharacters.characterId, characterId))).returning();
    if (!res.length) throw notFound("Ce personnage n'est pas dans la scène");
    await log(req, "scene.character_remove", scene.episodeId, { sceneId: id, characterId });
    return { ok: true };
  });

  // ---------------------------------------------------------------- références épinglées

  app.post("/api/scenes/:id/references", async (req, reply) => {
    const user = currentUser(req);
    const { id } = idParam.parse(req.params);
    const input = sceneReferenceSchema.parse(req.body);
    const { scene } = await ownedScene(db, user.id, id);
    if (input.characterReferenceId) {
      const ref = await ownedReference(db, CHARACTER_REFERENCES, user.id, input.characterReferenceId);
      const [inScene] = await db.select().from(sceneCharacters)
        .where(and(eq(sceneCharacters.sceneId, id), eq(sceneCharacters.characterId, ref.parentId))).limit(1);
      if (!inScene) throw badRequest("not_in_scene", "Ajoute d'abord ce personnage à la scène");
    } else {
      const ref = await ownedReference(db, ENVIRONMENT_REFERENCES, user.id, input.environmentReferenceId!);
      if (ref.parentId !== scene.environmentId) throw badRequest("not_scene_environment", "Cette référence n'appartient pas au décor de la scène");
    }
    const [row] = await db.insert(sceneReferences).values({
      sceneId: id, characterReferenceId: input.characterReferenceId ?? null,
      environmentReferenceId: input.environmentReferenceId ?? null, note: input.note ?? null,
    }).onConflictDoNothing().returning();
    await log(req, "scene.reference_add", scene.episodeId, { sceneId: id });
    return reply.code(201).send({ item: row ?? null });
  });

  app.post("/api/scenes/:id/references/:linkId/remove", async (req) => {
    const user = currentUser(req);
    const { id, linkId } = z.object({ id: uuid, linkId: uuid }).parse(req.params);
    const { scene } = await ownedScene(db, user.id, id);
    const res = await db.delete(sceneReferences).where(and(eq(sceneReferences.id, linkId), eq(sceneReferences.sceneId, id))).returning();
    if (!res.length) throw notFound("Référence non épinglée sur cette scène");
    await log(req, "scene.reference_remove", scene.episodeId, { sceneId: id });
    return { ok: true };
  });
}

function assertSameSet(actual: string[], wanted: string[]) {
  const a = new Set(actual);
  if (wanted.length !== a.size || new Set(wanted).size !== wanted.length || !wanted.every((x) => a.has(x))) {
    throw badRequest("bad_order", "La liste doit contenir exactement les éléments actifs, chacun une fois");
  }
}

