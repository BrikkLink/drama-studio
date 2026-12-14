/**
 * Phase 4.7 — mise en scène : bible artistique de série, plans, temps de jeu, répliques, continuité.
 * Partagé entre le serveur et l'interface (mêmes règles, même calcul de minutage).
 */
import { z } from "zod";

// ----------------------------------------------------------------- vocabulaire

export const ART_STYLE_FAMILIES = ["3d_toon", "stylized_2_5d", "2d_animation", "anime", "realistic", "stop_motion", "other"] as const;
export type ArtStyleFamily = (typeof ART_STYLE_FAMILIES)[number];
export const ART_STYLE_LABELS: Record<ArtStyleFamily, string> = {
  "3d_toon": "3D toon cinématographique", stylized_2_5d: "2.5D stylisée", "2d_animation": "Animation 2D", anime: "Anime",
  realistic: "Réaliste", stop_motion: "Stop motion", other: "Autre",
};

export const SHOT_SIZES = ["extreme_wide", "wide", "full", "medium_wide", "medium", "medium_close", "close", "extreme_close", "insert", "over_shoulder", "two_shot", "pov"] as const;
export type ShotSize = (typeof SHOT_SIZES)[number];
export const SHOT_SIZE_LABELS: Record<ShotSize, string> = {
  extreme_wide: "Très grand plan d'ensemble", wide: "Plan d'ensemble", full: "Plan en pied", medium_wide: "Plan américain",
  medium: "Plan moyen (taille)", medium_close: "Plan rapproché (poitrine)", close: "Gros plan", extreme_close: "Très gros plan",
  insert: "Insert (détail)", over_shoulder: "Par-dessus l'épaule", two_shot: "Plan à deux", pov: "Vue subjective",
};
export const CAMERA_MOVEMENTS = ["static", "pan", "tilt", "dolly_in", "dolly_out", "truck", "crane", "handheld", "orbit", "zoom_in", "zoom_out", "tracking"] as const;
export type CameraMovement = (typeof CAMERA_MOVEMENTS)[number];
export const CAMERA_MOVEMENT_LABELS: Record<CameraMovement, string> = {
  static: "Fixe", pan: "Panoramique horizontal", tilt: "Panoramique vertical", dolly_in: "Travelling avant", dolly_out: "Travelling arrière",
  truck: "Travelling latéral", crane: "Grue", handheld: "Caméra à l'épaule", orbit: "Mouvement circulaire", zoom_in: "Zoom avant",
  zoom_out: "Zoom arrière", tracking: "Suivi du personnage",
};
export const CAMERA_HEIGHTS = ["eye_level", "high", "low", "birds_eye", "worms_eye", "dutch"] as const;
export type CameraHeight = (typeof CAMERA_HEIGHTS)[number];
export const CAMERA_HEIGHT_LABELS: Record<CameraHeight, string> = {
  eye_level: "Hauteur des yeux", high: "Plongée", low: "Contre-plongée", birds_eye: "Vue du dessus", worms_eye: "Vue du sol", dutch: "Cadre penché",
};
export const SHOT_TRANSITIONS = ["cut", "fade", "dissolve", "match_cut", "whip_pan"] as const;
export type ShotTransition = (typeof SHOT_TRANSITIONS)[number];
export const SHOT_TRANSITION_LABELS: Record<ShotTransition, string> = {
  cut: "Coupe franche", fade: "Fondu au noir", dissolve: "Fondu enchaîné", match_cut: "Raccord par analogie", whip_pan: "Panoramique filé",
};
export const SHOT_STATUSES = ["draft", "ready", "locked"] as const;
export type ShotStatus = (typeof SHOT_STATUSES)[number];
export const SHOT_STATUS_LABELS: Record<ShotStatus, string> = { draft: "Brouillon", ready: "Prêt", locked: "Verrouillé" };

export const BEAT_KINDS = ["action", "reaction", "gesture", "look", "expression", "movement", "line", "pause", "camera"] as const;
export type BeatKind = (typeof BEAT_KINDS)[number];
export const BEAT_KIND_LABELS: Record<BeatKind, string> = {
  action: "Action", reaction: "Réaction", gesture: "Geste", look: "Regard", expression: "Expression", movement: "Déplacement",
  line: "Réplique", pause: "Silence / pause", camera: "Caméra",
};
/** Temps de jeu sans personnage (tous les autres en exigent un). */
export const BEAT_KINDS_WITHOUT_CHARACTER: readonly BeatKind[] = ["pause", "camera"];
export const BEAT_TIMINGS = ["after_previous", "with_previous"] as const;
export type BeatTiming = (typeof BEAT_TIMINGS)[number];
export const BEAT_TIMING_LABELS: Record<BeatTiming, string> = { after_previous: "Après le précédent", with_previous: "En même temps que le précédent" };
export const BODY_REGIONS = ["face", "eyes", "mouth", "head", "hands", "upper_body", "full_body"] as const;
export type BodyRegion = (typeof BODY_REGIONS)[number];
export const BODY_REGION_LABELS: Record<BodyRegion, string> = {
  face: "Visage", eyes: "Yeux", mouth: "Bouche", head: "Tête", hands: "Mains", upper_body: "Haut du corps", full_body: "Corps entier",
};
export const SCREEN_POSITIONS = ["left", "center_left", "center", "center_right", "right", "background", "off_screen"] as const;
export type ScreenPosition = (typeof SCREEN_POSITIONS)[number];
export const SCREEN_POSITION_LABELS: Record<ScreenPosition, string> = {
  left: "À gauche", center_left: "Centre gauche", center: "Au centre", center_right: "Centre droit", right: "À droite",
  background: "Arrière-plan", off_screen: "Hors champ",
};
export const LIP_SYNC_MODES = ["on_screen", "off_screen", "voice_over"] as const;
export type LipSyncMode = (typeof LIP_SYNC_MODES)[number];
export const LIP_SYNC_LABELS: Record<LipSyncMode, string> = {
  on_screen: "À l'image (lèvres synchronisées)", off_screen: "Hors champ (pas de lèvres)", voice_over: "Voix off / pensée",
};

// ----------------------------------------------------------------- préréglages de bible (point de départ, jamais imposés)

export interface ArtDirectionFields {
  styleFamily: ArtStyleFamily; stylePrompt: string; rendering: string | null; palette: string | null; lighting: string | null;
  cameraLanguage: string | null; characterDesign: string | null; environmentDesign: string | null; forbidden: string | null; aspectRatio: string;
}
/**
 * Brouillons de départ proposés à l'écran. Ils ne sont qu'un texte modifiable : rien n'est validé tant que
 * l'utilisateur ne valide pas sa propre version.
 */
export const ART_DIRECTION_PRESETS: Record<"3d_toon" | "stylized_2_5d" | "2d_animation" | "realistic", ArtDirectionFields & { label: string }> = {
  "3d_toon": {
    label: "3D toon cinématographique (référence de la première série)",
    styleFamily: "3d_toon",
    stylePrompt: "Animation 3D stylisée de qualité cinéma, personnages toon expressifs aux proportions légèrement exagérées, matières douces et propres, rendu cinématographique, cohérence parfaite des personnages d'un plan à l'autre.",
    rendering: "Ombrage doux, lumière d'ambiance diffuse, léger éclairage de contour, matières mates ou satinées, aucune texture photo-réaliste.",
    palette: "Couleurs chaudes et saturées maîtrisées, contrastes francs entre personnages et décor.",
    lighting: "Éclairage cinéma à trois points, lumière motivée par le décor, ambiances jour/nuit lisibles.",
    cameraLanguage: "Cadres composés, profondeur de champ légère, mouvements de caméra lents et motivés, vertical 9:16 lisible sur téléphone.",
    characterDesign: "Grands yeux expressifs, silhouettes reconnaissables, expressions faciales lisibles de loin, mains à 4 ou 5 doigts selon la fiche.",
    environmentDesign: "Décors simplifiés mais crédibles, formes arrondies, détails secondaires discrets pour ne pas voler la vedette aux personnages.",
    forbidden: "Rendu photo-réaliste, texte illisible, logos de marques réelles, personnages déformés, changement de couleur des yeux ou de coiffure.",
    aspectRatio: "9:16",
  },
  stylized_2_5d: {
    label: "2.5D stylisée",
    styleFamily: "stylized_2_5d",
    stylePrompt: "Rendu 2.5D stylisé : personnages et décors en volumes simplifiés avec finition peinte, effet de profondeur par plans superposés.",
    rendering: "Textures peintes à la main, contours légers, ombrage en aplats doux.",
    palette: null, lighting: "Lumière douce et graphique, ombres franches.", cameraLanguage: "Parallaxe entre les plans, mouvements de caméra latéraux.",
    characterDesign: null, environmentDesign: null, forbidden: "Rendu photo-réaliste.", aspectRatio: "9:16",
  },
  "2d_animation": {
    label: "Animation 2D",
    styleFamily: "2d_animation",
    stylePrompt: "Animation 2D traditionnelle, traits nets, couleurs en aplats, mouvements fluides.",
    rendering: "Encrage propre, ombrage en une ou deux teintes.", palette: null, lighting: null, cameraLanguage: null,
    characterDesign: null, environmentDesign: "Décors peints en arrière-plan.", forbidden: "Volumes 3D, rendu photo-réaliste.", aspectRatio: "9:16",
  },
  realistic: {
    label: "Réaliste cinéma",
    styleFamily: "realistic",
    stylePrompt: "Image cinéma réaliste, éclairage naturel motivé, grain léger, optiques de cinéma.",
    rendering: null, palette: null, lighting: "Lumière naturelle motivée.", cameraLanguage: "Profondeur de champ réduite, caméra stable.",
    characterDesign: null, environmentDesign: null, forbidden: "Rendu dessin animé.", aspectRatio: "9:16",
  },
};

// ----------------------------------------------------------------- minutage (identique serveur / écran)

/** Débit de parole utilisé pour ESTIMER la durée d'une réplique tant qu'aucune synthèse n'a été mesurée. */
export const SPEECH_CHARS_PER_SECOND = 14;
export const DEFAULT_BEAT_MS: Record<BeatKind, number> = {
  action: 1500, reaction: 900, gesture: 1000, look: 800, expression: 800, movement: 1500, line: 0, pause: 1000, camera: 1000,
};
export interface TimelineInput {
  id: string; kind: BeatKind; timing: BeatTiming; durationMs: number | null;
  /** Phase 4.8 : rythme (vitesse de parole) et pauses avant / après la réplique. */
  line?: { text: string; measuredDurationMs: number | null; rate?: number; pauseBeforeMs?: number; pauseAfterMs?: number } | null;
}
export interface TimelineEntry { id: string; startMs: number; durationMs: number; source: "set" | "measured" | "estimated" | "default" }
export function estimateLineMs(text: string): number {
  return Math.max(800, Math.ceil((text.trim().length / SPEECH_CHARS_PER_SECOND) * 1000));
}
/** Durée parlée estimée (sans pauses) pour un rythme donné (1 = normal). */
export function lineSpeechEstimateMs(text: string, rate = 1): number {
  return Math.max(800, Math.ceil(((text.trim().length / SPEECH_CHARS_PER_SECOND) * 1000) / Math.max(0.5, Math.min(2, rate))));
}
/**
 * Ordre temporel : chaque temps de jeu commence après la fin de tout ce qui précède, ou en même temps que le
 * précédent. Durée = saisie, sinon mesurée (réplique synthétisée), sinon estimée (réplique), sinon valeur par défaut.
 */
export function computeTimeline(beats: TimelineInput[]): { entries: TimelineEntry[]; totalMs: number } {
  const entries: TimelineEntry[] = [];
  let cursor = 0;
  let prevStart = 0;
  for (const [i, b] of beats.entries()) {
    let durationMs: number;
    let source: TimelineEntry["source"];
    if (b.durationMs) { durationMs = b.durationMs; source = "set"; }
    else if (b.kind === "line" && b.line) {
      const pauses = (b.line.pauseBeforeMs ?? 0) + (b.line.pauseAfterMs ?? 0);
      if (b.line.measuredDurationMs) { durationMs = b.line.measuredDurationMs + pauses; source = "measured"; }
      else { durationMs = lineSpeechEstimateMs(b.line.text, b.line.rate ?? 1) + pauses; source = "estimated"; }
    }
    else { durationMs = DEFAULT_BEAT_MS[b.kind]; source = "default"; }
    const startMs = i > 0 && b.timing === "with_previous" ? prevStart : cursor;
    entries.push({ id: b.id, startMs, durationMs, source });
    prevStart = startMs;
    cursor = Math.max(cursor, startMs + durationMs);
  }
  return { entries, totalMs: cursor };
}

// ----------------------------------------------------------------- schémas d'API

const optText = (max: number) => z.string().trim().max(max).nullable().optional().transform((v) => (v === undefined ? undefined : v && v.length ? v : null));
const uuid = z.string().uuid();
const aspect = z.string().regex(/^\d{1,2}:\d{1,2}$/, "Format d'image invalide (ex. 9:16)");

export const artDirectionVersionFields = {
  styleFamily: z.enum(ART_STYLE_FAMILIES),
  stylePrompt: z.string().trim().min(1, "Le prompt de style est obligatoire").max(4000),
  rendering: optText(2000), palette: optText(2000), lighting: optText(2000), cameraLanguage: optText(2000),
  characterDesign: optText(2000), environmentDesign: optText(2000), forbidden: optText(2000),
  aspectRatio: aspect.default("9:16"),
  note: optText(500),
};
export const artDirectionCreateSchema = z.object({
  name: z.string().trim().min(1).max(120),
  isPrimary: z.boolean().optional(),
  ...artDirectionVersionFields,
});
export const artDirectionUpdateSchema = z.object({ name: z.string().trim().min(1).max(120).optional(), isPrimary: z.literal(true).optional() })
  .refine((o) => Object.keys(o).length > 0, "Aucune modification");
export const artDirectionVersionCreateSchema = z.object({ ...artDirectionVersionFields, basedOnVersionId: uuid.optional() });
export const artDirectionVersionUpdateSchema = z.object(artDirectionVersionFields).partial().refine((o) => Object.keys(o).length > 0, "Aucune modification");
export const artDirectionValidateSchema = z.object({ makeCurrent: z.boolean() });
export const artDirectionCurrentSchema = z.object({ versionId: uuid });
export const artDirectionReferenceSchema = z.object({ assetId: uuid, version: z.number().int().positive().optional(), note: optText(300) });

const shotFields = {
  title: z.string().trim().min(1).max(200),
  description: optText(4000),
  shotSize: z.enum(SHOT_SIZES).optional(),
  cameraMovement: z.enum(CAMERA_MOVEMENTS).optional(),
  cameraHeight: z.enum(CAMERA_HEIGHTS).optional(),
  cameraAngleId: uuid.nullable().optional(),
  lens: optText(100),
  durationMs: z.number().int().min(500).max(120000).optional(),
  transitionIn: z.enum(SHOT_TRANSITIONS).optional(),
  timeOfDay: z.enum(["dawn", "day", "golden_hour", "dusk", "night", "any"]).nullable().optional(),
  weather: z.enum(["clear", "cloudy", "rain", "storm", "snow", "fog", "wind", "any"]).nullable().optional(),
  continuityNote: optText(1000),
};
/** `inherit` : reprend personnages, tenues, accessoires, heure et météo du plan précédent de la scène (défaut : oui). */
export const shotCreateSchema = z.object({ ...shotFields, inherit: z.boolean().default(true) });
export const shotUpdateSchema = z.object({ ...shotFields, status: z.enum(["draft", "ready"]).optional() }).partial()
  .refine((o) => Object.keys(o).length > 0, "Aucune modification");
export const shotUnlockSchema = z.object({ confirm: z.literal(true) });
export const shotCharacterSchema = z.object({
  characterId: uuid,
  outfitId: uuid.nullable().optional(),
  expressionId: uuid.nullable().optional(),
  screenPosition: z.enum(SCREEN_POSITIONS).optional(),
  props: optText(500), marks: optText(500), continuityNote: optText(500),
});

const lineFields = {
  text: z.string().trim().min(1, "La réplique est vide").max(2000),
  delivery: optText(500),
  pronunciation: optText(500),
  language: z.string().regex(/^[a-z]{2,3}(-[A-Z]{2})?$/, "Langue invalide (ex. fr-BE)").nullable().optional(),
  lipSync: z.enum(LIP_SYNC_MODES).optional(),
  // Phase 4.8 — interprétation et synchronisation.
  rate: z.number().min(0.5).max(2).optional(),
  articulation: z.number().min(0.3).max(1.5).optional(),
  pauseBeforeMs: z.number().int().min(0).max(5000).optional(),
  pauseAfterMs: z.number().int().min(0).max(5000).optional(),
  syncOffsetMs: z.number().int().min(-500).max(500).optional(),
  emotion: optText(80),
  /** Réplique coupée par un changement de plan : cette partie CONTINUE la réplique d'un plan précédent. */
  continuesFromBeatId: uuid.nullable().optional(),
  /** Fichier audio de la réplique (Asset Vault, type audio, même compte) ; null = retirer. */
  audio: z.object({ assetId: uuid, version: z.number().int().positive().optional() }).nullable().optional(),
};
export const beatFields = {
  kind: z.enum(BEAT_KINDS),
  timing: z.enum(BEAT_TIMINGS).optional(),
  characterId: uuid.nullable().optional(),
  targetCharacterId: uuid.nullable().optional(),
  expressionId: uuid.nullable().optional(),
  bodyRegion: z.enum(BODY_REGIONS).nullable().optional(),
  description: optText(2000),
  intention: optText(1000),
  intensity: z.number().int().min(1).max(5).nullable().optional(),
  durationMs: z.number().int().min(100).max(60000).nullable().optional(),
};
export const beatCreateSchema = z.object({ ...beatFields, line: z.object(lineFields).optional(), afterBeatId: uuid.optional() })
  .refine((b) => (b.kind === "line") === Boolean(b.line), "Une réplique (et seulement elle) porte un texte de dialogue");
/**
 * `line.refreshVoice` : remplace la voix figée de la réplique par la voix EN SERVICE du personnage (choix explicite).
 * Sans lui, la voix figée à l'écriture ne change jamais.
 */
export const beatUpdateSchema = z.object({
  ...beatFields,
  line: z.object({ ...lineFields, refreshVoice: z.boolean().optional() }).partial().optional(),
}).partial().refine((o) => Object.keys(o).length > 0, "Aucune modification");

// ----------------------------------------------------------------- types d'API

export interface ArtDirectionVersionInfo extends ArtDirectionFields {
  id: string; version: number; status: "draft" | "validated" | "rejected"; note: string | null; basedOnVersionId: string | null;
  createdAt: string; validatedAt: string | null; isCurrent: boolean;
  references: Array<{ id: string; assetId: string; assetVersion: number; note: string | null }>;
}
export interface ArtDirectionInfo {
  id: string; projectId: string; name: string; isPrimary: boolean; currentVersionId: string | null; archivedAt: string | null;
  versions: ArtDirectionVersionInfo[];
}
export interface ShotCharacterInfo {
  characterId: string; name: string; outfitId: string | null; outfitName: string | null; expressionId: string | null; expressionName: string | null;
  screenPosition: ScreenPosition; props: string | null; marks: string | null; continuityNote: string | null;
}
export interface DialogueLineInfo {
  text: string; delivery: string | null; pronunciation: string | null; language: string | null; lipSync: LipSyncMode;
  voiceVersionId: string | null; voiceVersion: number | null; voiceName: string | null; measuredDurationMs: number | null;
  rate: number; articulation: number; pauseBeforeMs: number; pauseAfterMs: number; syncOffsetMs: number; emotion: string | null;
  continuesFromBeatId: string | null;
  audio: { assetId: string; version: number; assetVersionId: string; durationMs: number | null } | null;
}
export interface BeatInfo {
  id: string; position: number; kind: BeatKind; timing: BeatTiming; characterId: string | null; targetCharacterId: string | null;
  expressionId: string | null; expressionName: string | null; bodyRegion: BodyRegion | null; description: string | null; intention: string | null;
  intensity: number | null; durationMs: number | null; line: DialogueLineInfo | null;
  /** Minutage calculé (début et durée dans le plan). */
  startMs: number; plannedMs: number; timingSource: TimelineEntry["source"];
}
export interface ShotInfo {
  id: string; sceneId: string; episodeId: string; position: number; title: string; description: string | null;
  shotSize: ShotSize; cameraMovement: CameraMovement; cameraHeight: CameraHeight; cameraAngleId: string | null; lens: string | null;
  durationMs: number; transitionIn: ShotTransition; timeOfDay: string | null; weather: string | null; continuityNote: string | null;
  status: ShotStatus; revision: number; lockedArtDirectionVersionId: string | null; lockedAt: string | null;
  characters: ShotCharacterInfo[]; beats: BeatInfo[]; timelineMs: number;
}
export interface ContinuityWarning {
  level: "error" | "warning" | "info"; code: string; message: string; shotId: string; characterId?: string;
}
export interface RecipeStage {
  id: string; kind: "image" | "video" | "voice" | "lipsync" | "performance" | "assembly"; label: string; dependsOn: string[];
  /** Modèles du catalogue capables de faire l'étape ; vide = étape prévue mais aucun moteur encore branché. */
  models: Array<{ ref: string; label: string; simulated: boolean }>;
  plannedPhase: string | null; beatId?: string;
}
