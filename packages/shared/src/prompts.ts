/**
 * Prompt Factory (phase 4.2) — partagé entre le serveur et l'interface.
 * Syntaxe : {{ chemin }} — uniquement du remplacement de texte, sans condition ni boucle ni code.
 * Rendu en UNE passe : une valeur qui contient « {{…}} » est insérée telle quelle, jamais réinterprétée.
 */
import { z } from "zod";
import type { GenerationKind } from "./index.js";

// ----------------------------------------------------------------- catégories

export const PROMPT_CATEGORIES = {
  image: ["portrait", "full_body", "expression", "outfit", "environment", "object", "poster", "cinematic_shot"],
  video: ["character_animation", "camera_move", "dialogue_scene", "walk", "run", "reaction", "interaction", "transition", "ambience_shot"],
  voice: ["voice", "dialogue", "ambience", "sound_effect", "music", "narration"],
} as const satisfies Record<GenerationKind, readonly string[]>;
export type PromptCategory = (typeof PROMPT_CATEGORIES)[keyof typeof PROMPT_CATEGORIES][number];
export const ALL_PROMPT_CATEGORIES = Object.values(PROMPT_CATEGORIES).flat() as PromptCategory[];
export const PROMPT_KIND_LABELS: Record<GenerationKind, string> = { image: "Image", video: "Vidéo", voice: "Audio" };
export const PROMPT_CATEGORY_LABELS: Record<PromptCategory, string> = {
  portrait: "Portrait", full_body: "Personnage entier", expression: "Expression", outfit: "Tenue", environment: "Décor",
  object: "Objet", poster: "Affiche", cinematic_shot: "Plan cinématographique",
  character_animation: "Animation de personnage", camera_move: "Mouvement de caméra", dialogue_scene: "Dialogue (vidéo)",
  walk: "Marche", run: "Course", reaction: "Réaction", interaction: "Interaction", transition: "Transition", ambience_shot: "Plan d'ambiance",
  voice: "Voix", dialogue: "Dialogue (audio)", ambience: "Ambiance", sound_effect: "Bruitage", music: "Musique", narration: "Narration",
};
export function kindOfCategory(c: PromptCategory): GenerationKind {
  return (Object.keys(PROMPT_CATEGORIES) as GenerationKind[]).find((k) => (PROMPT_CATEGORIES[k] as readonly string[]).includes(c))!;
}

// ----------------------------------------------------------------- variables disponibles

/** Variables remplies automatiquement depuis les fiches enregistrées. `input.<nom>` = saisie libre au lancement. */
export const PROMPT_VARIABLES = [
  { name: "character.name", label: "Nom du personnage", group: "Personnage" },
  { name: "character.nickname", label: "Surnom", group: "Personnage" },
  { name: "character.description", label: "Description", group: "Personnage" },
  { name: "character.age", label: "Âge fictif", group: "Personnage" },
  { name: "character.personality", label: "Personnalité", group: "Personnage" },
  { name: "character.temperament", label: "Caractère", group: "Personnage" },
  { name: "character.speech_style", label: "Manière de parler", group: "Personnage" },
  { name: "character.accent", label: "Accent", group: "Personnage" },
  { name: "character.language", label: "Langue", group: "Personnage" },
  { name: "character.visual_traits", label: "Particularités visuelles", group: "Personnage" },
  { name: "character.identity_prompt", label: "Prompt d'identité permanent", group: "Personnage" },
  { name: "character.never_change", label: "Éléments à ne jamais modifier", group: "Personnage" },
  { name: "character.allowed_variations", label: "Variantes autorisées", group: "Personnage" },
  { name: "character.outfit", label: "Tenue choisie", group: "Personnage" },
  { name: "character.expression", label: "Expression choisie", group: "Personnage" },
  { name: "environment.name", label: "Nom du décor", group: "Décor" },
  { name: "environment.category", label: "Type de lieu", group: "Décor" },
  { name: "environment.description", label: "Description", group: "Décor" },
  { name: "environment.location", label: "Lieu", group: "Décor" },
  { name: "environment.palette", label: "Palette de couleurs", group: "Décor" },
  { name: "environment.lighting", label: "Éclairage", group: "Décor" },
  { name: "environment.mood", label: "Ambiance", group: "Décor" },
  { name: "environment.identity_prompt", label: "Prompt d'identité du décor", group: "Décor" },
  { name: "environment.never_change", label: "Éléments à ne jamais modifier", group: "Décor" },
  { name: "environment.allowed_variations", label: "Variantes autorisées", group: "Décor" },
  { name: "environment.variant", label: "Variante (heure, météo, lumière…)", group: "Décor" },
  { name: "environment.time_of_day", label: "Moment de la journée", group: "Décor" },
  { name: "environment.weather", label: "Météo", group: "Décor" },
  { name: "camera.angle", label: "Angle de caméra", group: "Caméra" },
  { name: "camera.shot_type", label: "Type de plan", group: "Caméra" },
  { name: "camera.position", label: "Position de la caméra", group: "Caméra" },
  { name: "camera.lens", label: "Objectif", group: "Caméra" },
  { name: "camera.description", label: "Description de l'angle", group: "Caméra" },
  { name: "scene.title", label: "Titre de la scène", group: "Scène" },
  { name: "scene.description", label: "Description / action de la scène", group: "Scène" },
  { name: "scene.characters", label: "Personnages présents", group: "Scène" },
  { name: "shot.title", label: "Titre du plan", group: "Plan" },
  { name: "shot.description", label: "Description du plan", group: "Plan" },
  { name: "shot.size", label: "Valeur de plan", group: "Plan" },
  { name: "shot.camera_movement", label: "Mouvement de caméra", group: "Plan" },
  { name: "shot.camera_height", label: "Hauteur de caméra", group: "Plan" },
  { name: "shot.duration", label: "Durée du plan", group: "Plan" },
  { name: "shot.characters", label: "Personnages du plan (position, tenue, expression)", group: "Plan" },
  { name: "shot.action", label: "Déroulé du jeu (actions, regards, réactions, gestes…)", group: "Plan" },
  { name: "shot.dialogue", label: "Répliques du plan", group: "Plan" },
  { name: "shot.continuity", label: "Continuité (accessoires, marques, heure, météo)", group: "Plan" },
  { name: "series.style", label: "Prompt de style de la série", group: "Bible artistique" },
  { name: "series.style_family", label: "Famille de style", group: "Bible artistique" },
  { name: "series.rendering", label: "Rendu et matières", group: "Bible artistique" },
  { name: "series.palette", label: "Palette", group: "Bible artistique" },
  { name: "series.lighting", label: "Lumière", group: "Bible artistique" },
  { name: "series.camera_language", label: "Langage de caméra", group: "Bible artistique" },
  { name: "series.character_design", label: "Design des personnages", group: "Bible artistique" },
  { name: "series.environment_design", label: "Design des décors", group: "Bible artistique" },
  { name: "series.forbidden", label: "Interdits de la série", group: "Bible artistique" },
  { name: "series.aspect_ratio", label: "Format d'image", group: "Bible artistique" },
  { name: "project.name", label: "Nom du projet", group: "Projet" },
  { name: "project.description", label: "Description du projet", group: "Projet" },
] as const;
export type SourceVariable = (typeof PROMPT_VARIABLES)[number]["name"];
const SOURCE_NAMES: ReadonlySet<string> = new Set(PROMPT_VARIABLES.map((v) => v.name));
export const INPUT_VARIABLE_RE = /^input\.[a-z][a-z0-9_]{0,39}$/;
export function isKnownVariable(name: string): boolean { return SOURCE_NAMES.has(name) || INPUT_VARIABLE_RE.test(name); }
export function variableLabel(name: string): string {
  return PROMPT_VARIABLES.find((v) => v.name === name)?.label ?? (name.startsWith("input.") ? `Saisie : ${name.slice(6)}` : name);
}

// ----------------------------------------------------------------- analyse

export type PromptToken = { type: "text"; text: string } | { type: "var"; name: string };
export interface PromptParseError { index: number; message: string }
export interface ParsedPrompt { tokens: PromptToken[]; variables: string[]; errors: PromptParseError[] }

export const PROMPT_BODY_MAX = 20_000;

export function parsePromptTemplate(body: string): ParsedPrompt {
  const tokens: PromptToken[] = [];
  const errors: PromptParseError[] = [];
  const seen: string[] = [];
  let i = 0;
  while (i < body.length) {
    const open = body.indexOf("{{", i);
    const stray = body.indexOf("}}", i);
    if (stray !== -1 && (open === -1 || stray < open)) { errors.push({ index: stray, message: "« }} » sans « {{ » correspondant" }); }
    if (open === -1) { tokens.push({ type: "text", text: body.slice(i) }); break; }
    if (open > i) tokens.push({ type: "text", text: body.slice(i, open) });
    const close = body.indexOf("}}", open + 2);
    const nextOpen = body.indexOf("{{", open + 2);
    if (close === -1 || (nextOpen !== -1 && nextOpen < close)) {
      errors.push({ index: open, message: "« {{ » sans « }} » correspondant" });
      tokens.push({ type: "text", text: body.slice(open, nextOpen === -1 ? body.length : nextOpen) });
      i = nextOpen === -1 ? body.length : nextOpen;
      continue;
    }
    const name = body.slice(open + 2, close).trim();
    if (!/^[a-z][a-z0-9_]*\.[a-z][a-z0-9_]*$/.test(name)) errors.push({ index: open, message: `Nom de variable invalide : « ${name.slice(0, 60)} »` });
    else if (!isKnownVariable(name)) errors.push({ index: open, message: `Variable inconnue : « ${name} »` });
    tokens.push({ type: "var", name });
    if (!seen.includes(name)) seen.push(name);
    i = close + 2;
  }
  // Les erreurs « }} orphelin » peuvent être vues deux fois selon le chemin : on dédoublonne.
  const uniq = errors.filter((e, k) => errors.findIndex((x) => x.index === e.index && x.message === e.message) === k);
  return { tokens, variables: seen, errors: uniq };
}

// ----------------------------------------------------------------- rendu

export interface PromptVariableMeta { name: string; required: boolean; default: string | null; description: string | null }
export type RenderSegment = { type: "text"; text: string } | { type: "var"; name: string; value: string | null; source: "context" | "input" | "default" | "missing" | "optional_empty" };
export interface RenderResult { text: string; segments: RenderSegment[]; missing: string[]; complete: boolean }

/**
 * Remplace les variables par leurs valeurs (contexte, puis saisie, puis valeur par défaut).
 * Une variable obligatoire sans valeur est signalée « missing » et apparaît comme ⟦nom⟧ dans le texte d'aperçu.
 */
export function renderPrompt(parsed: ParsedPrompt, meta: PromptVariableMeta[], values: Record<string, string | null | undefined>): RenderResult {
  const segments: RenderSegment[] = [];
  const missing: string[] = [];
  let text = "";
  for (const t of parsed.tokens) {
    if (t.type === "text") { segments.push(t); text += t.text; continue; }
    const m = meta.find((x) => x.name === t.name) ?? { name: t.name, required: true, default: null, description: null };
    const raw = values[t.name];
    const v = typeof raw === "string" && raw.trim() !== "" ? raw : null;
    if (v !== null) { segments.push({ type: "var", name: t.name, value: v, source: t.name.startsWith("input.") ? "input" : "context" }); text += v; continue; }
    if (m.default) { segments.push({ type: "var", name: t.name, value: m.default, source: "default" }); text += m.default; continue; }
    if (!m.required) { segments.push({ type: "var", name: t.name, value: "", source: "optional_empty" }); continue; }
    segments.push({ type: "var", name: t.name, value: null, source: "missing" });
    if (!missing.includes(t.name)) missing.push(t.name);
    text += `⟦${t.name}⟧`;
  }
  return { text, segments, missing, complete: missing.length === 0 };
}

// ----------------------------------------------------------------- schémas d'API

const modelRef = z.string().regex(/^[a-z0-9][a-z0-9-]{1,40}\/[a-z0-9][a-z0-9._-]{0,80}$/, "Modèle invalide (format fournisseur/modèle)");
const optStr = (max: number) => z.string().trim().max(max).nullable().optional();

export const promptVariableMetaSchema = z.object({
  name: z.string().max(80),
  required: z.boolean().default(true),
  default: z.string().max(2000).nullable().optional().transform((v) => (v && v.trim() ? v : null)),
  description: z.string().max(500).nullable().optional().transform((v) => (v && v.trim() ? v.trim() : null)),
});
export const promptVersionFields = {
  body: z.string().min(1, "Le texte du prompt est vide").max(PROMPT_BODY_MAX),
  variables: z.array(promptVariableMetaSchema).max(100).default([]),
  params: z.record(z.string().regex(/^[a-z][a-z0-9_]{0,40}$/), z.union([z.string().max(500), z.number(), z.boolean()]))
    .refine((o) => Object.keys(o).length <= 50, "50 paramètres maximum").default({}),
  compatibleModels: z.array(modelRef).max(50).refine((a) => new Set(a).size === a.length, "Modèle en double").default([]),
  note: optStr(500),
};
export const promptCreateSchema = z.object({
  name: z.string().trim().min(1).max(200),
  description: optStr(2000),
  category: z.enum(ALL_PROMPT_CATEGORIES as [PromptCategory, ...PromptCategory[]]),
  ...promptVersionFields,
});
export const promptUpdateSchema = z.object({
  name: z.string().trim().min(1).max(200).optional(),
  description: optStr(2000),
  category: z.enum(ALL_PROMPT_CATEGORIES as [PromptCategory, ...PromptCategory[]]).optional(),
}).refine((o) => Object.keys(o).length > 0, "Aucune modification");
export const promptVersionCreateSchema = z.object({ ...promptVersionFields, confirmReplaceValidated: z.boolean().optional() });
export const promptCurrentSchema = z.object({ versionId: z.string().uuid(), confirmReplaceValidated: z.boolean().optional() });
export const promptContextSchema = z.object({
  versionId: z.string().uuid().optional(),
  characterId: z.string().uuid().optional(),
  outfitId: z.string().uuid().optional(),
  expressionId: z.string().uuid().optional(),
  environmentId: z.string().uuid().optional(),
  variantId: z.string().uuid().optional(),
  angleId: z.string().uuid().optional(),
  sceneId: z.string().uuid().optional(),
  /** Phase 4.7 : plan (fixe la scène ; remplit shot.* et la bible figée du plan verrouillé). */
  shotId: z.string().uuid().optional(),
  projectId: z.string().uuid().optional(),
  inputs: z.record(z.string().regex(/^[a-z][a-z0-9_]{0,39}$/), z.string().max(5000))
    .refine((o) => Object.keys(o).length <= 50, "50 saisies maximum").default({}),
  model: modelRef.optional(),
});

// ----------------------------------------------------------------- types d'API

export interface PromptVersionInfo {
  id: string; version: number; status: "draft" | "validated" | "rejected"; body: string; variables: PromptVariableMeta[];
  params: Record<string, string | number | boolean>; compatibleModels: string[]; note: string | null;
  createdAt: string; validatedAt: string | null;
}
export interface PromptTemplateInfo {
  id: string; name: string; description: string | null; category: PromptCategory; outputKind: GenerationKind;
  archivedAt: string | null; createdAt: string; updatedAt: string; currentVersion: PromptVersionInfo | null; versionCount: number;
}
export interface PromptPreviewReference {
  owner: "character" | "environment" | "scene" | "series"; referenceId: string; label: string | null; kind: string;
  versionId: string; assetId: string; assetVersion: number;
}
export interface PromptPreviewResult {
  versionId: string; version: number; text: string; segments: RenderSegment[]; missing: Array<{ name: string; label: string }>;
  complete: boolean; references: PromptPreviewReference[];
  model: null | { ref: string; label: string; simulated: boolean; acceptsImageRefs: number; referencesSent: number; referencesNotSent: number };
  warnings: string[];
  context: { characterId: string | null; environmentId: string | null; sceneId: string | null; shotId: string | null; projectId: string | null };
}
