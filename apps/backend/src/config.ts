import path from "node:path";
import { z } from "zod";
import type { RealProviderId } from "@drama/providers";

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
  /** Dossier où le fournisseur simulé garde son état (pour survivre au redémarrage du studio). Tests et démo. */
  SIMULATED_PROVIDER_STATE_DIR: z.string().min(1).optional(),
  /**
   * Vrais fournisseurs activés (liste séparée par des virgules : cloudflare, huggingface). VIDE par défaut :
   * aucun vrai fournisseur n'existe sur le serveur tant que cette variable n'est pas renseignée explicitement.
   */
  REAL_PROVIDERS: z.string().regex(/^((cloudflare|huggingface|pixverse)(,(cloudflare|huggingface|pixverse))*)?$/).default("")
    .transform((s) => (s ? [...new Set(s.split(","))] as RealProviderId[] : [])),
  /** TESTS UNIQUEMENT : « cloudflare=http://127.0.0.1:4555,… » → faux serveur local. Refusé en production et hors boucle locale. */
  PROVIDER_ENDPOINT_OVERRIDES: z.string().default(""),
  PROVIDER_TIMEOUT_MS: z.coerce.number().int().min(100).default(120_000),
  /** Taille maximale d'une vidéo téléchargée chez un fournisseur (Mo). */
  PROVIDER_VIDEO_MAX_MB: z.coerce.number().int().min(1).max(2048).default(500),
  /** TESTS : intervalle minimal d'interrogation des fournisseurs (n'agit qu'avec des origines de remplacement). */
  PROVIDER_MIN_POLL_SEC: z.coerce.number().min(0).optional(),
  /**
   * Phase 4.6 — exécutants des moteurs vocaux LOCAUX : « kokoro=/chemin/absolu,piper=/chemin/absolu ». Vide par défaut :
   * aucun moteur vocal. En 4.6, seul un FAUX exécutable est configuré, pour les tests.
   */
  VOICE_RUNNERS: z.string().regex(/^((kokoro|piper)=\/[A-Za-z0-9._\/-]{1,300})?(,(kokoro|piper)=\/[A-Za-z0-9._\/-]{1,300})*$/).default(""),
  /** Délai maximal d'un moteur vocal local, puis arrêt forcé. Doit rester INFÉRIEUR au délai d'envoi du moteur de production. */
  VOICE_TIMEOUT_SEC: z.coerce.number().int().min(1).max(600).default(60),
  // ---- worker média (phase 4.9) : FFmpeg en opérations fermées
  /** Délai maximal d'une opération FFmpeg, puis arrêt forcé (le temps CPU est aussi plafonné). */
  MEDIA_TIMEOUT_SEC: z.coerce.number().int().min(5).max(7200).default(900),
  /** Mémoire virtuelle maximale d'un processus FFmpeg (prlimit). */
  MEDIA_MAX_MEMORY_MB: z.coerce.number().int().min(256).max(65536).default(3072),
  MEDIA_THREADS: z.coerce.number().int().min(1).max(16).default(2),
  // ---- moteur de génération (phase 4.3)
  GENERATION_WORKER: z.enum(["true", "false"]).default("true").transform((v) => v === "true"),
  GENERATION_LEASE_MS: z.coerce.number().int().min(200).default(120_000),
  GENERATION_POLL_MS: z.coerce.number().int().min(50).default(3_000),
  GENERATION_TICK_MS: z.coerce.number().int().min(20).default(1_000),
  GENERATION_BACKOFF_MS: z.string().regex(/^\d+(,\d+)*$/).default("30000,120000,600000")
    .transform((s) => s.split(",").map(Number)),
  GENERATION_SUBMIT_TIMEOUT_MS: z.coerce.number().int().min(50).default(90_000),
  GENERATION_ATTEMPT_TIMEOUT_MS: z.coerce.number().int().min(100).default(15 * 60_000),
  GENERATION_DEADLINE_MS: z.coerce.number().int().min(1000).default(2 * 3600_000),
  GENERATION_MAX_ATTEMPTS: z.coerce.number().int().min(1).max(10).default(3),
  /** Limite globale de requêtes par minute et par client (inchangée : 300). */
  RATE_LIMIT_PER_MIN: z.coerce.number().int().min(10).default(300),
  /** Lancements de génération par minute et par client (protection contre les rafales). */
  GENERATION_RATE_LIMIT_PER_MIN: z.coerce.number().int().min(1).default(30),
}).refine((c) => c.GENERATION_LEASE_MS > c.GENERATION_SUBMIT_TIMEOUT_MS, { path: ["GENERATION_LEASE_MS"], message: "doit dépasser GENERATION_SUBMIT_TIMEOUT_MS" })
  // Phase 4.6 : l'exécutant vocal est arrêté AVANT que le moteur de production n'abandonne l'envoi (aucun processus orphelin).
  .refine((c) => !c.VOICE_RUNNERS || c.VOICE_TIMEOUT_SEC * 1000 < c.GENERATION_SUBMIT_TIMEOUT_MS, { path: ["VOICE_TIMEOUT_SEC"], message: "doit rester inférieur à GENERATION_SUBMIT_TIMEOUT_MS" });

export type AppConfig = Omit<z.infer<typeof schema>, "RP_ID" | "ENABLE_SIMULATED_PROVIDERS" | "REAL_PROVIDERS" | "PROVIDER_ENDPOINT_OVERRIDES"> & {
  RP_ID: string; isProd: boolean; simulatedProviders: boolean;
  realProviders: RealProviderId[]; providerEndpointOverrides: Partial<Record<RealProviderId, string>>;
};

/** Origines de remplacement : boucle locale uniquement, jamais en production. */
function parseOverrides(raw: string, isProd: boolean): Partial<Record<RealProviderId, string>> {
  if (!raw) return {};
  if (isProd) throw new Error("Configuration invalide : PROVIDER_ENDPOINT_OVERRIDES (interdit en production)");
  const out: Partial<Record<RealProviderId, string>> = {};
  for (const part of raw.split(",")) {
    const m = /^(cloudflare|huggingface|pixverse)=(http:\/\/(127\.0\.0\.1|localhost|\[::1\]):\d{2,5})$/.exec(part.trim());
    if (!m) throw new Error("Configuration invalide : PROVIDER_ENDPOINT_OVERRIDES (boucle locale uniquement)");
    out[m[1] as RealProviderId] = m[2]!;
  }
  return out;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const parsed = schema.safeParse(env);
  if (!parsed.success) {
    // On n'affiche que les noms des variables fautives, jamais leurs valeurs.
    const keys = parsed.error.issues.map((i) => i.path.join(".")).join(", ");
    throw new Error(`Configuration invalide : ${keys}`);
  }
  const { ENABLE_SIMULATED_PROVIDERS, REAL_PROVIDERS, PROVIDER_ENDPOINT_OVERRIDES, ...data } = parsed.data;
  const isProd = data.NODE_ENV === "production";
  return {
    ...data,
    realProviders: REAL_PROVIDERS,
    providerEndpointOverrides: parseOverrides(PROVIDER_ENDPOINT_OVERRIDES, isProd),
    simulatedProviders: ENABLE_SIMULATED_PROVIDERS ? ENABLE_SIMULATED_PROVIDERS === "true" : !isProd,
    STORAGE_DIR: path.resolve(data.STORAGE_DIR),
    RP_ID: data.RP_ID ?? new URL(data.WEB_ORIGIN).hostname,
    isProd,
  };
}
