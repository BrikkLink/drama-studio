import { z } from "zod";

/** Formats acceptés par l'Asset Vault (cahier des charges §3.4). */
export const MEDIA_FORMATS = {
  png: { mime: "image/png", kind: "image" },
  jpg: { mime: "image/jpeg", kind: "image" },
  webp: { mime: "image/webp", kind: "image" },
  svg: { mime: "image/svg+xml", kind: "image" },
  mp4: { mime: "video/mp4", kind: "video" },
  mov: { mime: "video/quicktime", kind: "video" },
  mp3: { mime: "audio/mpeg", kind: "audio" },
  wav: { mime: "audio/wav", kind: "audio" },
  aac: { mime: "audio/aac", kind: "audio" },
  flac: { mime: "audio/flac", kind: "audio" },
} as const;

export type MediaFormat = keyof typeof MEDIA_FORMATS;
export type MediaKind = "image" | "video" | "audio";
export const ACCEPTED_EXTENSIONS = Object.keys(MEDIA_FORMATS).map((e) => `.${e}`);

export const emailSchema = z.string().trim().toLowerCase().email().max(254);
export const passwordSchema = z
  .string()
  .min(12, "12 caractères minimum")
  .max(256, "256 caractères maximum");

export const registerSchema = z.object({
  email: emailSchema,
  password: passwordSchema,
  displayName: z.string().trim().min(1).max(80),
  setupCode: z.string().max(200).optional(),
});
export const loginSchema = z.object({
  email: emailSchema,
  password: z.string().min(1).max(256),
});

export const projectCreateSchema = z.object({
  name: z.string().trim().min(1).max(120),
  description: z.string().trim().max(2000).optional(),
});

export const assetUpdateSchema = z.object({
  name: z.string().trim().min(1).max(200).optional(),
  description: z.string().trim().max(2000).optional(),
});

export type RegisterInput = z.infer<typeof registerSchema>;
export type LoginInput = z.infer<typeof loginSchema>;
export type ProjectCreateInput = z.infer<typeof projectCreateSchema>;

export interface PublicUser {
  id: string;
  email: string;
  displayName: string;
}

export interface DashboardStats {
  projects: number;
  assets: number;
  characters: number;
  episodes: number;
  environments: number;
  scenes: number;
  storageBytes: number;
  /** Phase 4.10 / 7 : productions, tâches et montages (chiffres réels). */
  productionsRunning: number;
  productionsCompleted: number;
  mediaJobsActive: number;
  generationsPending: number;
  timelines: number;
  recentAssets: Array<{ id: string; name: string; kind: MediaKind; createdAt: string }>;
  recentActivity: Array<{ id: string; action: string; createdAt: string; meta: unknown }>;
}

export const passkeyNameSchema = z.string().trim().min(1).max(60);

export interface PasskeyInfo {
  id: string;
  name: string;
  createdAt: string;
  lastUsedAt: string | null;
}

// =============================================================================
//  CHARACTER VAULT
// =============================================================================

const optText = (max: number) => z.string().trim().max(max).nullable().optional();
const stringList = z.array(z.string().trim().min(1).max(300)).max(50);

export const REFERENCE_KINDS = [
  "portrait", "front", "profile", "back", "full_body", "pose", "proportions", "outfit", "expression", "other",
] as const;
export type ReferenceKind = (typeof REFERENCE_KINDS)[number];
export const REFERENCE_KIND_LABELS: Record<ReferenceKind, string> = {
  portrait: "Portrait principal", front: "Vue de face", profile: "Vue de profil", back: "Vue de dos",
  full_body: "Corps entier", pose: "Pose", proportions: "Proportions", outfit: "Tenue", expression: "Expression", other: "Autre",
};
export const OUTFIT_CATEGORIES = ["main", "alternative", "seasonal"] as const;

export const characterFields = {
  name: z.string().trim().min(1).max(120),
  nickname: optText(120),
  description: optText(4000),
  fictionalAge: optText(60),
  personality: optText(4000),
  temperament: optText(4000),
  speechStyle: optText(2000),
  accent: optText(200),
  language: optText(100),
  visualTraits: optText(4000),
  identityPrompt: optText(8000),
  neverChange: stringList.optional(),
  allowedVariations: stringList.optional(),
};
export const characterCreateSchema = z.object(characterFields);
export const characterUpdateSchema = z.object(characterFields).partial().refine((o) => Object.keys(o).length > 0, "Aucune modification");
export type CharacterInput = z.infer<typeof characterCreateSchema>;

export const referenceCreateSchema = z.object({
  kind: z.enum(REFERENCE_KINDS),
  label: optText(120),
  outfitId: z.string().uuid().optional(),
  expressionId: z.string().uuid().optional(),
  isPriority: z.boolean().optional(),
  /** Image de l'Asset Vault ; sans numéro de version, la plus récente est utilisée. */
  assetId: z.string().uuid(),
  assetVersion: z.number().int().positive().optional(),
});
export const referenceVersionAddSchema = z.object({
  assetId: z.string().uuid(),
  assetVersion: z.number().int().positive().optional(),
  note: optText(1000),
  /** Requis si la version actuelle est validée : on ne la remplace jamais sans confirmation. */
  confirmReplaceValidated: z.boolean().optional(),
});
export const referenceCurrentSchema = z.object({ versionId: z.string().uuid(), confirmReplaceValidated: z.boolean().optional() });
export const referenceUpdateSchema = z.object({ label: optText(120), isPriority: z.boolean().optional() });

export const outfitSchema = z.object({
  name: z.string().trim().min(1).max(120),
  category: z.enum(OUTFIT_CATEGORIES).optional(),
  description: optText(4000),
  shoes: optText(500),
  accessories: optText(1000),
  season: optText(60),
});
export const expressionSchema = z.object({ name: z.string().trim().min(1).max(120), description: optText(2000) });

export const voiceSchema = z.object({
  name: z.string().trim().min(1).max(120),
  provider: optText(60),
  providerVoiceId: optText(200),
  speed: z.number().min(0.25).max(4).nullable().optional(),
  tone: optText(500),
  pronunciation: optText(2000),
  sampleAssetId: z.string().uuid().nullable().optional(),
  isPrimary: z.boolean().optional(),
  isCloned: z.boolean().optional(),
  consentConfirmed: z.boolean().optional(),
  consentNote: optText(1000),
});

/**
 * Phase 4.6 — version de voix. Le moteur, le modèle et la voix viennent du CATALOGUE déclaré par le moteur ;
 * la langue, l'accent et la licence sont recopiés depuis cette déclaration (jamais saisis à la main).
 * Seuls les réglages que le moteur déclare sont acceptés.
 */
export const voiceVersionCreateSchema = z.object({
  model: z.string().regex(/^[a-z0-9][a-z0-9-]{1,40}\/[a-z0-9][a-z0-9._-]{0,80}$/),
  voiceKey: z.string().trim().min(1).max(128),
  params: z.object({ speed: z.number().finite().optional(), variation: z.number().finite().optional() }).strict().default({}),
  note: optText(500),
  basedOnVersionId: z.string().uuid().optional(),
}).strict();
/** Valider une version : `makeCurrent` est OBLIGATOIRE (jamais de remplacement implicite de la voix en service). */
export const voiceVersionValidateSchema = z.object({ makeCurrent: z.boolean() }).strict();
export const voiceCurrentSchema = z.object({ versionId: z.string().uuid() }).strict();
export const voiceSampleSchema = z.object({ assetId: z.string().uuid(), version: z.number().int().min(1).optional() }).strict();

export interface VoiceLicenseInfo {
  id: string; appliesTo: string; attribution: string | null; source: string; checkedAt: string;
  status: "verified" | "partial"; warnings: string[];
}
export interface VoiceVersionInfo {
  id: string; version: number; status: "draft" | "validated" | "rejected"; adapterId: string; modelId: string; voiceKey: string;
  language: string; accent: string | null; params: { speed?: number; variation?: number }; license: VoiceLicenseInfo;
  sample: { assetId: string; version: number } | null; basedOnVersionId: string | null; note: string | null;
  validatedAt: string | null; createdAt: string; isCurrent: boolean;
}

export const seasonCreateSchema = z.object({ number: z.number().int().min(1).max(999), title: optText(200) });
export const episodeCreateSchema = z.object({ number: z.number().int().min(1).max(9999), title: z.string().trim().min(1).max(200), synopsis: optText(8000) });
export const episodeUpdateSchema = z.object({ title: z.string().trim().min(1).max(200).optional(), synopsis: optText(8000) }).strict()
  .refine((o) => Object.keys(o).length > 0, "Aucune modification");
export const episodeCharacterSchema = z.object({ characterId: z.string().uuid(), role: optText(200) });

// =============================================================================
//  WORLD BUILDER
// =============================================================================

export const ENVIRONMENT_CATEGORIES = ["neighborhood", "street", "restaurant", "shop", "apartment", "house", "office", "vehicle", "interior", "exterior", "other"] as const;
export const ENVIRONMENT_CATEGORY_LABELS: Record<(typeof ENVIRONMENT_CATEGORIES)[number], string> = {
  neighborhood: "Quartier", street: "Rue", restaurant: "Restaurant", shop: "Commerce", apartment: "Appartement",
  house: "Maison", office: "Bureau", vehicle: "Véhicule", interior: "Intérieur", exterior: "Extérieur", other: "Autre",
};
export const TIMES_OF_DAY = ["dawn", "day", "golden_hour", "dusk", "night", "any"] as const;
export const TIME_OF_DAY_LABELS: Record<(typeof TIMES_OF_DAY)[number], string> = {
  dawn: "Aube", day: "Jour", golden_hour: "Heure dorée", dusk: "Crépuscule", night: "Nuit", any: "Indifférent",
};
export const WEATHERS = ["clear", "cloudy", "rain", "storm", "snow", "fog", "wind", "any"] as const;
export const WEATHER_LABELS: Record<(typeof WEATHERS)[number], string> = {
  clear: "Dégagé", cloudy: "Nuageux", rain: "Pluie", storm: "Orage", snow: "Neige", fog: "Brouillard", wind: "Vent", any: "Indifférent",
};
export const SHOT_TYPES = ["wide", "medium", "close", "high_angle", "low_angle", "pov", "aerial", "other"] as const;
export const SHOT_TYPE_LABELS: Record<(typeof SHOT_TYPES)[number], string> = {
  wide: "Plan large", medium: "Plan moyen", close: "Plan serré", high_angle: "Plongée", low_angle: "Contre-plongée",
  pov: "Vue subjective", aerial: "Vue aérienne", other: "Autre",
};
export const PROP_CATEGORIES = ["furniture", "object", "decor", "vehicle", "signage", "other"] as const;
export const PROP_CATEGORY_LABELS: Record<(typeof PROP_CATEGORIES)[number], string> = {
  furniture: "Mobilier", object: "Objet", decor: "Décoration", vehicle: "Véhicule", signage: "Enseigne", other: "Autre",
};
export const ENVIRONMENT_REFERENCE_KINDS = ["establishing", "detail", "variant", "angle", "prop", "lighting", "mood", "other"] as const;
export type EnvironmentReferenceKind = (typeof ENVIRONMENT_REFERENCE_KINDS)[number];
export const ENVIRONMENT_REFERENCE_KIND_LABELS: Record<EnvironmentReferenceKind, string> = {
  establishing: "Plan d'ensemble", detail: "Détail", variant: "Variante", angle: "Angle", prop: "Objet",
  lighting: "Éclairage", mood: "Ambiance", other: "Autre",
};

const hexColor = z.string().regex(/^#[0-9a-fA-F]{6}$/, "Couleur au format #RRGGBB");
export const environmentFields = {
  name: z.string().trim().min(1).max(120),
  category: z.enum(ENVIRONMENT_CATEGORIES).optional(),
  description: optText(4000),
  location: optText(500),
  palette: z.array(z.object({ hex: hexColor, label: z.string().trim().max(60).optional() })).max(12).optional(),
  lighting: optText(2000),
  mood: optText(2000),
  identityPrompt: optText(8000),
  neverChange: stringList.optional(),
  allowedVariations: stringList.optional(),
};
export const environmentCreateSchema = z.object(environmentFields);
export const environmentUpdateSchema = z.object(environmentFields).partial().refine((o) => Object.keys(o).length > 0, "Aucune modification");

export const variantSchema = z.object({
  name: z.string().trim().min(1).max(120),
  timeOfDay: z.enum(TIMES_OF_DAY).optional(),
  weather: z.enum(WEATHERS).optional(),
  season: optText(60),
  lighting: optText(2000),
  mood: optText(2000),
  promptAddition: optText(4000),
  isDefault: z.boolean().optional(),
});
export const angleSchema = z.object({
  name: z.string().trim().min(1).max(120),
  shotType: z.enum(SHOT_TYPES).optional(),
  description: optText(2000),
  cameraPosition: optText(500),
  lens: optText(120),
});
export const propSchema = z.object({
  name: z.string().trim().min(1).max(120),
  category: z.enum(PROP_CATEGORIES).optional(),
  description: optText(2000),
  placement: optText(500),
  isFixed: z.boolean().optional(),
});
export const environmentReferenceCreateSchema = z.object({
  kind: z.enum(ENVIRONMENT_REFERENCE_KINDS),
  label: optText(120),
  variantId: z.string().uuid().optional(),
  angleId: z.string().uuid().optional(),
  propId: z.string().uuid().optional(),
  isPriority: z.boolean().optional(),
  assetId: z.string().uuid(),
  assetVersion: z.number().int().positive().optional(),
});

// =============================================================================
//  STRUCTURE NARRATIVE : séquences et scènes
// =============================================================================

export const sequenceSchema = z.object({ title: z.string().trim().min(1).max(200), description: optText(8000) });
export const sceneFields = {
  title: z.string().trim().min(1).max(200),
  description: optText(8000),
  environmentId: z.string().uuid().nullable().optional(),
  environmentVariantId: z.string().uuid().nullable().optional(),
  cameraAngleId: z.string().uuid().nullable().optional(),
};
export const sceneCreateSchema = z.object(sceneFields);
export const sceneUpdateSchema = z.object({ ...sceneFields, sequenceId: z.string().uuid().optional() }).partial()
  .refine((o) => Object.keys(o).length > 0, "Aucune modification");
export const orderSchema = z.object({ ids: z.array(z.string().uuid()).min(1).max(500) });
export const sceneCharacterSchema = z.object({ characterId: z.string().uuid(), note: optText(500) });
export const sceneReferenceSchema = z.object({
  characterReferenceId: z.string().uuid().optional(),
  environmentReferenceId: z.string().uuid().optional(),
  note: optText(500),
}).refine((o) => Boolean(o.characterReferenceId) !== Boolean(o.environmentReferenceId), "Indique une référence de personnage OU de décor");
export const episodeEnvironmentSchema = z.object({ environmentId: z.string().uuid(), defaultVariantId: z.string().uuid().nullable().optional() });

// =============================================================================
//  PHASE 4.1 : PROVIDER HUB (fournisseurs IA et identifiants)
// =============================================================================

export const GENERATION_KINDS = ["image", "video", "voice"] as const;
export type GenerationKind = (typeof GENERATION_KINDS)[number];
export const GENERATION_KIND_LABELS: Record<GenerationKind, string> = { image: "Images", video: "Vidéo", voice: "Voix" };

export type ProviderAccountStatus = "not_configured" | "active" | "error" | "quota_exhausted";
export const PROVIDER_STATUS_LABELS: Record<ProviderAccountStatus, string> = {
  not_configured: "Non configuré", active: "Actif", error: "En erreur", quota_exhausted: "Quota épuisé",
};

/** Clé API : caractères imprimables sans espace. La valeur n'est jamais renvoyée ni journalisée. */
export const apiKeySchema = z.string().trim().min(8, "Clé trop courte").max(4096, "Clé trop longue")
  .regex(/^[\x21-\x7e]+$/, "La clé contient des caractères non autorisés (espaces, accents…)");
/** Identifiant de compte chez le fournisseur (ex. Account ID Cloudflare). Non secret, mais chiffré avec la clé. */
export const providerAccountIdSchema = z.string().trim().regex(/^[A-Za-z0-9_-]{6,100}$/, "Identifiant de compte invalide");
export const providerAccountCreateSchema = z.object({ adapterId: z.string().regex(/^[a-z0-9][a-z0-9-]{1,40}$/), apiKey: apiKeySchema, accountId: providerAccountIdSchema.optional() });
export const providerCredentialSchema = z.object({ apiKey: apiKeySchema, accountId: providerAccountIdSchema.optional() });
export const confirmSchema = z.object({ confirm: z.literal(true) });

export interface ProviderCredentialInfo {
  id: string; last4: string; keyVersion: string; createdAt: string;
  revokedAt: string | null; revokeReason: "replaced" | "revoked_by_user" | "master_key_lost" | null;
}
export interface ProviderAccountInfo {
  id: string; adapterId: string; status: ProviderAccountStatus; lastErrorCode: string | null; lastCheckAt: string | null;
  credential: ProviderCredentialInfo | null;
}
export interface ProviderAdapterInfo {
  id: string; label: string; kinds: GenerationKind[]; simulated: boolean; docsUrl: string | null; verifiedAt: string | null;
  models: number; account: ProviderAccountInfo | null;
  /** Phase 4.6 : « none » = moteur local (aucune clé, aucun réseau). */
  auth: "api_key" | "account_and_key" | "none";
  /** Champs d'identifiant à saisir (métadonnées seulement, jamais de valeur). */
  credentialFields: Array<{ name: "apiKey" | "accountId"; label: string; secret: boolean; pattern: string; help: string }>;
  supportsIdempotency: boolean; supportsCancel: boolean;
  capabilities: { async: boolean; referenceImages: boolean; progress: boolean; reportsActualCost: boolean; freeConnectionCheck: boolean };
  limits: { maxPromptChars: number; maxOutputsPerRequest: number; requestsPerMinute: number | null; freeAllocation: string | null; requestTimeoutSec: number; maxResultBytes: number };
  usageTerms: string | null; notes: string[];
  /** Confirmé par une source officielle (source + date) / simple hypothèse : toujours séparés. */
  evidence: { confirmed: Array<{ fact: string; source: string; checkedAt: string }>; assumptions: string[] };
}
export interface ProviderModelInfo {
  adapterId: string; modelId: string; kind: GenerationKind; label: string; simulated: boolean;
  capabilities: Record<string, unknown>; pricing: Record<string, unknown> | null;
}
export * from "./prompts.js";
export * from "./generations.js";
export * from "./staging.js";
export * from "./lipsync.js";
export * from "./performance.js";
export * from "./coherence.js";
export * from "./media-ops.js";
export * from "./timeline.js";
export * from "./production.js";
