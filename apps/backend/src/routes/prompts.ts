/**
 * Prompt Factory (phase 4.2) : bibliothèque de modèles de prompts versionnés, variables dynamiques,
 * compatibilité modèles, aperçu avec de vraies fiches. Aucune génération n'est lancée ici.
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { and, count, desc, eq, isNull, isNotNull, promptTemplateVersions, promptTemplates, sql } from "@drama/database";
import {
  ALL_PROMPT_CATEGORIES, GENERATION_KINDS, kindOfCategory, promptContextSchema, promptCreateSchema, promptCurrentSchema,
  promptUpdateSchema, promptVersionCreateSchema, variableLabel, type PromptCategory,
} from "@drama/shared";
import type { AppContext } from "../app.js";
import { currentUser, requireUser } from "../lib/auth.js";
import { logActivity } from "../lib/activity.js";
import { HttpError, badRequest } from "../lib/errors.js";
import {
  addTemplateVersion, createTemplate, ownedTemplate, previewTemplate, templateInfo, templateVersion, validatedConflict, versionInfo,
} from "../lib/prompts.js";

const uuid = z.string().uuid();
const idParam = z.object({ id: uuid });
const versionParams = z.object({ id: uuid, versionId: uuid });
const like = (q: string) => "%" + q.replace(/[%_\\]/g, "\\$&") + "%";

export async function promptRoutes(app: FastifyInstance, { db }: AppContext) {
  app.addHook("preHandler", requireUser);
  const log = (req: Parameters<typeof logActivity>[1], action: string, templateId: string, meta: Record<string, unknown> = {}) =>
    logActivity(db, req, `prompt.${action}`, { entityType: "prompt_template", entityId: templateId, meta });

  const withCurrent = async (t: typeof promptTemplates.$inferSelect) => {
    const cur = t.currentVersionId ? await templateVersion(db, t.id, t.currentVersionId) : null;
    const [{ n }] = await db.select({ n: count() }).from(promptTemplateVersions).where(eq(promptTemplateVersions.templateId, t.id)) as [{ n: number }];
    return templateInfo(t, cur, Number(n));
  };

  // ------------------------------------------------------------ bibliothèque

  app.get("/api/prompts", async (req) => {
    const user = currentUser(req);
    const q = z.object({
      q: z.string().trim().max(200).optional(),
      category: z.enum(ALL_PROMPT_CATEGORIES as [PromptCategory, ...PromptCategory[]]).optional(),
      kind: z.enum(GENERATION_KINDS).optional(),
      /** Seulement les modèles dont la version en usage déclare ce modèle compatible. */
      model: z.string().regex(/^[a-z0-9][a-z0-9-]{1,40}\/[a-z0-9][a-z0-9._-]{0,80}$/).optional(),
      archived: z.enum(["true", "false"]).optional(),
    }).parse(req.query);
    const rows = await db.select({ t: promptTemplates, v: promptTemplateVersions }).from(promptTemplates)
      .leftJoin(promptTemplateVersions, eq(promptTemplateVersions.id, promptTemplates.currentVersionId))
      .where(and(
        eq(promptTemplates.ownerId, user.id),
        q.archived === "true" ? isNotNull(promptTemplates.archivedAt) : isNull(promptTemplates.archivedAt),
        q.category ? eq(promptTemplates.category, q.category) : undefined,
        q.kind ? eq(promptTemplates.outputKind, q.kind) : undefined,
        q.q ? sql`(${promptTemplates.name} ilike ${like(q.q)} or ${promptTemplates.description} ilike ${like(q.q)})` : undefined,
        q.model ? sql`${promptTemplateVersions.compatibleModels} ? ${q.model}` : undefined,
      ))
      .orderBy(desc(promptTemplates.updatedAt)).limit(300);
    const counts = rows.length ? await db.select({ id: promptTemplateVersions.templateId, n: count() }).from(promptTemplateVersions)
      .where(sql`${promptTemplateVersions.templateId} in ${rows.map((r) => r.t.id)}`).groupBy(promptTemplateVersions.templateId) : [];
    return { items: rows.map((r) => templateInfo(r.t, r.v, Number(counts.find((c) => c.id === r.t.id)?.n ?? 0))) };
  });

  app.post("/api/prompts", async (req, reply) => {
    const user = currentUser(req);
    const input = promptCreateSchema.parse(req.body);
    const { template, version } = await db.transaction((tx) => createTemplate(tx, user.id, input));
    await log(req, "create", template.id, { category: template.category, version: version.version });
    reply.code(201);
    return { template: templateInfo(template, version, 1) };
  });

  app.get("/api/prompts/:id", async (req) => {
    const user = currentUser(req);
    const { id } = idParam.parse(req.params);
    const t = await ownedTemplate(db, user.id, id, { allowArchived: true });
    const versions = await db.select().from(promptTemplateVersions).where(eq(promptTemplateVersions.templateId, t.id)).orderBy(desc(promptTemplateVersions.version));
    return { template: templateInfo(t, versions.find((v) => v.id === t.currentVersionId) ?? null, versions.length), versions: versions.map(versionInfo) };
  });

  /** Métadonnées seulement (nom, description, catégorie du même type). Le texte passe par une nouvelle version. */
  app.patch("/api/prompts/:id", async (req) => {
    const user = currentUser(req);
    const { id } = idParam.parse(req.params);
    const input = promptUpdateSchema.parse(req.body);
    const t = await ownedTemplate(db, user.id, id);
    if (input.category && kindOfCategory(input.category) !== t.outputKind) {
      throw badRequest("category_kind", "La catégorie doit rester du même type (image, vidéo ou audio) : crée un nouveau modèle sinon");
    }
    const [u] = await db.update(promptTemplates).set({ ...input, updatedAt: new Date() }).where(eq(promptTemplates.id, t.id)).returning();
    await log(req, "update", t.id, { fields: Object.keys(input) });
    return { template: await withCurrent(u!) };
  });

  // ------------------------------------------------------------ versions

  app.post("/api/prompts/:id/versions", async (req, reply) => {
    const user = currentUser(req);
    const { id } = idParam.parse(req.params);
    const input = promptVersionCreateSchema.parse(req.body);
    const v = await db.transaction(async (tx) => {
      const t = await ownedTemplate(tx, user.id, id, { lock: true });
      return addTemplateVersion(tx, t, input, input.confirmReplaceValidated);
    });
    await log(req, "version", id, { version: v.version, replacedValidated: Boolean(input.confirmReplaceValidated) });
    reply.code(201);
    return { version: versionInfo(v), template: await withCurrent(await ownedTemplate(db, user.id, id)) };
  });

  app.post("/api/prompts/:id/current", async (req) => {
    const user = currentUser(req);
    const { id } = idParam.parse(req.params);
    const input = promptCurrentSchema.parse(req.body);
    await db.transaction(async (tx) => {
      const t = await ownedTemplate(tx, user.id, id, { lock: true });
      const target = await templateVersion(tx, t.id, input.versionId);
      if (target.status === "rejected") throw badRequest("rejected_version", "Une version rejetée ne peut pas être mise en usage");
      if (t.currentVersionId && t.currentVersionId !== target.id) {
        const cur = await templateVersion(tx, t.id, t.currentVersionId);
        if (cur.status === "validated" && !input.confirmReplaceValidated) throw validatedConflict();
      }
      await tx.update(promptTemplates).set({ currentVersionId: target.id, updatedAt: new Date() }).where(eq(promptTemplates.id, t.id));
    });
    await log(req, "current", id, { versionId: input.versionId });
    return { template: await withCurrent(await ownedTemplate(db, user.id, id)) };
  });

  for (const action of ["validate", "reject"] as const) {
    app.post(`/api/prompts/:id/versions/:versionId/${action}`, async (req) => {
      const user = currentUser(req);
      const { id, versionId } = versionParams.parse(req.params);
      const t = await ownedTemplate(db, user.id, id);
      await templateVersion(db, t.id, versionId);
      if (action === "reject" && t.currentVersionId === versionId) {
        throw badRequest("current_version", "La version en usage ne peut pas être rejetée : mets d'abord une autre version en usage");
      }
      const [v] = await db.update(promptTemplateVersions)
        .set(action === "validate" ? { status: "validated", validatedAt: new Date() } : { status: "rejected", validatedAt: null })
        .where(and(eq(promptTemplateVersions.id, versionId), eq(promptTemplateVersions.templateId, t.id))).returning();
      await db.update(promptTemplates).set({ updatedAt: new Date() }).where(eq(promptTemplates.id, t.id));
      await log(req, `version_${action}`, t.id, { version: v!.version });
      return { version: versionInfo(v!) };
    });
  }

  // ------------------------------------------------------------ archivage, duplication

  app.post("/api/prompts/:id/archive", async (req) => {
    const user = currentUser(req);
    const { id } = idParam.parse(req.params);
    const t = await ownedTemplate(db, user.id, id);
    if (t.currentVersionId && (await templateVersion(db, t.id, t.currentVersionId)).status === "validated") {
      const { confirm } = z.object({ confirm: z.boolean().optional() }).parse(req.body ?? {});
      if (!confirm) throw validatedConflict("Ce modèle est validé. Confirme pour l'archiver.");
    }
    await db.update(promptTemplates).set({ archivedAt: new Date(), updatedAt: new Date() }).where(eq(promptTemplates.id, t.id));
    await log(req, "archive", t.id);
    return { ok: true };
  });

  app.post("/api/prompts/:id/restore", async (req) => {
    const user = currentUser(req);
    const { id } = idParam.parse(req.params);
    const t = await ownedTemplate(db, user.id, id, { allowArchived: true });
    await db.update(promptTemplates).set({ archivedAt: null, updatedAt: new Date() }).where(eq(promptTemplates.id, t.id));
    await log(req, "restore", t.id);
    return { template: await withCurrent(await ownedTemplate(db, user.id, id)) };
  });

  /** Nouveau modèle (brouillon) à partir de la version en usage : l'original n'est pas touché. */
  app.post("/api/prompts/:id/duplicate", async (req, reply) => {
    const user = currentUser(req);
    const { id } = idParam.parse(req.params);
    const t = await ownedTemplate(db, user.id, id, { allowArchived: true });
    if (!t.currentVersionId) throw new HttpError(409, "no_version", "Ce modèle n'a aucune version");
    const v = await templateVersion(db, t.id, t.currentVersionId);
    const { template, version } = await db.transaction((tx) => createTemplate(tx, user.id, {
      name: `${t.name} (copie)`.slice(0, 200), description: t.description, category: t.category as PromptCategory,
      body: v.body, variables: v.variables as never, params: v.params as never, compatibleModels: v.compatibleModels as string[], note: null,
    }));
    await log(req, "duplicate", template.id, { from: t.id });
    reply.code(201);
    return { template: templateInfo(template, version, 1) };
  });

  // ------------------------------------------------------------ aperçu et rendu final

  /** Aperçu : texte rendu avec de vraies fiches, variables manquantes signalées, références jointes. Rien n'est enregistré. */
  app.post("/api/prompts/:id/preview", async (req) => {
    const user = currentUser(req);
    const { id } = idParam.parse(req.params);
    const ctx = promptContextSchema.parse(req.body ?? {});
    const t = await ownedTemplate(db, user.id, id);
    return { preview: await previewTemplate(db, user.id, t, ctx) };
  });

  /**
   * Rendu final (celui que la phase 4.3 figera dans une demande de génération) :
   * refusé si une variable obligatoire manque (422, liste nommée) ou si la version est rejetée.
   */
  app.post("/api/prompts/:id/render", async (req, reply) => {
    const user = currentUser(req);
    const { id } = idParam.parse(req.params);
    const ctx = promptContextSchema.parse(req.body ?? {});
    const t = await ownedTemplate(db, user.id, id);
    const p = await previewTemplate(db, user.id, t, ctx);
    const version = await templateVersion(db, t.id, p.versionId);
    if (version.status === "rejected") throw badRequest("rejected_version", "Une version rejetée ne peut pas être utilisée");
    if (!p.complete) {
      reply.code(422);
      return {
        error: "missing_variables",
        message: `Variable(s) obligatoire(s) sans valeur : ${p.missing.map((m) => variableLabel(m.name)).join(", ")}`,
        missing: p.missing,
      };
    }
    return { prompt: p.text, versionId: p.versionId, version: p.version, references: p.references, model: p.model, warnings: p.warnings };
  });

}
