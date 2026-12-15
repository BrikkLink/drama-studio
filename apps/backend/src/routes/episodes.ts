/**
 * Structure minimale projet → saison → épisode, et distribution des personnages par épisode.
 * (Séquences, scènes et plans : phase 3.)
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import {
  and, asc, characterProjects, characters, episodeCharacters, episodes, eq, inArray, isNull, projects, sceneCharacters, seasons,
} from "@drama/database";
import { episodeCharacterSchema, episodeCreateSchema, episodeUpdateSchema, seasonCreateSchema } from "@drama/shared";
import type { AppContext } from "../app.js";
import { currentUser, requireUser } from "../lib/auth.js";
import { logActivity } from "../lib/activity.js";
import { HttpError, badRequest, notFound } from "../lib/errors.js";
import { ownedCharacter, ownedProject } from "../lib/ownership.js";

const uuid = z.string().uuid();
const idParam = z.object({ id: uuid });

const isUniqueViolation = (e: unknown) => {
  const c = e as { code?: string; cause?: { code?: string } };
  return c?.code === "23505" || c?.cause?.code === "23505";
};

export async function episodeRoutes(app: FastifyInstance, { db }: AppContext) {
  app.addHook("preHandler", requireUser);

  async function ownedEpisode(userId: string, episodeId: string) {
    const [row] = await db.select({ episode: episodes, projectId: seasons.projectId })
      .from(episodes).innerJoin(seasons, eq(seasons.id, episodes.seasonId))
      .innerJoin(projects, eq(projects.id, seasons.projectId))
      .where(and(eq(episodes.id, episodeId), eq(projects.ownerId, userId), isNull(episodes.archivedAt), isNull(projects.archivedAt)))
      .limit(1);
    if (!row) throw notFound("Épisode introuvable");
    return row;
  }

  /** Projet détaillé : saisons, épisodes, personnages du projet et distribution par épisode. */
  app.get("/api/projects/:id", async (req) => {
    const user = currentUser(req);
    const { id } = idParam.parse(req.params);
    const project = await ownedProject(db, user.id, id);
    const seasonRows = await db.select().from(seasons)
      .where(and(eq(seasons.projectId, id), isNull(seasons.archivedAt))).orderBy(asc(seasons.number));
    const episodeRows = seasonRows.length
      ? await db.select().from(episodes)
          .where(and(inArray(episodes.seasonId, seasonRows.map((s) => s.id)), isNull(episodes.archivedAt)))
          .orderBy(asc(episodes.number))
      : [];
    const cast = episodeRows.length
      ? await db.select({ episodeId: episodeCharacters.episodeId, characterId: episodeCharacters.characterId, role: episodeCharacters.role, name: characters.name })
          .from(episodeCharacters).innerJoin(characters, eq(characters.id, episodeCharacters.characterId))
          .where(inArray(episodeCharacters.episodeId, episodeRows.map((e) => e.id)))
      : [];
    const projectCharacters = await db.select({ id: characters.id, name: characters.name, nickname: characters.nickname })
      .from(characterProjects).innerJoin(characters, eq(characters.id, characterProjects.characterId))
      .where(and(eq(characterProjects.projectId, id), isNull(characters.archivedAt))).orderBy(asc(characters.name));
    return {
      project,
      characters: projectCharacters,
      seasons: seasonRows.map((s) => ({
        ...s,
        episodes: episodeRows.filter((e) => e.seasonId === s.id).map((e) => ({ ...e, cast: cast.filter((c) => c.episodeId === e.id) })),
      })),
    };
  });

  app.post("/api/projects/:id/seasons", async (req, reply) => {
    const user = currentUser(req);
    const { id } = idParam.parse(req.params);
    const input = seasonCreateSchema.parse(req.body);
    await ownedProject(db, user.id, id);
    try {
      const [s] = await db.insert(seasons).values({ ...input, projectId: id }).returning();
      await logActivity(db, req, "season.create", { entityType: "project", entityId: id, meta: { number: input.number } });
      return reply.code(201).send({ season: s });
    } catch (e) {
      if (isUniqueViolation(e)) throw new HttpError(409, "duplicate_number", `La saison ${input.number} existe déjà`);
      throw e;
    }
  });

  app.post("/api/seasons/:id/episodes", async (req, reply) => {
    const user = currentUser(req);
    const { id } = idParam.parse(req.params);
    const input = episodeCreateSchema.parse(req.body);
    const [s] = await db.select({ season: seasons }).from(seasons).innerJoin(projects, eq(projects.id, seasons.projectId))
      .where(and(eq(seasons.id, id), eq(projects.ownerId, user.id), isNull(seasons.archivedAt), isNull(projects.archivedAt))).limit(1);
    if (!s) throw notFound("Saison introuvable");
    try {
      const [e] = await db.insert(episodes).values({ ...input, seasonId: id }).returning();
      await logActivity(db, req, "episode.create", { entityType: "episode", entityId: e!.id, meta: { title: input.title } });
      return reply.code(201).send({ episode: e });
    } catch (e) {
      if (isUniqueViolation(e)) throw new HttpError(409, "duplicate_number", `L'épisode ${input.number} existe déjà dans cette saison`);
      throw e;
    }
  });

  /** Modifier le titre et le synopsis d'un épisode (le numéro ne change pas). */
  app.patch("/api/episodes/:id", async (req) => {
    const user = currentUser(req);
    const { id } = idParam.parse(req.params);
    const input = episodeUpdateSchema.parse(req.body);
    await ownedEpisode(user.id, id);
    const [e] = await db.update(episodes).set({ ...input, updatedAt: new Date() }).where(eq(episodes.id, id)).returning();
    await logActivity(db, req, "episode.update", { entityType: "episode", entityId: id, meta: { fields: Object.keys(input) } });
    return { episode: e };
  });

  app.post("/api/episodes/:id/archive", async (req) => {
    const user = currentUser(req);
    const { id } = idParam.parse(req.params);
    await ownedEpisode(user.id, id);
    await db.update(episodes).set({ archivedAt: new Date() }).where(eq(episodes.id, id));
    await logActivity(db, req, "episode.archive", { entityType: "episode", entityId: id });
    return { ok: true };
  });

  /** Ajoute un personnage à un épisode. Il doit déjà être relié au projet. */
  app.post("/api/episodes/:id/characters", async (req, reply) => {
    const user = currentUser(req);
    const { id } = idParam.parse(req.params);
    const input = episodeCharacterSchema.parse(req.body);
    const { projectId } = await ownedEpisode(user.id, id);
    await ownedCharacter(db, user.id, input.characterId);
    const [link] = await db.select().from(characterProjects)
      .where(and(eq(characterProjects.characterId, input.characterId), eq(characterProjects.projectId, projectId))).limit(1);
    if (!link) throw badRequest("not_in_project", "Ajoute d'abord ce personnage au projet");
    await db.insert(episodeCharacters).values({ episodeId: id, characterId: input.characterId, role: input.role ?? null })
      .onConflictDoUpdate({ target: [episodeCharacters.episodeId, episodeCharacters.characterId], set: { role: input.role ?? null } });
    await logActivity(db, req, "episode.cast_add", { entityType: "episode", entityId: id, meta: { characterId: input.characterId } });
    return reply.code(201).send({ ok: true });
  });

  app.post("/api/episodes/:id/characters/:characterId/remove", async (req) => {
    const user = currentUser(req);
    const { id, characterId } = z.object({ id: uuid, characterId: uuid }).parse(req.params);
    await ownedEpisode(user.id, id);
    const [inScene] = await db.select({ s: sceneCharacters.sceneId }).from(sceneCharacters)
      .where(and(eq(sceneCharacters.episodeId, id), eq(sceneCharacters.characterId, characterId))).limit(1);
    if (inScene) throw new HttpError(409, "in_use", "Ce personnage joue dans une scène de l'épisode. Retire-le d'abord de la scène.");
    const res = await db.delete(episodeCharacters)
      .where(and(eq(episodeCharacters.episodeId, id), eq(episodeCharacters.characterId, characterId))).returning();
    if (!res.length) throw notFound("Ce personnage n'est pas dans l'épisode");
    await logActivity(db, req, "episode.cast_remove", { entityType: "episode", entityId: id, meta: { characterId } });
    return { ok: true };
  });
}
