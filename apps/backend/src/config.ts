import path from "node:path";
import { z } from "zod";

const schema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  DATABASE_URL: z.string().min(1),
  STORAGE_DIR: z.string().min(1),
  WEB_ORIGIN: z.string().url(),
  API_PORT: z.coerce.number().int().default(3001),
  API_HOST: z.string().default("0.0.0.0"),
  ALLOW_REGISTRATION: z.enum(["true", "false"]).default("false").transform((v) => v === "true"),
  MAX_IMAGE_MB: z.coerce.number().positive().default(50),
  MAX_AUDIO_MB: z.coerce.number().positive().default(300),
  MAX_VIDEO_MB: z.coerce.number().positive().default(2048),
});

export type AppConfig = z.infer<typeof schema> & { isProd: boolean };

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
    isProd: parsed.data.NODE_ENV === "production",
  };
}
