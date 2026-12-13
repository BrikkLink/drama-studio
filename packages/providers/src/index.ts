export * from "./types.js";
export { providerError, redactSecret } from "./errors.js";
export { createFakeProvider, resetSimulatedProvider, simulatedProviderStats } from "./fake.js";
export { simulatedMp4, simulatedPng, simulatedWav } from "./simmedia.js";

import { createFakeProvider } from "./fake.js";
import type { GenerationProvider } from "./types.js";

/**
 * Adaptateurs disponibles pour ce serveur.
 * Phase 4.1 : aucun vrai fournisseur n'est intégré. Les deux adaptateurs simulés ne sont
 * présents que si `simulated` est vrai (jamais en production par défaut).
 */
export function createRegistry(opts: { simulated: boolean; simulatedStateDir?: string }): Map<string, GenerationProvider> {
  const list: GenerationProvider[] = [];
  if (opts.simulated) {
    const file = (id: string) => (opts.simulatedStateDir ? `${opts.simulatedStateDir}/${id}.json` : undefined);
    list.push(createFakeProvider({ id: "simulated-image", label: "Simulateur images", kinds: ["image"], stateFile: file("simulated-image") }));
    list.push(createFakeProvider({ id: "simulated-media", label: "Simulateur vidéo et voix", kinds: ["video", "voice"], stateFile: file("simulated-media") }));
  }
  return new Map(list.map((p) => [p.manifest.id, p]));
}
