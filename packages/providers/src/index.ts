export * from "./types.js";
export { providerError, redactSecret } from "./errors.js";
export { createFakeProvider } from "./fake.js";

import { createFakeProvider } from "./fake.js";
import type { GenerationProvider } from "./types.js";

/**
 * Adaptateurs disponibles pour ce serveur.
 * Phase 4.1 : aucun vrai fournisseur n'est intégré. Les deux adaptateurs simulés ne sont
 * présents que si `simulated` est vrai (jamais en production par défaut).
 */
export function createRegistry(opts: { simulated: boolean }): Map<string, GenerationProvider> {
  const list: GenerationProvider[] = [];
  if (opts.simulated) {
    list.push(createFakeProvider({ id: "simulated-image", label: "Simulateur images", kinds: ["image"] }));
    list.push(createFakeProvider({ id: "simulated-media", label: "Simulateur vidéo et voix", kinds: ["video", "voice"] }));
  }
  return new Map(list.map((p) => [p.manifest.id, p]));
}
