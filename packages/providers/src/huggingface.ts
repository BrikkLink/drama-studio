/**
 * Adaptateur Hugging Face Inference Providers — images (FLUX.1 schnell), routé par Hugging Face vers le fournisseur Nscale.
 * Sert de 2ᵉ fournisseur d'images (interchangeabilité). DÉSACTIVÉ par défaut (REAL_PROVIDERS) ; testé UNIQUEMENT
 * contre un faux serveur local.
 *
 * Correctif 4.4 bis (vérification de la documentation, 14/12/2026) :
 *  - l'ancienne route `…/hf-inference/models/black-forest-labs/FLUX.1-schnell` est FAUSSE : la fiche du modèle
 *    (inferenceProviderMapping) ne liste PAS hf-inference ; fournisseurs « live » : nscale, fal-ai, wavespeed ;
 *  - routage officiel du client huggingface.js : `${HF_ROUTER_URL}/${fournisseur}/${route}` avec un jeton hf_… ;
 *    pour Nscale, route `v1/images/generations`, corps { model, prompt, response_format: "b64_json" },
 *    réponse `data[0].b64_json` (Nscale ne renvoie pas d'URL) ;
 *  - Nscale choisi plutôt que fal-ai : l'image revient DANS la réponse (fal-ai renvoie une URL à télécharger sur un
 *    autre hôte, ce qui ajouterait un hôte non maîtrisé).
 */
import { providerError } from "./errors.js";
import { call, classifyNetworkError, classifyStatus, readLimited, safeJson, ProviderFailure, type HttpDeps } from "./http.js";
import type { Credential, GenerationInput, GenerationProvider, HealthStatus, ModelSpec, PollResult, SubmitResult } from "./types.js";

const ROUTER = "https://router.huggingface.co";
const HUB = "https://huggingface.co";
const ROUTE = "/nscale/v1/images/generations";
const PROVIDER_MODEL = "black-forest-labs/FLUX.1-schnell";
const MAX_PROMPT = 2000;
const CHECKED = "2026-12-14";

const model: ModelSpec = {
  id: "flux-1-schnell", label: "FLUX.1 schnell (Hugging Face → Nscale)", kind: "image", async: false,
  inputs: { text: true, imageRefs: 0, audio: false },
  outputs: { formats: ["jpg", "png", "webp"], aspectRatios: ["1:1"] },
  pricing: null, // aucun tarif par image publié par Nscale : jamais inventé
};

export function createHuggingFaceProvider(deps: HttpDeps): GenerationProvider {
  return {
    manifest: {
      id: "huggingface", label: "Hugging Face Inference", kinds: ["image"], auth: "api_key", simulated: false, models: [model],
      credentialFields: [{ name: "apiKey", label: "Jeton Hugging Face", secret: true, pattern: "^hf_[A-Za-z0-9]{20,80}$", help: "Jeton avec la permission « Make calls to Inference Providers »" }],
      supportsIdempotency: false, supportsCancel: false,
      // Synchrone : rien n'est débité avant la réponse (un échec ne laisse aucun débit à rembourser).
      billing: { chargedAtSubmit: false, failedTaskRefund: "not_applicable", refundConfirmation: "none" },
      capabilities: { async: false, referenceImages: false, progress: false, reportsActualCost: false, freeConnectionCheck: true },
      limits: {
        maxPromptChars: MAX_PROMPT, maxOutputsPerRequest: 1, requestsPerMinute: null, freeAllocation: null,
        requestTimeoutSec: Math.round(deps.timeoutMs / 1000), maxResultBytes: deps.maxResponseBytes, minPollIntervalSec: null,
      },
      network: { hosts: ["router.huggingface.co", "huggingface.co"] },
      usageTerms: "Modèle sous licence Apache-2.0 (usage personnel, scientifique et commercial permis selon sa fiche ; accès soumis à l'acceptation du partage d'informations) ; facturation : Hugging Face refacture le tarif du fournisseur sous-jacent (Nscale) sans majoration",
      notes: [
        "Pas d'idempotence : une réponse perdue donne « résultat inconnu », jamais un renvoi automatique",
        "Prix par image non publié par Nscale : « non communiqué », confirmation exigée sous un budget",
        "Comptes gratuits : aucun crédit mensuel inclus (achat de crédits requis) ; PRO : 2 $ / mois",
        "La correspondance modèle ↔ fournisseur évolue : la revérifier sur la fiche du modèle avant activation",
      ],
      evidence: {
        confirmed: [
          { fact: "FLUX.1 schnell : fournisseurs « live » nscale, fal-ai, wavespeed ; hf-inference ABSENT (ancienne route invalide)", source: `${HUB}/api/models/${PROVIDER_MODEL}?expand[]=inferenceProviderMapping`, checkedAt: CHECKED },
          { fact: "URL routée par Hugging Face : https://router.huggingface.co/{fournisseur}/{route} avec un jeton hf_…", source: "https://github.com/huggingface/huggingface.js/blob/main/packages/inference/src/providers/providerHelper.ts", checkedAt: CHECKED },
          { fact: "Nscale texte → image : route v1/images/generations, corps { model, prompt, response_format: \"b64_json\" }, réponse data[0].b64_json, pas de sortie en URL", source: "https://github.com/huggingface/huggingface.js/blob/main/packages/inference/src/providers/nscale.ts", checkedAt: CHECKED },
          { fact: "Comptes gratuits : aucun crédit inclus ; PRO 2 $/mois ; tarif du fournisseur refacturé sans frais", source: "https://huggingface.co/docs/inference-providers/pricing", checkedAt: "2026-12-13" },
          { fact: "Licence apache-2.0, usage commercial permis", source: `${HUB}/${PROVIDER_MODEL}`, checkedAt: CHECKED },
          { fact: "Vérification du jeton sans génération : GET https://huggingface.co/api/whoami-v2", source: "https://huggingface.co/docs/hub/oauth", checkedAt: "2026-12-13" },
        ],
        assumptions: [
          "Format exact renvoyé par Nscale (JPEG d'après le client officiel) : le vrai format est de toute façon vérifié à l'import",
          "Taille de sortie par défaut non documentée",
          "Codes d'erreur de Nscale non documentés : classement générique par statut HTTP (402 = crédits épuisés d'après le routeur)",
        ],
      },
      docsUrl: "https://huggingface.co/docs/inference-providers/tasks/text-to-image", verifiedAt: CHECKED,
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
      if (input.modelId !== model.id || input.prompt.length < 1 || input.prompt.length > MAX_PROMPT) {
        return { state: "failed", error: providerError("invalid_params", undefined, "not_executed") };
      }
      try {
        const res = await call(deps, `${ROUTER}${ROUTE}`, {
          method: "POST", headers: { authorization: `Bearer ${cred.apiKey}`, "content-type": "application/json" },
          body: JSON.stringify({ model: PROVIDER_MODEL, prompt: input.prompt, response_format: "b64_json" }),
        });
        const raw = await readLimited(res, Math.ceil(deps.maxResponseBytes * 1.4) + 64 * 1024);
        if (!res.ok) return { state: "failed", error: classifyStatus(res.status, res.headers.get("retry-after")) };
        const body = safeJson(raw) as { data?: Array<{ b64_json?: unknown }> } | undefined;
        if (!body) return { state: "failed", error: providerError("invalid_result", undefined, "executed") };
        const b64 = body.data?.[0]?.b64_json;
        if (typeof b64 !== "string" || b64.length === 0) return { state: "failed", error: providerError("incomplete_result", undefined, "executed") };
        if (!/^[A-Za-z0-9+/]+={0,2}$/.test(b64)) return { state: "failed", error: providerError("invalid_result", undefined, "executed") };
        const bytes = Uint8Array.from(Buffer.from(b64, "base64"));
        if (bytes.byteLength === 0 || bytes.byteLength > deps.maxResponseBytes) return { state: "failed", error: providerError("invalid_result", undefined, "executed") };
        return { state: "done", files: [{ mime: "image/jpeg", bytes }] };
      } catch (e) {
        return { state: "failed", error: classifyNetworkError(e) };
      }
    },

    async poll(): Promise<PollResult> { return { state: "failed", error: providerError("unknown", undefined, "unknown") }; },
    classifyError(err: unknown) { return err instanceof ProviderFailure ? err.error : classifyNetworkError(err); },
  };
}
