/**
 * Prompt Factory (phase 4.2) : versions de modèles, compatibilité avec le catalogue,
 * résolution du contexte (personnage, décor, scène, projet) et rendu.
 *
 * Mêmes règles que les références visuelles (déjà validées) :
 *  - une version VALIDÉE en usage n'est jamais remplacée sans confirmation (409 validated_version) ;
 *  - une version rejetée ne peut pas être mise en usage ; la version en usage ne peut pas être rejetée ;
 *  - archiver un modèle dont la version en usage est validée exige une confirmation.
 * Chaque identifiant fourni (personnage, tenue, décor, scène…) est vérifié : propriétaire + appartenance.
 */
import {
  and, characterExpressions, characterOutfits, eq, environmentCameraAngles, environmentVariants, isNull, max,
  promptTemplateVersions, promptTemplates, providerModels, sql, type Database,
} from "@drama/database";
import {
  ENVIRONMENT_CATEGORY_LABELS, SHOT_TYPE_LABELS, TIME_OF_DAY_LABELS, WEATHER_LABELS, kindOfCategory, parsePromptTemplate,
  renderPrompt, variableLabel, type PromptCategory, type PromptPreviewReference, type PromptPreviewResult, type PromptTemplateInfo,
  type PromptVariableMeta, type PromptVersionInfo, type promptContextSchema, type promptVersionCreateSchema,
} from "@drama/shared";
import type { z } from "zod";
import { HttpError, badRequest, notFound } from "./errors.js";
import { ownedCharacter, ownedEnvironment, ownedProject, ownedScene, ownedShot } from "./ownership.js";
import { loadShots, resolveBible, seriesValues, shotValues } from "./staging.js";

type TemplateRow = typeof promptTemplates.$inferSelect;
type VersionRow = typeof promptTemplateVersions.$inferSelect;
type Tx = Parameters<Parameters<Database["transaction"]>[0]>[0];
type VersionInput = Omit<z.infer<typeof promptVersionCreateSchema>, "confirmReplaceValidated">;
export type PromptContext = z.infer<typeof promptContextSchema>;

export const validatedConflict = (msg = "La version en usage est validée. Confirme pour la remplacer (elle reste dans l'historique).") =>
  new HttpError(409, "validated_version", msg);

// ----------------------------------------------------------------- présentation

export function versionInfo(v: VersionRow): PromptVersionInfo {
  return {
    id: v.id, version: v.version, status: v.status, body: v.body, variables: v.variables as PromptVariableMeta[],
    params: v.params as Record<string, string | number | boolean>, compatibleModels: v.compatibleModels as string[],
    note: v.note, createdAt: v.createdAt.toISOString(), validatedAt: v.validatedAt?.toISOString() ?? null,
  };
}
export function templateInfo(t: TemplateRow, current: VersionRow | null, versionCount: number): PromptTemplateInfo {
  return {
    id: t.id, name: t.name, description: t.description, category: t.category as PromptCategory, outputKind: t.outputKind,
    archivedAt: t.archivedAt?.toISOString() ?? null, createdAt: t.createdAt.toISOString(), updatedAt: t.updatedAt.toISOString(),
    currentVersion: current ? versionInfo(current) : null, versionCount,
  };
}

// ----------------------------------------------------------------- accès

export async function ownedTemplate(db: Database | Tx, userId: string, id: string, opts: { allowArchived?: boolean; lock?: boolean } = {}) {
  const q = db.select().from(promptTemplates).where(and(eq(promptTemplates.id, id), eq(promptTemplates.ownerId, userId))).limit(1);
  const [t] = opts.lock ? await q.for("update") : await q;
  if (!t || (t.archivedAt && !opts.allowArchived)) throw notFound("Modèle de prompt introuvable");
  return t;
}
export async function templateVersion(db: Database | Tx, templateId: string, versionId: string) {
  const [v] = await db.select().from(promptTemplateVersions)
    .where(and(eq(promptTemplateVersions.id, versionId), eq(promptTemplateVersions.templateId, templateId))).limit(1);
  if (!v) throw notFound("Version introuvable");
  return v;
}

// ----------------------------------------------------------------- validation d'une version

/** Analyse le texte, normalise les variables, vérifie les modèles compatibles contre le catalogue. */
export async function checkVersionInput(db: Database | Tx, outputKind: TemplateRow["outputKind"], input: VersionInput) {
  const parsed = parsePromptTemplate(input.body);
  if (parsed.errors.length) {
    throw Object.assign(badRequest("template_syntax", parsed.errors.map((e) => e.message).join(" · ")), { details: parsed.errors });
  }
  const variables: PromptVariableMeta[] = parsed.variables.map((name) => {
    const m = input.variables.find((x) => x.name === name);
    return { name, required: m?.required ?? true, default: m?.default ?? null, description: m?.description ?? null };
  });
  if (input.compatibleModels.length) {
    const rows = await db.select().from(providerModels);
    const problems: string[] = [];
    for (const ref of input.compatibleModels) {
      const [adapterId, modelId] = ref.split("/") as [string, string];
      const m = rows.find((r) => r.adapterId === adapterId && r.modelId === modelId);
      if (!m) problems.push(`${ref} : inconnu du catalogue`);
      else if (!m.available) problems.push(`${ref} : indisponible`);
      else if (m.kind !== outputKind) problems.push(`${ref} : produit du type « ${m.kind} », pas « ${outputKind} »`);
    }
    if (problems.length) throw badRequest("incompatible_model", problems.join(" · "));
  }
  return { body: input.body, variables, params: input.params, compatibleModels: input.compatibleModels, note: input.note ?? null };
}

/** Ajoute une version (numérotation sous verrou) et la met en usage. */
export async function addTemplateVersion(tx: Tx, template: TemplateRow, input: VersionInput, confirmReplaceValidated = false) {
  const checked = await checkVersionInput(tx, template.outputKind, input);
  if (template.currentVersionId) {
    const cur = await templateVersion(tx, template.id, template.currentVersionId);
    if (cur.status === "validated" && !confirmReplaceValidated) throw validatedConflict();
  }
  const [{ n }] = await tx.select({ n: max(promptTemplateVersions.version) }).from(promptTemplateVersions)
    .where(eq(promptTemplateVersions.templateId, template.id)) as [{ n: number | null }];
  const [v] = await tx.insert(promptTemplateVersions).values({ templateId: template.id, version: (n ?? 0) + 1, ...checked }).returning();
  await tx.update(promptTemplates).set({ currentVersionId: v!.id, updatedAt: new Date() }).where(eq(promptTemplates.id, template.id));
  return v!;
}

export async function createTemplate(tx: Tx, ownerId: string, input: { name: string; description?: string | null; category: PromptCategory } & VersionInput) {
  const [t] = await tx.insert(promptTemplates).values({
    ownerId, name: input.name, description: input.description ?? null, category: input.category, outputKind: kindOfCategory(input.category),
  }).returning();
  const v = await addTemplateVersion(tx, t!, input);
  return { template: { ...t!, currentVersionId: v.id }, version: v };
}

// ----------------------------------------------------------------- contexte

const txt = (v: unknown): string | null => {
  if (v === null || v === undefined) return null;
  if (Array.isArray(v)) { const s = v.map((x) => String(x).trim()).filter(Boolean).join(" ; "); return s || null; }
  const s = String(v).trim();
  return s || null;
};
const join = (parts: Array<string | null>, sep = ", ") => { const p = parts.filter((x): x is string => Boolean(x)); return p.length ? p.join(sep) : null; };

interface ResolvedContext {
  values: Record<string, string | null>;
  references: PromptPreviewReference[];
  skippedReferences: number;
  ids: PromptPreviewResult["context"];
  warnings: string[];
}

/** Remplit les variables depuis les fiches du compte. Tout identifiant étranger au compte → 404, sans rien révéler. */
export async function resolveContext(db: Database, userId: string, ctx: PromptContext): Promise<ResolvedContext> {
  const values: Record<string, string | null> = {};
  const warnings: string[] = [];
  let characterId = ctx.characterId ?? null;
  let environmentId = ctx.environmentId ?? null;
  let variantId = ctx.variantId ?? null;
  let angleId = ctx.angleId ?? null;
  let projectId = ctx.projectId ?? null;
  let sceneId = ctx.sceneId ?? null;
  let outfitId = ctx.outfitId ?? null;
  let expressionId = ctx.expressionId ?? null;
  const conflict = (what: string) => badRequest("context_conflict", `${what} ne correspond pas à celui de la scène`);

  // --- plan (phase 4.7) : fixe la scène ; ses personnages, tenues et expressions priment
  const shot = ctx.shotId ? (await loadShots(db, [(await ownedShot(db, userId, ctx.shotId)).shot.id]))[0]! : null;
  if (shot) {
    if (sceneId && sceneId !== shot.sceneId) throw badRequest("context_conflict", "La scène ne correspond pas à celle du plan");
    sceneId = shot.sceneId;
  }

  // --- scène (fixe décor, variante, angle, projet ; fournit les personnages présents)
  let sceneCast: Array<{ id: string; name: string }> = [];
  if (sceneId) {
    const { scene, projectId: sp } = await ownedScene(db, userId, sceneId);
    if (projectId && projectId !== sp) throw conflict("Le projet");
    projectId = sp;
    if (scene.environmentId) { if (environmentId && environmentId !== scene.environmentId) throw conflict("Le décor"); environmentId = scene.environmentId; }
    if (scene.environmentVariantId) { if (variantId && variantId !== scene.environmentVariantId) throw conflict("La variante"); variantId = scene.environmentVariantId; }
    if (scene.cameraAngleId) { if (angleId && angleId !== scene.cameraAngleId) throw conflict("L'angle"); angleId = scene.cameraAngleId; }
    sceneCast = (await db.execute<{ id: string; name: string }>(sql`
      select c.id, c.name from scene_characters sc join characters c on c.id = sc.character_id
      where sc.scene_id = ${scene.id} order by c.name`)).rows;
    if (characterId && !sceneCast.some((c) => c.id === characterId)) throw badRequest("character_not_in_scene", "Ce personnage n'est pas dans la scène");
    if (!shot && !characterId && sceneCast.length === 1) characterId = sceneCast[0]!.id;
    if (!shot && !characterId && sceneCast.length > 1) warnings.push("Plusieurs personnages dans la scène : choisis celui du prompt");
    values["scene.title"] = txt(scene.title);
    values["scene.description"] = txt(scene.description);
    values["scene.characters"] = join(sceneCast.map((c) => c.name));
  }

  if (shot) {
    if (characterId && !shot.characters.some((c) => c.characterId === characterId)) throw badRequest("character_not_in_shot", "Ce personnage n'est pas dans le plan");
    if (!characterId && shot.characters.length === 1) characterId = shot.characters[0]!.characterId;
    if (!characterId && shot.characters.length > 1) warnings.push("Plusieurs personnages dans le plan : choisis celui du prompt");
    const sc = shot.characters.find((c) => c.characterId === characterId);
    if (sc) { outfitId = outfitId ?? sc.outfitId; expressionId = expressionId ?? sc.expressionId; }
    Object.assign(values, shotValues(shot));
  }

  // --- personnage, tenue, expression
  if ((outfitId || expressionId) && !characterId) throw badRequest("context_incomplete", "Une tenue ou une expression demande un personnage");
  if (characterId) {
    const c = await ownedCharacter(db, userId, characterId);
    Object.assign(values, {
      "character.name": txt(c.name), "character.nickname": txt(c.nickname), "character.description": txt(c.description),
      "character.age": txt(c.fictionalAge), "character.personality": txt(c.personality), "character.temperament": txt(c.temperament),
      "character.speech_style": txt(c.speechStyle), "character.accent": txt(c.accent), "character.language": txt(c.language),
      "character.visual_traits": txt(c.visualTraits), "character.identity_prompt": txt(c.identityPrompt),
      "character.never_change": txt(c.neverChange), "character.allowed_variations": txt(c.allowedVariations),
    });
    if (outfitId) {
      const [o] = await db.select().from(characterOutfits)
        .where(and(eq(characterOutfits.id, outfitId), eq(characterOutfits.characterId, c.id), isNull(characterOutfits.archivedAt))).limit(1);
      if (!o) throw notFound("Tenue introuvable");
      values["character.outfit"] = join([o.name, txt(o.description), o.shoes ? `chaussures : ${o.shoes}` : null, o.accessories ? `accessoires : ${o.accessories}` : null]);
    }
    if (expressionId) {
      const [e] = await db.select().from(characterExpressions)
        .where(and(eq(characterExpressions.id, expressionId), eq(characterExpressions.characterId, c.id), isNull(characterExpressions.archivedAt))).limit(1);
      if (!e) throw notFound("Expression introuvable");
      values["character.expression"] = join([e.name, txt(e.description)], " : ");
    }
  }

  // --- décor, variante, angle
  if ((variantId || angleId) && !environmentId) throw badRequest("context_incomplete", "Une variante ou un angle demande un décor");
  if (environmentId) {
    const e = await ownedEnvironment(db, userId, environmentId);
    const palette = (e.palette ?? []).map((p) => (p.label ? `${p.hex} (${p.label})` : p.hex));
    Object.assign(values, {
      "environment.name": txt(e.name), "environment.category": e.category ? ENVIRONMENT_CATEGORY_LABELS[e.category as keyof typeof ENVIRONMENT_CATEGORY_LABELS] ?? null : null,
      "environment.description": txt(e.description), "environment.location": txt(e.location), "environment.palette": join(palette),
      "environment.lighting": txt(e.lighting), "environment.mood": txt(e.mood), "environment.identity_prompt": txt(e.identityPrompt),
      "environment.never_change": txt(e.neverChange), "environment.allowed_variations": txt(e.allowedVariations),
    });
    if (variantId) {
      const [v] = await db.select().from(environmentVariants)
        .where(and(eq(environmentVariants.id, variantId), eq(environmentVariants.environmentId, e.id), isNull(environmentVariants.archivedAt))).limit(1);
      if (!v) throw notFound("Variante introuvable");
      const tod = v.timeOfDay && v.timeOfDay !== "any" ? TIME_OF_DAY_LABELS[v.timeOfDay as keyof typeof TIME_OF_DAY_LABELS] : null;
      const wea = v.weather && v.weather !== "any" ? WEATHER_LABELS[v.weather as keyof typeof WEATHER_LABELS] : null;
      values["environment.time_of_day"] = tod;
      values["environment.weather"] = wea;
      values["environment.variant"] = join([
        v.name, tod ? `moment : ${tod}` : null, wea ? `météo : ${wea}` : null, v.season ? `saison : ${v.season}` : null,
        v.lighting ? `lumière : ${v.lighting}` : null, v.mood ? `ambiance : ${v.mood}` : null, txt(v.promptAddition),
      ]);
    }
    if (angleId) {
      const [a] = await db.select().from(environmentCameraAngles)
        .where(and(eq(environmentCameraAngles.id, angleId), eq(environmentCameraAngles.environmentId, e.id), isNull(environmentCameraAngles.archivedAt))).limit(1);
      if (!a) throw notFound("Angle introuvable");
      Object.assign(values, {
        "camera.angle": txt(a.name), "camera.shot_type": a.shotType && a.shotType !== "other" ? SHOT_TYPE_LABELS[a.shotType as keyof typeof SHOT_TYPE_LABELS] : null,
        "camera.position": txt(a.cameraPosition), "camera.lens": txt(a.lens), "camera.description": txt(a.description),
      });
    }
  }

  // --- projet
  if (projectId) {
    const p = await ownedProject(db, userId, projectId);
    values["project.name"] = txt(p.name);
    values["project.description"] = txt(p.description);
  }

  // --- bible artistique (phase 4.7) : version figée du plan verrouillé, sinon version VALIDÉE en service
  const bible = projectId ? await resolveBible(db, projectId, shot?.lockedArtDirectionVersionId ?? null) : null;
  Object.assign(values, seriesValues(bible));
  if (shot && !bible) warnings.push("Aucune bible artistique validée en service pour cette série");

  // --- références visuelles : prioritaires + celles de la tenue / expression / variante / angle choisis + épinglées sur la scène.
  // Seule la version EN USAGE et VALIDÉE d'une référence est jointe ; les autres sont comptées et signalées.
  type RefRow = { reference_id: string; label: string | null; kind: string; version_id: string; status: string; asset_id: string; asset_version: number; owner: "character" | "environment" | "scene" };
  const rows: RefRow[] = [];
  if (characterId) {
    rows.push(...(await db.execute<RefRow>(sql`
      select r.id as reference_id, r.label, r.kind::text as kind, v.id as version_id, v.status::text as status, av.asset_id, av.version as asset_version, 'character' as owner
      from character_references r join character_reference_versions v on v.id = r.current_version_id join asset_versions av on av.id = v.asset_version_id
      where r.character_id = ${characterId} and r.archived_at is null
        and (r.is_priority or (r.outfit_id is not null and r.outfit_id = ${outfitId}::uuid) or (r.expression_id is not null and r.expression_id = ${expressionId}::uuid))
      order by r.created_at`)).rows);
  }
  if (environmentId) {
    rows.push(...(await db.execute<RefRow>(sql`
      select r.id as reference_id, r.label, r.kind::text as kind, v.id as version_id, v.status::text as status, av.asset_id, av.version as asset_version, 'environment' as owner
      from environment_references r join environment_reference_versions v on v.id = r.current_version_id join asset_versions av on av.id = v.asset_version_id
      where r.environment_id = ${environmentId} and r.archived_at is null
        and (r.is_priority or (r.variant_id is not null and r.variant_id = ${variantId}::uuid) or (r.angle_id is not null and r.angle_id = ${angleId}::uuid))
      order by r.created_at`)).rows);
  }
  if (sceneId) {
    rows.push(...(await db.execute<RefRow>(sql`
      select coalesce(cr.id, er.id) as reference_id, coalesce(cr.label, er.label) as label, coalesce(cr.kind::text, er.kind::text) as kind,
             v.id as version_id, v.status as status, av.asset_id, av.version as asset_version, 'scene' as owner
      from scene_references s
      left join character_references cr on cr.id = s.character_reference_id and cr.archived_at is null
      left join environment_references er on er.id = s.environment_reference_id and er.archived_at is null
      join lateral (
        select id, status::text as status, asset_version_id from character_reference_versions where id = cr.current_version_id
        union all select id, status::text, asset_version_id from environment_reference_versions where id = er.current_version_id
      ) v on true
      join asset_versions av on av.id = v.asset_version_id
      where s.scene_id = ${sceneId}
      order by s.created_at`)).rows);
  }
  const references: PromptPreviewReference[] = [];
  let skipped = 0;
  for (const r of rows) {
    if (references.some((x) => x.referenceId === r.reference_id)) continue;
    if (r.status !== "validated") { skipped++; continue; }
    references.push({ owner: r.owner, referenceId: r.reference_id, label: r.label, kind: r.kind, versionId: r.version_id, assetId: r.asset_id, assetVersion: Number(r.asset_version) });
  }
  if (skipped) warnings.push(`${skipped} référence(s) visuelle(s) sans version validée non jointe(s)`);
  // Références de style de la bible : toujours APRÈS celles d'identité (si le modèle limite le nombre d'images,
  // l'identité des personnages passe en premier). Elles appartiennent à une version validée, donc figée.
  for (const r of bible?.version.references ?? []) {
    references.push({ owner: "series", referenceId: r.id, label: r.note, kind: "style", versionId: bible!.version.id, assetId: r.assetId, assetVersion: r.assetVersion });
  }

  return { values, references, skippedReferences: skipped, ids: { characterId, environmentId, sceneId, shotId: shot?.id ?? null, projectId }, warnings };
}

// ----------------------------------------------------------------- aperçu / rendu

export async function previewTemplate(db: Database, userId: string, template: TemplateRow, ctx: PromptContext): Promise<PromptPreviewResult> {
  const versionId = ctx.versionId ?? template.currentVersionId;
  if (!versionId) throw new HttpError(409, "no_version", "Ce modèle n'a aucune version");
  const version = await templateVersion(db, template.id, versionId);
  const resolved = await resolveContext(db, userId, ctx);
  const warnings = [...resolved.warnings];
  if (version.status === "rejected") warnings.push("Cette version est rejetée");

  // Modèle demandé : il doit être déclaré compatible par CETTE version et disponible dans le catalogue.
  let model: PromptPreviewResult["model"] = null;
  if (ctx.model) {
    if (!(version.compatibleModels as string[]).includes(ctx.model)) {
      throw new HttpError(409, "incompatible_model", "Ce modèle n'est pas déclaré compatible avec cette version du prompt");
    }
    const [adapterId, modelId] = ctx.model.split("/") as [string, string];
    const [m] = await db.select().from(providerModels).where(and(eq(providerModels.adapterId, adapterId), eq(providerModels.modelId, modelId))).limit(1);
    if (!m || !m.available) throw new HttpError(409, "model_unavailable", "Ce modèle n'est plus disponible sur ce serveur");
    const caps = m.capabilities as { inputs?: { imageRefs?: number } };
    const accepts = Number(caps.inputs?.imageRefs ?? 0);
    const sent = Math.min(accepts, resolved.references.length);
    const notSent = resolved.references.length - sent;
    if (notSent > 0) {
      warnings.push(accepts === 0
        ? `Ce modèle n'accepte pas d'image de référence : ${notSent} référence(s) ne seront pas envoyée(s)`
        : `Ce modèle accepte ${accepts} image(s) de référence : ${notSent} ne seront pas envoyée(s)`);
    }
    model = { ref: ctx.model, label: m.label, simulated: m.isSimulated, acceptsImageRefs: accepts, referencesSent: sent, referencesNotSent: notSent };
  }

  const inputs = Object.fromEntries(Object.entries(ctx.inputs).map(([k, v]) => [`input.${k}`, v]));
  const parsed = parsePromptTemplate(version.body);
  const out = renderPrompt(parsed, version.variables as PromptVariableMeta[], { ...resolved.values, ...inputs });
  return {
    versionId: version.id, version: version.version, text: out.text, segments: out.segments,
    missing: out.missing.map((name) => ({ name, label: variableLabel(name) })), complete: out.complete,
    references: resolved.references, model, warnings, context: resolved.ids,
  };
}
