/**
 * Éléments d'exécution partagés par le serveur API et le travailleur de génération autonome (src/worker.ts).
 * Le moteur ne dépend que de ceci : il tourne à l'identique dans le processus de l'API ou dans un processus séparé.
 */
import path from "node:path";
import type { Database } from "@drama/database";
import { createRegistry } from "@drama/providers";
import type { AppConfig } from "../config.js";
import { AssetImporter } from "./asset-import.js";
import { loadKeyring } from "./crypto.js";
import { GenerationEngine, type EngineOptions } from "./engine.js";
import type { ProvidersContext } from "./providers.js";
import { LocalStorage } from "./storage.js";

export interface Runtime { storage: LocalStorage; importer: AssetImporter; providers: ProvidersContext; downloadDir: string }

export const maxBytesOf = (c: Pick<AppConfig, "MAX_IMAGE_MB" | "MAX_AUDIO_MB" | "MAX_VIDEO_MB">) => ({
  image: c.MAX_IMAGE_MB * 1024 * 1024, audio: c.MAX_AUDIO_MB * 1024 * 1024, video: c.MAX_VIDEO_MB * 1024 * 1024,
});

export async function createRuntime(config: AppConfig): Promise<Runtime> {
  const storage = new LocalStorage(config.STORAGE_DIR);
  // Téléchargements de vidéos en cours (fichiers temporaires, reprise après coupure) : même disque que le stockage.
  const downloadDir = path.join(config.STORAGE_DIR, "downloads");
  await storage.init();
  // Trousseau des clés maîtresses : lu hors base. Un trousseau configuré mais invalide empêche le démarrage.
  const keyring = loadKeyring({ file: config.CREDENTIALS_KEYRING_FILE, inline: config.CREDENTIALS_KEYRING, active: config.CREDENTIALS_ACTIVE_KEY });
  const registry = createRegistry({
    simulated: config.simulatedProviders, simulatedStateDir: config.SIMULATED_PROVIDER_STATE_DIR,
    real: config.realProviders, endpointOverrides: config.providerEndpointOverrides, timeoutMs: config.PROVIDER_TIMEOUT_MS,
    maxResponseBytes: maxBytesOf(config).image, maxVideoBytes: config.PROVIDER_VIDEO_MAX_MB * 1024 * 1024, downloadDir,
    ...(config.PROVIDER_MIN_POLL_SEC !== undefined ? { minPollIntervalSec: config.PROVIDER_MIN_POLL_SEC } : {}),
    voiceRunners: Object.fromEntries(config.VOICE_RUNNERS.split(",").filter(Boolean).map((e) => {
      const [id, command] = e.split("=") as [string, string];
      return [id, { command }];
    })),
    voiceTimeoutMs: config.VOICE_TIMEOUT_SEC * 1000, maxVoiceBytes: maxBytesOf(config).audio,
  });
  return { storage, importer: new AssetImporter(storage, maxBytesOf(config)), providers: { registry, keyring }, downloadDir };
}

export function createEngine(config: AppConfig, db: Database, rt: Runtime, extra: Partial<EngineOptions> = {}): GenerationEngine {
  return new GenerationEngine({
    db, providers: rt.providers, storage: rt.storage, importer: rt.importer, downloadDir: rt.downloadDir,
    leaseMs: config.GENERATION_LEASE_MS, pollMs: config.GENERATION_POLL_MS, backoffMs: config.GENERATION_BACKOFF_MS,
    submitTimeoutMs: config.GENERATION_SUBMIT_TIMEOUT_MS, attemptTimeoutMs: config.GENERATION_ATTEMPT_TIMEOUT_MS,
    tickMs: config.GENERATION_TICK_MS, ...extra,
  });
}
