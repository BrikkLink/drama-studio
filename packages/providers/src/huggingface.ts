/**
 * Adaptateur Hugging Face Inference Providers — images (FLUX.1 schnell via hf-inference).
 * Sert de 2ᵉ fournisseur d'images pour prouver l'interchangeabilité (même prompt, même personnage, autre adaptateur).
 * DÉSACTIVÉ par défaut (REAL_PROVIDERS) ; en phase 4.4, exécuté UNIQUEMENT contre un faux serveur local.
 *
 * Documentation consultée le 13/12/2026 (hub-docs, tâche « text-to-image ») :
 *  - Authorization: Bearer hf_… (jeton avec la permission « Inference Providers »)
 *  - corps { inputs: <prompt>, parameters: { num_inference_steps, width, height, seed… } } ; réponse = l'image en octets bruts
 *  - comptes gratuits : AUCUN crédit mensuel inclus (achat requis) ; PRO : 2 $/mois ; prix = tarif du fournisseur sous-jacent
 *  - vérification de la clé sans génération : GET https://huggingface.co/api/whoami-v2
 */
import { providerError } from "./errors.js";
import { call, classifyNetworkError, classifyStatus, readLimited, safeJson, ProviderFailure, type HttpDeps } from "./http.js";
import type { Credential, GenerationInput, GenerationProvider, HealthStatus, ModelSpec, PollResult, SubmitResult } from "./types.js";

const ROUTER = "https://router.huggingface.co";
const HUB = "https://huggingface.co";
const MODEL_PATH = "/hf-inference/models/black-forest-labs/FLUX.1-schnell";
const MAX_PROMPT = 2000;

const model: ModelSpec = {
  id: "flux-1-schnell", label: "FLUX.1 schnell (Hugging Face)", kind: "image", async: false,
  inputs: { text: true, imageRefs: 0, audio: false },
  outputs: { formats: ["png", "jpg", "webp"], aspectRatios: ["1:1"] },
  pricing: null, // non publié par image : jamais inventé
};

export function createHuggingFaceProvider(deps: HttpDeps): GenerationProvider {
  const headers = (cred: Credential) => ({ authorization: `Bearer ${cred.apiKey}`, "content-type": "application/json" });
  return {
    manifest: {
      id: "huggingface", label: "Hugging Face Inference", kinds: ["image"], auth: "api_key", simulated: false, models: [model],
      credentialFields: [{ name: "apiKey", label: "Jeton Hugging Face", secret: true, pattern: "^hf_[A-Za-z0-9]{20,80}$", help: "Jeton avec la permission « Inference Providers »" }],
      supportsIdempotency: false, supportsCancel: false,
      capabilities: { async: false, referenceImages: false, progress: false, reportsActualCost: false, freeConnectionCheck: true },
      limits: {
        maxPromptChars: MAX_PROMPT, maxOutputsPerRequest: 1, requestsPerMinute: null, freeAllocation: null,
        requestTimeoutSec: Math.round(deps.timeoutMs / 1000), maxResultBytes: deps.maxResponseBytes,
      },
      network: { hosts: ["router.huggingface.co", "huggingface.co"] },
      usageTerms: "Selon la licence du modèle et les conditions du fournisseur sous-jacent",
      notes: [
        "Pas d'idempotence : une réponse perdue donne « résultat inconnu », jamais un renvoi automatique",
        "Prix par image non publié : estimation « non communiquée », confirmation exigée sous un budget",
        "Comptes gratuits : aucun crédit inclus, achat de crédits nécessaire",
        "Adresse exacte du routeur text-to-image à reconfirmer dans la doc avant activation réelle",
      ],
      docsUrl: "https://huggingface.co/docs/inference-providers/tasks/text-to-image", verifiedAt: "2026-12-13",
    },

    async checkConnection(cred: Credential): Promise<HealthStatus> {
      try {
        const res = await call(deps, `${HUB}/api/whoami-v2`, { method: "GET", headers: { authorization: `Bearer ${cred.apiKey}` } });
        const body = safeJson(await readLimited(res, 256 * 1024)) as { name?: unknown } | undefined;
        if (res.ok && typeof body?.name === "string") return { ok: true };
        return { ok: false, error: res.ok ? providerError("unknown", undefined, "not_executed") : classifyStatus(res.status, res.headers.get("retry-after")) };
      } catch (e) { return { ok: false, error: classifyNetworkError(e) }; }
    },

    estimate() { return null; },

    async submit(cred: Credential, input: GenerationInput): Promise<SubmitResult> {
      const steps = Number(input.params?.steps ?? 4);
      if (input.modelId !== model.id || !Number.isInteger(steps) || steps < 1 || steps > 50 || input.prompt.length < 1 || input.prompt.length > MAX_PROMPT) {
        return { state: "failed", error: providerError("invalid_params", undefined, "not_executed") };
      }
      try {
        const res = await call(deps, `${ROUTER}${MODEL_PATH}`, {
          method: "POST", headers: { ...headers(cred), accept: "image/png, image/jpeg, image/webp" },
          body: JSON.stringify({ inputs: input.prompt, parameters: { num_inference_steps: steps } }),
        });
        const bytes = await readLimited(res, deps.maxResponseBytes);
        if (!res.ok) return { state: "failed", error: classifyStatus(res.status, res.headers.get("retry-after")) };
        const type = (res.headers.get("content-type") ?? "").split(";")[0]!.trim();
        if (!type.startsWith("image/")) {
          return { state: "failed", error: providerError(bytes.byteLength === 0 ? "incomplete_result" : "invalid_result", undefined, "executed") };
        }
        if (bytes.byteLength === 0) return { state: "failed", error: providerError("incomplete_result", undefined, "executed") };
        return { state: "done", files: [{ mime: type, bytes }] };
      } catch (e) {
        return { state: "failed", error: classifyNetworkError(e) };
      }
    },

    async poll(): Promise<PollResult> { return { state: "failed", error: providerError("unknown", undefined, "unknown") }; },
    classifyError(err: unknown) { return err instanceof ProviderFailure ? err.error : classifyNetworkError(err); },
  };
}
