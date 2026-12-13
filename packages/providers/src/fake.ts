/**
 * Faux adaptateur (« simulé ») : sert aux tests et à la démonstration du Provider Hub.
 * Il ne contacte AUCUN service, ne génère rien de réel et ne coûte rien.
 * Il n'est jamais activé en production (voir createRegistry).
 *
 * Comportement piloté par la clé (vérification de connexion) :
 *   fake_ok…       → connexion acceptée
 *   fake_invalid…  → auth_invalid      fake_quota… → quota_exhausted      fake_down… → provider_5xx
 *   fake_throw…    → lève une erreur dont le message CONTIENT la clé (simule un SDK qui fuit, pour tester le masquage)
 *   autre chose    → auth_invalid (comme un vrai fournisseur qui ne reconnaît pas la clé)
 * Comportement piloté par le prompt (génération) : « [[fail:<code>]] » fait échouer, « [[async]] » rend une tâche à interroger.
 */
import { randomUUID } from "node:crypto";
import { providerError } from "./errors.js";
import type { Credential, GenerationInput, GenerationKind, GenerationProvider, HealthStatus, PollResult, ProviderErrorCode, ResultFile, SubmitResult } from "./types.js";

// PNG 1×1 transparent : seul « résultat » que ce faux adaptateur sait produire.
const PNG_1X1 = Uint8Array.from(Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYGD4DwABBAEAwS2OUAAAAABJRU5ErkJggg==", "base64"));

class SimulatedError extends Error { constructor(public code: ProviderErrorCode) { super(code); } }

function keyBehaviour(apiKey: string): HealthStatus {
  if (apiKey.startsWith("fake_throw")) throw new Error(`SDK simulé : la clé ${apiKey} a été refusée par https://api.example.invalid/v1?key=${apiKey}`);
  if (apiKey.startsWith("fake_ok")) return { ok: true };
  if (apiKey.startsWith("fake_quota")) return { ok: false, error: providerError("quota_exhausted") };
  if (apiKey.startsWith("fake_down")) return { ok: false, error: providerError("provider_5xx") };
  return { ok: false, error: providerError("auth_invalid") };
}

export function createFakeProvider(opts: { id: string; label: string; kinds: GenerationKind[] }): GenerationProvider {
  const jobs = new Map<string, { files: ResultFile[]; polls: number }>();
  const models = opts.kinds.flatMap((kind) => [
    { id: `${kind}-free`, label: `Simulé ${kind} (gratuit)`, kind, async: kind !== "image",
      inputs: { text: true, imageRefs: kind === "voice" ? 0 : 2, audio: false },
      outputs: { formats: [kind === "image" ? "png" : kind === "video" ? "mp4" : "wav"], aspectRatios: kind === "voice" ? undefined : ["9:16", "16:9", "1:1"] },
      pricing: { currency: "EUR" as const, unit: kind === "image" ? "image" as const : kind === "video" ? "second" as const : "1k_chars" as const, amount: 0, source: "simulé" } },
    { id: `${kind}-unpriced`, label: `Simulé ${kind} (prix non communiqué)`, kind, async: true,
      inputs: { text: true, imageRefs: 0, audio: false }, outputs: { formats: ["bin"] }, pricing: null },
  ]);

  const provider: GenerationProvider = {
    manifest: { id: opts.id, label: opts.label, kinds: opts.kinds, auth: "api_key", simulated: true, models, docsUrl: null, verifiedAt: null },

    async checkConnection(cred: Credential) { return keyBehaviour(cred.apiKey); },

    estimate(input: GenerationInput) {
      const m = models.find((x) => x.id === input.modelId);
      if (!m?.pricing) return null;
      return { currency: m.pricing.currency, amount: 0, unit: m.pricing.unit, quantity: 1 };
    },

    async submit(cred: Credential, input: GenerationInput): Promise<SubmitResult> {
      const health = keyBehaviour(cred.apiKey);
      if (!health.ok) return { state: "failed", error: health.error };
      const fail = /\[\[fail:([a-z_0-9]+)\]\]/.exec(input.prompt)?.[1] as ProviderErrorCode | undefined;
      if (fail) return { state: "failed", error: providerError(fail) };
      const m = models.find((x) => x.id === input.modelId);
      if (!m) return { state: "failed", error: providerError("invalid_params") };
      const files = [{ mime: "image/png", bytes: PNG_1X1 }];
      if (m.async || input.prompt.includes("[[async]]")) {
        const id = `sim-${randomUUID()}`;
        jobs.set(id, { files, polls: 0 });
        return { state: "queued", remoteJobId: id };
      }
      return { state: "done", files, cost: { currency: "EUR", amount: 0 } };
    },

    async poll(cred: Credential, remoteJobId: string): Promise<PollResult> {
      const health = keyBehaviour(cred.apiKey);
      if (!health.ok) return { state: "failed", error: health.error };
      const job = jobs.get(remoteJobId);
      if (!job) return { state: "failed", error: providerError("unknown") };
      job.polls += 1;
      if (job.polls < 2) return { state: "running" };
      return { state: "done", files: job.files, cost: { currency: "EUR", amount: 0 } };
    },

    classifyError(err: unknown) {
      if (err instanceof SimulatedError) return providerError(err.code);
      return providerError("unknown");
    },
  };
  return provider;
}
