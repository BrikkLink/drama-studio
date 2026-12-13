import path from "node:path";
import { z } from "zod";

const schema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  DATABASE_URL: z.string().min(1),
  STORAGE_DIR: z.string().min(1),
  WEB_ORIGIN: z.string().url(),
  /** Domaine utilisé pour les passkeys. Par défaut : le nom d'hôte de WEB_ORIGIN. */
  RP_ID: z.string().min(1).optional(),
  /** Si défini, requis pour créer le tout premier compte (protège l'installation fraîche). */
  SETUP_CODE: z.string().min(8).optional(),
  API_PORT: z.coerce.number().int().default(3001),
  API_HOST: z.string().default("0.0.0.0"),
  ALLOW_REGISTRATION: z.enum(["true", "false"]).default("false").transform((v) => v === "true"),
  MAX_IMAGE_MB: z.coerce.number().positive().default(50),
  MAX_AUDIO_MB: z.coerce.number().positive().default(300),
  MAX_VIDEO_MB: z.coerce.number().positive().default(2048),
});

export type AppConfig = Omit<z.infer<typeof schema>, "RP_ID"> & { RP_ID: string; isProd: boolean };

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const parsed = schema.safeParse(env);
  if (!parsed.success) {
    // On n'affiche que les noms des variables fautives, jamais leurs valeurs.
    const keys = parsed.error.issues.map((i) => i.path.join(".")).join(", ");
    throw new Error(`Configuration invalide : ${keys}`);
  }
  return {
    ...parsed.data,
    STORAGE_DIR: path.resolve(parsed.data.STORAGE_DIR),
    RP_ID: parsed.data.RP_ID ?? new URL(parsed.data.WEB_ORIGIN).hostname,
    isProd: parsed.data.NODE_ENV === "production",
  };
}
