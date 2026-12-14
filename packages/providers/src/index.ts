export * from "./types.js";
export { providerError, redactSecret } from "./errors.js";
export { createFakeProvider, resetSimulatedProvider, simulatedProviderStats } from "./fake.js";
export { simulatedMp4, simulatedPng, simulatedWav } from "./simmedia.js";
export { createCloudflareProvider } from "./cloudflare.js";
export { createHuggingFaceProvider } from "./huggingface.js";
export { createPixverseProvider, classifyPixverse, pixverseOptions, pixverseCreditsPerSecond } from "./pixverse.js";
export { classifyNetworkError, classifyStatus, downloadToFile, discardDownloadFiles, type HttpDeps } from "./http.js";

import { createCloudflareProvider } from "./cloudflare.js";
import { createFakeProvider } from "./fake.js";
import type { HttpDeps } from "./http.js";
import { createHuggingFaceProvider } from "./huggingface.js";
import { createPixverseProvider } from "./pixverse.js";
import type { GenerationProvider, ProviderManifest } from "./types.js";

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
}

/**
 * Adaptateurs disponibles pour ce serveur.
 *  - simulés : seulement si `simulated` (jamais en production par défaut) ;
 *  - réels   : seulement ceux listés dans `real` (vide par défaut) — phase 4.4 : jamais activés hors tests.
 */
export function createRegistry(opts: RegistryOptions): Map<string, GenerationProvider> {
  const list: GenerationProvider[] = [];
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
  if (!m.simulated && (!m.docsUrl || !m.verifiedAt || !m.network.hosts.length)) missing.push("docsUrl/verifiedAt/network.hosts (fournisseur réel)");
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
