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
  storageBytes: number;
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

export const seasonCreateSchema = z.object({ number: z.number().int().min(1).max(999), title: optText(200) });
export const episodeCreateSchema = z.object({ number: z.number().int().min(1).max(9999), title: z.string().trim().min(1).max(200), synopsis: optText(8000) });
export const episodeCharacterSchema = z.object({ characterId: z.string().uuid(), role: optText(200) });
