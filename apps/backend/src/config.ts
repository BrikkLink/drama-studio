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
  /** Fichier du trousseau de clés maîtresses (production : /etc/drama-studio/credentials.keys). */
  CREDENTIALS_KEYRING_FILE: z.string().min(1).optional(),
  /** Trousseau en ligne (tests et développement uniquement), même format que le fichier, entrées séparées par « ; ». */
  CREDENTIALS_KEYRING: z.string().min(1).optional(),
  /** Force la version active (sinon : ligne « active= » du trousseau, ou la dernière version). */
  CREDENTIALS_ACTIVE_KEY: z.string().regex(/^v[0-9]{1,4}$/).optional(),
  /** Adaptateurs simulés (aucun appel externe). Par défaut : activés hors production, désactivés en production. */
  ENABLE_SIMULATED_PROVIDERS: z.enum(["true", "false"]).optional(),
});

export type AppConfig = Omit<z.infer<typeof schema>, "RP_ID" | "ENABLE_SIMULATED_PROVIDERS"> & {
  RP_ID: string; isProd: boolean; simulatedProviders: boolean;
};

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const parsed = schema.safeParse(env);
  if (!parsed.success) {
    // On n'affiche que les noms des variables fautives, jamais leurs valeurs.
    const keys = parsed.error.issues.map((i) => i.path.join(".")).join(", ");
    throw new Error(`Configuration invalide : ${keys}`);
  }
  const { ENABLE_SIMULATED_PROVIDERS, ...data } = parsed.data;
  const isProd = data.NODE_ENV === "production";
  return {
    ...data,
    simulatedProviders: ENABLE_SIMULATED_PROVIDERS ? ENABLE_SIMULATED_PROVIDERS === "true" : !isProd,
    STORAGE_DIR: path.resolve(data.STORAGE_DIR),
    RP_ID: data.RP_ID ?? new URL(data.WEB_ORIGIN).hostname,
    isProd,
  };
}
