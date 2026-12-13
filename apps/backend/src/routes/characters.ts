/**
 * Character Vault : personnages, références visuelles versionnées (liées à l'Asset Vault),
 * tenues, expressions, voix, liens projets.
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import {
  and, asc, assetVersions, characterExpressions, characterOutfits, characterProjects, characterReferenceVersions,
  characterReferences, characterRevisions, characterVoices, characters, desc, episodeCharacters, episodes,
  eq, inArray, isNull, max, projects, seasons, sql, type Database,
} from "@drama/database";
import {
  characterCreateSchema, characterUpdateSchema, expressionSchema, outfitSchema, referenceCreateSchema,
  referenceCurrentSchema, referenceUpdateSchema, referenceVersionAddSchema, voiceSchema,
} from "@drama/shared";
import type { AppContext } from "../app.js";
import { currentUser, requireUser } from "../lib/auth.js";
import { logActivity } from "../lib/activity.js";
import { HttpError, badRequest, notFound } from "../lib/errors.js";
import { ownedCharacter, ownedProject, resolveAssetVersion } from "../lib/ownership.js";

const uuid = z.string().uuid();
const idParam = z.object({ id: uuid });
const listQuery = z.object({ q: z.string().trim().max(100).optional(), projectId: uuid.optional() });

type Tx = Parameters<Parameters<Database["transaction"]>[0]>[0];

/** Champs d'identité/cohérence enregistrés dans chaque révision. */
const SNAPSHOT_KEYS = [
  "name", "nickname", "description", "fictionalAge", "personality", "temperament", "speechStyle",
  "accent", "language", "visualTraits", "identityPrompt", "neverChange", "allowedVariations",
] as const;
function snapshot(c: Record<string, unknown>) {
  return Object.fromEntries(SNAPSHOT_KEYS.map((k) => [k, c[k] ?? null]));
}

const validatedConflict = () => new HttpError(409, "validated_reference",
  "La version actuelle est validée. Confirme pour la remplacer (elle reste conservée dans l'historique).");

export async function characterRoutes(app: FastifyInstance, { db }: AppContext) {
  app.addHook("preHandler", requireUser);

  // ---------------------------------------------------------------- personnages

  app.get("/api/characters", async (req) => {
    const user = currentUser(req);
    const q = listQuery.parse(req.query);
    const conds = [eq(characters.ownerId, user.id), isNull(characters.archivedAt)];
    if (q.q) conds.push(sql`(${characters.name} ILIKE ${"%" + q.q.replace(/[%_\\]/g, "\\$&") + "%"} OR ${characters.nickname} ILIKE ${"%" + q.q.replace(/[%_\\]/g, "\\$&") + "%"})`);
    if (q.projectId) conds.push(sql`exists (select 1 from character_projects cp where cp.character_id = ${characters.id} and cp.project_id = ${q.projectId})`);
    const rows = await db.select({
      id: characters.id, name: characters.name, nickname: characters.nickname, updatedAt: characters.updatedAt,
      projectCount: sql<number>`(select count(*) from character_projects cp where cp.character_id = "characters"."id")`.mapWith(Number),
      portrait: sql<{ assetId: string; version: number } | null>`(
        select json_build_object('assetId', av.asset_id, 'version', av.version)
        from character_references r
        join character_reference_versions rv on rv.id = r.current_version_id
        join asset_versions av on av.id = rv.asset_version_id
        where r.character_id = "characters"."id" and r.kind = 'portrait' and r.archived_at is null
        order by r.is_priority desc, r.created_at asc limit 1)`,
    }).from(characters).where(and(...conds)).orderBy(asc(characters.name)).limit(500);
    return { items: rows };
  });

  app.post("/api/characters", async (req, reply) => {
    const user = currentUser(req);
    const input = characterCreateSchema.parse(req.body);
    const created = await db.transaction(async (tx) => {
      const [c] = await tx.insert(characters).values({ ...input, ownerId: user.id }).returning();
      await tx.insert(characterRevisions).values({ characterId: c!.id, revision: 1, snapshot: snapshot(c!), createdBy: user.id });
      return c!;
    });
    await logActivity(db, req, "character.create", { entityType: "character", entityId: created.id, meta: { name: created.name } });
    return reply.code(201).send({ character: created });
  });

  app.get("/api/characters/:id", async (req) => {
    const user = currentUser(req);
    const { id } = idParam.parse(req.params);
    const character = await ownedCharacter(db, user.id, id, { allowArchived: true });
    return loadCharacterDetail(db, character);
  });

  /** Modification : chaque changement crée une nouvelle révision (historique complet). */
  app.patch("/api/characters/:id", async (req) => {
    const user = currentUser(req);
    const { id } = idParam.parse(req.params);
    const patch = characterUpdateSchema.parse(req.body);
    await ownedCharacter(db, user.id, id);
    const updated = await db.transaction(async (tx) => {
      const [c] = await tx.update(characters)
        .set({ ...patch, revision: sql`${characters.revision} + 1` })
        .where(eq(characters.id, id)).returning();
      await tx.insert(characterRevisions).values({ characterId: id, revision: c!.revision, snapshot: snapshot(c!), createdBy: user.id });
      return c!;
    });
    await logActivity(db, req, "character.update", { entityType: "character", entityId: id, meta: { fields: Object.keys(patch), revision: updated.revision } });
    return { character: updated };
  });

  app.get("/api/characters/:id/revisions", async (req) => {
    const user = currentUser(req);
    const { id } = idParam.parse(req.params);
    await ownedCharacter(db, user.id, id, { allowArchived: true });
    const items = await db.select().from(characterRevisions).where(eq(characterRevisions.characterId, id)).orderBy(desc(characterRevisions.revision));
    return { items };
  });

  app.post("/api/characters/:id/archive", async (req) => {
    const user = currentUser(req);
    const { id } = idParam.parse(req.params);
    await ownedCharacter(db, user.id, id);
    await db.update(characters).set({ archivedAt: new Date() }).where(eq(characters.id, id));
    await logActivity(db, req, "character.archive", { entityType: "character", entityId: id });
    return { ok: true };
  });

  app.post("/api/characters/:id/restore", async (req) => {
    const user = currentUser(req);
    const { id } = idParam.parse(req.params);
    await ownedCharacter(db, user.id, id, { allowArchived: true });
    await db.update(characters).set({ archivedAt: null }).where(eq(characters.id, id));
    await logActivity(db, req, "character.restore", { entityType: "character", entityId: id });
    return { ok: true };
  });

  // ---------------------------------------------------------------- projets

  app.post("/api/characters/:id/projects", async (req, reply) => {
    const user = currentUser(req);
    const { id } = idParam.parse(req.params);
    const { projectId } = z.object({ projectId: uuid }).parse(req.body);
    await ownedCharacter(db, user.id, id);
    await ownedProject(db, user.id, projectId);
    await db.insert(characterProjects).values({ characterId: id, projectId }).onConflictDoNothing();
    await logActivity(db, req, "character.project_link", { entityType: "character", entityId: id, meta: { projectId } });
    return reply.code(201).send({ ok: true });
  });

  app.post("/api/characters/:id/projects/:projectId/remove", async (req) => {
    const user = currentUser(req);
    const { id, projectId } = z.object({ id: uuid, projectId: uuid }).parse(req.params);
    await ownedCharacter(db, user.id, id);
    // Refus si le personnage joue encore dans un épisode de ce projet.
    const used = await db.select({ e: episodes.id }).from(episodeCharacters)
      .innerJoin(episodes, eq(episodes.id, episodeCharacters.episodeId))
      .innerJoin(seasons, eq(seasons.id, episodes.seasonId))
      .where(and(eq(episodeCharacters.characterId, id), eq(seasons.projectId, projectId))).limit(1);
    if (used.length) throw new HttpError(409, "in_use", "Ce personnage est utilisé dans un épisode de ce projet. Retire-le d'abord de l'épisode.");
    const res = await db.delete(characterProjects)
      .where(and(eq(characterProjects.characterId, id), eq(characterProjects.projectId, projectId))).returning();
    if (!res.length) throw notFound("Lien introuvable");
    await logActivity(db, req, "character.project_unlink", { entityType: "character", entityId: id, meta: { projectId } });
    return { ok: true };
  });

  // ---------------------------------------------------------------- tenues & expressions

  for (const [path, table, schema, label] of [
    ["outfits", characterOutfits, outfitSchema, "outfit"],
    ["expressions", characterExpressions, expressionSchema, "expression"],
  ] as const) {
    app.post(`/api/characters/:id/${path}`, async (req, reply) => {
      const user = currentUser(req);
      const { id } = idParam.parse(req.params);
      const input = schema.parse(req.body);
      await ownedCharacter(db, user.id, id);
      const [row] = await db.insert(table).values({ ...input, characterId: id }).returning();
      await logActivity(db, req, `character.${label}_create`, { entityType: "character", entityId: id, meta: { name: input.name } });
      return reply.code(201).send({ item: row });
    });

    app.patch(`/api/characters/:id/${path}/:itemId`, async (req) => {
      const user = currentUser(req);
      const { id, itemId } = z.object({ id: uuid, itemId: uuid }).parse(req.params);
      const input = schema.partial().parse(req.body);
      await ownedCharacter(db, user.id, id);
      const [row] = await db.update(table).set(input)
        .where(and(eq(table.id, itemId), eq(table.characterId, id), isNull(table.archivedAt))).returning();
      if (!row) throw notFound();
      await logActivity(db, req, `character.${label}_update`, { entityType: "character", entityId: id });
      return { item: row };
    });

    app.post(`/api/characters/:id/${path}/:itemId/archive`, async (req) => {
      const user = currentUser(req);
      const { id, itemId } = z.object({ id: uuid, itemId: uuid }).parse(req.params);
      await ownedCharacter(db, user.id, id);
      const [row] = await db.update(table).set({ archivedAt: new Date() })
        .where(and(eq(table.id, itemId), eq(table.characterId, id), isNull(table.archivedAt))).returning();
      if (!row) throw notFound();
      await logActivity(db, req, `character.${label}_archive`, { entityType: "character", entityId: id });
      return { ok: true };
    });
  }

  // ---------------------------------------------------------------- références visuelles

  async function ownedReference(userId: string, referenceId: string) {
    const [r] = await db.select({ ref: characterReferences, ownerId: characters.ownerId })
      .from(characterReferences).innerJoin(characters, eq(characters.id, characterReferences.characterId))
      .where(eq(characterReferences.id, referenceId)).limit(1);
    if (!r || r.ownerId !== userId || r.ref.archivedAt) throw notFound("Référence introuvable");
    return r.ref;
  }

  async function currentStatus(tx: Tx | Database, versionId: string | null) {
    if (!versionId) return null;
    const [v] = await tx.select({ status: characterReferenceVersions.status }).from(characterReferenceVersions)
      .where(eq(characterReferenceVersions.id, versionId)).limit(1);
    return v?.status ?? null;
  }

  app.post("/api/characters/:id/references", async (req, reply) => {
    const user = currentUser(req);
    const { id } = idParam.parse(req.params);
    const input = referenceCreateSchema.parse(req.body);
    await ownedCharacter(db, user.id, id);

    if (input.kind === "outfit") {
      if (!input.outfitId || input.expressionId) throw badRequest("bad_parent", "Une référence de tenue doit indiquer la tenue");
      const [o] = await db.select().from(characterOutfits).where(and(eq(characterOutfits.id, input.outfitId), eq(characterOutfits.characterId, id), isNull(characterOutfits.archivedAt))).limit(1);
      if (!o) throw notFound("Tenue introuvable");
    } else if (input.kind === "expression") {
      if (!input.expressionId || input.outfitId) throw badRequest("bad_parent", "Une référence d'expression doit indiquer l'expression");
      const [e] = await db.select().from(characterExpressions).where(and(eq(characterExpressions.id, input.expressionId), eq(characterExpressions.characterId, id), isNull(characterExpressions.archivedAt))).limit(1);
      if (!e) throw notFound("Expression introuvable");
    } else if (input.outfitId || input.expressionId) {
      throw badRequest("bad_parent", "Ce type de référence ne se rattache ni à une tenue ni à une expression");
    }

    const av = await resolveAssetVersion(db, user.id, input.assetId, "image", input.assetVersion);
    const result = await db.transaction(async (tx) => {
      const [ref] = await tx.insert(characterReferences).values({
        characterId: id, kind: input.kind, label: input.label ?? null, isPriority: input.isPriority ?? false,
        outfitId: input.outfitId ?? null, expressionId: input.expressionId ?? null,
      }).returning();
      const [v] = await tx.insert(characterReferenceVersions).values({ referenceId: ref!.id, version: 1, assetVersionId: av.id }).returning();
      await tx.update(characterReferences).set({ currentVersionId: v!.id }).where(eq(characterReferences.id, ref!.id));
      return { reference: { ...ref!, currentVersionId: v!.id }, version: v! };
    });
    await logActivity(db, req, "character.reference_create", { entityType: "character", entityId: id, meta: { kind: input.kind, assetId: input.assetId } });
    return reply.code(201).send(result);
  });

  app.patch("/api/references/:id", async (req) => {
    const user = currentUser(req);
    const { id } = idParam.parse(req.params);
    const input = referenceUpdateSchema.parse(req.body);
    await ownedReference(user.id, id);
    const [r] = await db.update(characterReferences).set(input).where(eq(characterReferences.id, id)).returning();
    return { reference: r };
  });

  /** Nouvelle version d'une référence. Si la version actuelle est validée : confirmation obligatoire. */
  app.post("/api/references/:id/versions", async (req, reply) => {
    const user = currentUser(req);
    const { id } = idParam.parse(req.params);
    const input = referenceVersionAddSchema.parse(req.body);
    const ref = await ownedReference(user.id, id);
    const av = await resolveAssetVersion(db, user.id, input.assetId, "image", input.assetVersion);

    const v = await db.transaction(async (tx) => {
      // Verrou de la ligne : deux ajouts simultanés ne peuvent pas obtenir le même numéro.
      await tx.execute(sql`select 1 from character_references where id = ${id} for update`);
      if ((await currentStatus(tx, ref.currentVersionId)) === "validated" && !input.confirmReplaceValidated) throw validatedConflict();
      const [m] = await tx.select({ n: max(characterReferenceVersions.version) }).from(characterReferenceVersions).where(eq(characterReferenceVersions.referenceId, id));
      const [nv] = await tx.insert(characterReferenceVersions).values({
        referenceId: id, version: (m?.n ?? 0) + 1, assetVersionId: av.id, note: input.note ?? null,
      }).returning();
      await tx.update(characterReferences).set({ currentVersionId: nv!.id }).where(eq(characterReferences.id, id));
      return nv!;
    });
    await logActivity(db, req, "character.reference_version", { entityType: "character", entityId: ref.characterId, meta: { referenceId: id, version: v.version, replacedValidated: Boolean(input.confirmReplaceValidated) } });
    return reply.code(201).send({ version: v });
  });

  /** Choisir la version utilisée (ex. revenir à une ancienne). Même règle de confirmation. */
  app.post("/api/references/:id/current", async (req) => {
    const user = currentUser(req);
    const { id } = idParam.parse(req.params);
    const input = referenceCurrentSchema.parse(req.body);
    const ref = await ownedReference(user.id, id);
    const [target] = await db.select().from(characterReferenceVersions)
      .where(and(eq(characterReferenceVersions.id, input.versionId), eq(characterReferenceVersions.referenceId, id))).limit(1);
    if (!target) throw notFound("Version introuvable");
    if (target.status === "rejected") throw badRequest("rejected_version", "Une version rejetée ne peut pas être utilisée");
    if (target.id === ref.currentVersionId) return { ok: true };
    if ((await currentStatus(db, ref.currentVersionId)) === "validated" && !input.confirmReplaceValidated) throw validatedConflict();
    await db.update(characterReferences).set({ currentVersionId: target.id }).where(eq(characterReferences.id, id));
    await logActivity(db, req, "character.reference_current", { entityType: "character", entityId: ref.characterId, meta: { referenceId: id, version: target.version } });
    return { ok: true };
  });

  for (const action of ["validate", "reject"] as const) {
    app.post(`/api/references/:id/versions/:versionId/${action}`, async (req) => {
      const user = currentUser(req);
      const { id, versionId } = z.object({ id: uuid, versionId: uuid }).parse(req.params);
      const ref = await ownedReference(user.id, id);
      if (action === "reject" && ref.currentVersionId === versionId) {
        throw badRequest("current_version", "C'est la version utilisée : choisis d'abord une autre version");
      }
      const [v] = await db.update(characterReferenceVersions)
        .set(action === "validate" ? { status: "validated", validatedAt: new Date() } : { status: "rejected", validatedAt: null })
        .where(and(eq(characterReferenceVersions.id, versionId), eq(characterReferenceVersions.referenceId, id))).returning();
      if (!v) throw notFound("Version introuvable");
      await logActivity(db, req, `character.reference_${action}`, { entityType: "character", entityId: ref.characterId, meta: { referenceId: id, version: v.version } });
      return { version: v };
    });
  }

  app.post("/api/references/:id/archive", async (req) => {
    const user = currentUser(req);
    const { id } = idParam.parse(req.params);
    const ref = await ownedReference(user.id, id);
    if ((await currentStatus(db, ref.currentVersionId)) === "validated") {
      const { confirm } = z.object({ confirm: z.boolean().optional() }).parse(req.body ?? {});
      if (!confirm) throw new HttpError(409, "validated_reference", "Cette référence est validée. Confirme pour l'archiver.");
    }
    await db.update(characterReferences).set({ archivedAt: new Date() }).where(eq(characterReferences.id, id));
    await logActivity(db, req, "character.reference_archive", { entityType: "character", entityId: ref.characterId, meta: { referenceId: id } });
    return { ok: true };
  });

  // ---------------------------------------------------------------- voix

  async function voiceValues(userId: string, input: Partial<z.infer<typeof voiceSchema>>) {
    if (input.isCloned && !input.consentConfirmed) {
      throw badRequest("consent_required", "Voix clonée : confirme que tu as l'autorisation de la personne dont c'est la voix");
    }
    const { sampleAssetId, ...rest } = input;
    const values: Record<string, unknown> = { ...rest };
    if (sampleAssetId !== undefined) {
      values.sampleAssetVersionId = sampleAssetId ? (await resolveAssetVersion(db, userId, sampleAssetId, "audio")).id : null;
    }
    return values;
  }

  app.post("/api/characters/:id/voices", async (req, reply) => {
    const user = currentUser(req);
    const { id } = idParam.parse(req.params);
    const input = voiceSchema.parse(req.body);
    await ownedCharacter(db, user.id, id);
    const values = await voiceValues(user.id, input);
    const row = await db.transaction(async (tx) => {
      if (input.isPrimary) await tx.update(characterVoices).set({ isPrimary: false }).where(eq(characterVoices.characterId, id));
      const [v] = await tx.insert(characterVoices).values({ ...(values as typeof characterVoices.$inferInsert), characterId: id }).returning();
      return v!;
    });
    await logActivity(db, req, "character.voice_create", { entityType: "character", entityId: id, meta: { name: input.name } });
    return reply.code(201).send({ item: row });
  });

  app.patch("/api/characters/:id/voices/:itemId", async (req) => {
    const user = currentUser(req);
    const { id, itemId } = z.object({ id: uuid, itemId: uuid }).parse(req.params);
    const input = voiceSchema.partial().parse(req.body);
    await ownedCharacter(db, user.id, id);
    const [existing] = await db.select().from(characterVoices)
      .where(and(eq(characterVoices.id, itemId), eq(characterVoices.characterId, id), isNull(characterVoices.archivedAt))).limit(1);
    if (!existing) throw notFound("Voix introuvable");
    const merged = { isCloned: input.isCloned ?? existing.isCloned, consentConfirmed: input.consentConfirmed ?? existing.consentConfirmed };
    const values = await voiceValues(user.id, { ...input, ...merged });
    const row = await db.transaction(async (tx) => {
      if (input.isPrimary) await tx.update(characterVoices).set({ isPrimary: false }).where(eq(characterVoices.characterId, id));
      const [v] = await tx.update(characterVoices).set(values).where(eq(characterVoices.id, itemId)).returning();
      return v!;
    });
    await logActivity(db, req, "character.voice_update", { entityType: "character", entityId: id });
    return { item: row };
  });

  app.post("/api/characters/:id/voices/:itemId/archive", async (req) => {
    const user = currentUser(req);
    const { id, itemId } = z.object({ id: uuid, itemId: uuid }).parse(req.params);
    await ownedCharacter(db, user.id, id);
    const [row] = await db.update(characterVoices).set({ archivedAt: new Date(), isPrimary: false })
      .where(and(eq(characterVoices.id, itemId), eq(characterVoices.characterId, id), isNull(characterVoices.archivedAt))).returning();
    if (!row) throw notFound("Voix introuvable");
    await logActivity(db, req, "character.voice_archive", { entityType: "character", entityId: id });
    return { ok: true };
  });
}

/** Fiche complète d'un personnage, prête pour l'affichage. */
async function loadCharacterDetail(db: Database, character: typeof characters.$inferSelect) {
  const id = character.id;
  const [projectRows, refs, outfits, expressions, voices, episodeRows] = await Promise.all([
    db.select({ id: projects.id, name: projects.name, archivedAt: projects.archivedAt })
      .from(characterProjects).innerJoin(projects, eq(projects.id, characterProjects.projectId))
      .where(eq(characterProjects.characterId, id)).orderBy(asc(projects.name)),
    db.select().from(characterReferences)
      .where(and(eq(characterReferences.characterId, id), isNull(characterReferences.archivedAt)))
      .orderBy(asc(characterReferences.createdAt)),
    db.select().from(characterOutfits).where(and(eq(characterOutfits.characterId, id), isNull(characterOutfits.archivedAt))).orderBy(asc(characterOutfits.createdAt)),
    db.select().from(characterExpressions).where(and(eq(characterExpressions.characterId, id), isNull(characterExpressions.archivedAt))).orderBy(asc(characterExpressions.createdAt)),
    db.select({ voice: characterVoices, sampleAssetId: assetVersions.assetId, sampleVersion: assetVersions.version })
      .from(characterVoices).leftJoin(assetVersions, eq(assetVersions.id, characterVoices.sampleAssetVersionId))
      .where(and(eq(characterVoices.characterId, id), isNull(characterVoices.archivedAt))).orderBy(desc(characterVoices.isPrimary), asc(characterVoices.createdAt)),
    db.select({
      id: episodes.id, number: episodes.number, title: episodes.title, role: episodeCharacters.role,
      seasonNumber: seasons.number, projectId: projects.id, projectName: projects.name,
    }).from(episodeCharacters)
      .innerJoin(episodes, eq(episodes.id, episodeCharacters.episodeId))
      .innerJoin(seasons, eq(seasons.id, episodes.seasonId))
      .innerJoin(projects, eq(projects.id, seasons.projectId))
      .where(and(eq(episodeCharacters.characterId, id), isNull(episodes.archivedAt)))
      .orderBy(asc(projects.name), asc(seasons.number), asc(episodes.number)),
  ]);

  const versions = refs.length
    ? await db.select({
        id: characterReferenceVersions.id, referenceId: characterReferenceVersions.referenceId,
        version: characterReferenceVersions.version, status: characterReferenceVersions.status,
        note: characterReferenceVersions.note, createdAt: characterReferenceVersions.createdAt,
        validatedAt: characterReferenceVersions.validatedAt,
        assetId: assetVersions.assetId, assetVersion: assetVersions.version,
        width: assetVersions.width, height: assetVersions.height,
      }).from(characterReferenceVersions)
        .innerJoin(assetVersions, eq(assetVersions.id, characterReferenceVersions.assetVersionId))
        .where(inArray(characterReferenceVersions.referenceId, refs.map((r) => r.id)))
        .orderBy(desc(characterReferenceVersions.version))
    : [];

  return {
    character,
    projects: projectRows,
    references: refs.map((r) => {
      const vs = versions.filter((v) => v.referenceId === r.id);
      return { ...r, current: vs.find((v) => v.id === r.currentVersionId) ?? null, versions: vs };
    }),
    outfits,
    expressions,
    voices: voices.map((v) => ({ ...v.voice, sample: v.sampleAssetId ? { assetId: v.sampleAssetId, version: v.sampleVersion } : null })),
    episodes: episodeRows,
  };
}
