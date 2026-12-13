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
