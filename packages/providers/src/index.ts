export * from "./types.js";
export { providerError, redactSecret } from "./errors.js";
export { createFakeProvider, resetSimulatedProvider, simulatedProviderStats, SIM_VOICE } from "./fake.js";
export { simulatedMp4, simulatedPng, simulatedWav } from "./simmedia.js";
export { createCloudflareProvider } from "./cloudflare.js";
export { createHuggingFaceProvider } from "./huggingface.js";
export { createPixverseProvider, classifyPixverse, pixverseOptions, pixverseCreditsPerSecond } from "./pixverse.js";
export { classifyNetworkError, classifyStatus, downloadToFile, discardDownloadFiles, type HttpDeps } from "./http.js";
export { checkVoiceParams, createLocalVoiceProvider, kokoroManifest, piperManifest, runVoiceRunner, translateKokoro, translatePiper, VOICE_PROTOCOL, type VoiceRunnerConfig } from "./voice.js";

import { createCloudflareProvider } from "./cloudflare.js";
import { createFakeProvider } from "./fake.js";
import type { HttpDeps } from "./http.js";
import { createHuggingFaceProvider } from "./huggingface.js";
import { createPixverseProvider } from "./pixverse.js";
import type { GenerationProvider, ProviderManifest } from "./types.js";
import { createLocalVoiceProvider, kokoroManifest, piperManifest, translateKokoro, translatePiper } from "./voice.js";

/** Phase 4.6 — moteurs vocaux LOCAUX (aucun réseau). Créés seulement si un exécutant est configuré. */
export const LOCAL_VOICE_ENGINE_IDS = ["kokoro", "piper"] as const;
export type LocalVoiceEngineId = (typeof LOCAL_VOICE_ENGINE_IDS)[number];

export const REAL_PROVIDER_IDS = ["cloudflare", "huggingface", "pixverse"] as const;
export type RealProviderId = (typeof REAL_PROVIDER_IDS)[number];

export interface RegistryOptions {
  simulated: boolean;
  simulatedStateDir?: string;
  /** Vrais fournisseurs explicitement activés. Vide par défaut : AUCUN vrai fournisseur n'est créé. */
  real?: RealProviderId[];
  /** Tests uniquement (refusé en production par la configuration) : origine réelle → faux serveur local. */
  endpointOverrides?: Partial<Record<RealProviderId, string>>;
  /** Point d'appel réseau (par défaut le fetch global, que la garde réseau des tests intercepte). */
  fetch?: typeof fetch;
  timeoutMs?: number;
  maxResponseBytes?: number;
  /** Taille maximale d'une vidéo reçue (PixVerse). */
  maxVideoBytes?: number;
  /** Dossier des téléchargements de vidéos en cours (phase 4.5 bis). */
  downloadDir?: string;
  /** TESTS uniquement (avec des origines de remplacement) : intervalle minimal d'interrogation abaissé. */
  minPollIntervalSec?: number;
  /**
   * Phase 4.6 — exécutants des moteurs vocaux locaux (chemin absolu + arguments fixes). Vide par défaut :
   * aucun moteur vocal n'est créé. En phase 4.6, seuls de FAUX exécutables sont configurés (tests).
   */
  voiceRunners?: Partial<Record<LocalVoiceEngineId, { command: string; args?: string[] }>>;
  voiceTimeoutMs?: number;
  maxVoiceBytes?: number;
}

/**
 * Adaptateurs disponibles pour ce serveur.
 *  - simulés : seulement si `simulated` (jamais en production par défaut) ;
 *  - réels   : seulement ceux listés dans `real` (vide par défaut) — phase 4.4 : jamais activés hors tests.
 */
export function createRegistry(opts: RegistryOptions): Map<string, GenerationProvider> {
  const list: GenerationProvider[] = [];
  for (const id of LOCAL_VOICE_ENGINE_IDS) {
    const r = opts.voiceRunners?.[id];
    if (!r) continue;
    if (!r.command.startsWith("/")) throw new Error(`Exécutant vocal « ${id} » : chemin absolu exigé`);
    const timeoutMs = opts.voiceTimeoutMs ?? 120_000, maxBytes = opts.maxVoiceBytes ?? 50 * 1024 * 1024;
    const cfg = { command: r.command, args: r.args ?? [], workDir: opts.downloadDir ?? "/tmp/drama-voice", timeoutMs, maxOutputBytes: maxBytes };
    list.push(id === "kokoro"
      ? createLocalVoiceProvider(kokoroManifest(timeoutMs, maxBytes), cfg, translateKokoro)
      : createLocalVoiceProvider(piperManifest(timeoutMs, maxBytes), cfg, translatePiper));
  }
  if (opts.simulated) {
    const file = (id: string) => (opts.simulatedStateDir ? `${opts.simulatedStateDir}/${id}.json` : undefined);
    list.push(createFakeProvider({ id: "simulated-image", label: "Simulateur images", kinds: ["image"], stateFile: file("simulated-image") }));
    list.push(createFakeProvider({ id: "simulated-media", label: "Simulateur vidéo et voix", kinds: ["video", "voice"], stateFile: file("simulated-media") }));
  }
  for (const id of new Set(opts.real ?? [])) {
    const override = opts.endpointOverrides?.[id];
    const deps: HttpDeps = {
      fetch: (input, init) => (opts.fetch ?? globalThis.fetch)(input, init),
      origin: (real) => override ?? real,
      timeoutMs: opts.timeoutMs ?? 120_000,
      maxResponseBytes: opts.maxResponseBytes ?? 20 * 1024 * 1024,
      ...(opts.downloadDir ? { downloadDir: opts.downloadDir } : {}),
    };
    if (id === "cloudflare") list.push(createCloudflareProvider(deps));
    else if (id === "huggingface") list.push(createHuggingFaceProvider(deps));
    else list.push(createPixverseProvider({ ...deps, maxResponseBytes: opts.maxVideoBytes ?? 500 * 1024 * 1024,
      ...(override && opts.minPollIntervalSec !== undefined ? { minPollIntervalSec: opts.minPollIntervalSec } : {}) }));
  }
  for (const p of list) assertManifest(p.manifest);
  return new Map(list.map((p) => [p.manifest.id, p]));
}

/** Refuse un adaptateur dont une capacité ou une limite n'est pas déclarée explicitement. */
export function assertManifest(m: ProviderManifest): void {
  const missing: string[] = [];
  const need = (v: unknown, name: string) => { if (v === undefined) missing.push(name); };
  for (const k of ["async", "referenceImages", "progress", "reportsActualCost", "freeConnectionCheck"] as const) need(m.capabilities?.[k], `capabilities.${k}`);
  for (const k of ["maxPromptChars", "maxOutputsPerRequest", "requestsPerMinute", "freeAllocation", "requestTimeoutSec", "maxResultBytes", "minPollIntervalSec"] as const) need(m.limits?.[k], `limits.${k}`);
  need(m.supportsIdempotency, "supportsIdempotency"); need(m.supportsCancel, "supportsCancel");
  need(m.billing?.chargedAtSubmit, "billing.chargedAtSubmit"); need(m.billing?.failedTaskRefund, "billing.failedTaskRefund"); need(m.billing?.refundConfirmation, "billing.refundConfirmation");
  if (m.billing?.chargedAtSubmit && m.billing.failedTaskRefund === "not_applicable") missing.push("billing incohérent (débit à la création mais remboursement « sans objet »)");
  need(m.network?.hosts, "network.hosts"); need(m.usageTerms, "usageTerms"); need(m.notes, "notes");
  need(m.evidence?.confirmed, "evidence.confirmed"); need(m.evidence?.assumptions, "evidence.assumptions");
  if (!m.simulated && !m.evidence?.confirmed?.length) missing.push("evidence.confirmed (fournisseur réel : sources officielles exigées)");
  if (!m.credentialFields?.length && m.auth !== "none") missing.push("credentialFields");
  // Moteur LOCAL (auth « none ») : aucun hôte réseau, c'est voulu ; un fournisseur en ligne doit lister ses hôtes.
  const local = m.auth === "none";
  if (!m.simulated && (!m.docsUrl || !m.verifiedAt || (!local && !m.network.hosts.length))) missing.push("docsUrl/verifiedAt/network.hosts (fournisseur réel)");
  if (local && m.network.hosts.length) missing.push("moteur local : aucun hôte réseau autorisé");
  // Phase 4.6 : toute voix déclarée par un vrai moteur porte une licence lue sur SA fiche (source + date).
  for (const model of m.models) for (const v of model.voice?.voices ?? []) {
    if (!m.simulated && (!v.license || !v.license.source || !v.license.checkedAt)) missing.push(`licence de la voix ${v.id}`);
  }
  for (const model of m.models) {
    need(model.pricing, `models.${model.id}.pricing`);
    if (model.inputs.imageRefs > 0 && !m.capabilities.referenceImages) missing.push(`models.${model.id}.imageRefs incohérent`);
    if (model.async !== m.capabilities.async && !m.simulated) missing.push(`models.${model.id}.async incohérent`);
    if (model.kind === "video" && !m.simulated) {
      const v = model.video;
      if (!v) missing.push(`models.${model.id}.video (options vidéo normalisées)`);
      else if (!v.durationsSec.includes(v.defaultDurationSec) || !v.resolutions.includes(v.defaultResolution) || !v.aspectRatios.includes(v.defaultAspectRatio)) missing.push(`models.${model.id}.video incohérent`);
      if (m.capabilities.async && m.limits.minPollIntervalSec === null) missing.push("limits.minPollIntervalSec (tâches asynchrones)");
    }
  }
  if (missing.length) throw new Error(`Manifeste « ${m.id} » incomplet : ${missing.join(", ")}`);
}
export {
  assertLipSyncManifest, createLipSyncRegistry, createSimulatedLipSyncProvider, isSyncReport, LIPSYNC_CANDIDATES, resetSimulatedLipSync,
  SIM_LIPSYNC_SCENARIOS, simulatedLipSyncStats,
  type LipSyncChannel, type LipSyncInput, type LipSyncLicense, type LipSyncManifest, type LipSyncPoll, type LipSyncProvider, type LipSyncSubmit,
  type SimLipSyncScenario, type SyncReport,
} from "./lipsync.js";
