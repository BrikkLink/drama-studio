/**
 * Adaptateur Cloudflare Workers AI — images (FLUX.1 schnell).
 * DÉSACTIVÉ par défaut : n'est créé que si REAL_PROVIDERS contient « cloudflare ». En phase 4.4, il n'a été exécuté
 * QUE contre un faux serveur local (tests de contrat) : aucune clé réelle, aucun appel réel.
 *
 * Documentation vérifiée le 13/12/2026 :
 *  - appel : POST https://api.cloudflare.com/client/v4/accounts/{account_id}/ai/run/@cf/black-forest-labs/flux-1-schnell
 *            Authorization: Bearer <jeton>, corps { prompt (1–2048 car.), steps (≤ 8, défaut 4) }
 *            réponse { success, result: { image: <JPEG en base64> }, errors: [{ code, message }] }
 *  - erreurs : 3036 (429) allocation gratuite quotidienne épuisée ; 3040 (429) capacité dépassée, réessayer ;
 *              3007/3008 (408) délai ; 5007/3042 modèle invalide ; 3006 (413) requête trop grande ; 5035 offre payante requise
 *  - limites : 720 requêtes/min (texte → image) ; 10 000 neurones/jour gratuits
 *  - prix : 4,80 neurones par tuile 512×512 + 9,60 par étape ; 0,011 $ / 1 000 neurones au-delà de l'allocation (Workers Paid)
 *  - vérification de la clé sans génération : GET …/accounts/{account_id}/ai/models/search
 */
import { providerError } from "./errors.js";
import { call, classifyNetworkError, classifyStatus, fail, readLimited, safeJson, ProviderFailure, type HttpDeps } from "./http.js";
import type { Credential, GenerationInput, GenerationProvider, HealthStatus, ModelSpec, PollResult, ProviderError, SubmitResult } from "./types.js";

const API = "https://api.cloudflare.com";
const MODEL_PATH = "@cf/black-forest-labs/flux-1-schnell";
const DOCS = "https://developers.cloudflare.com/workers-ai/models/flux-1-schnell/";
/*
 * 2ᵉ modèle (15/12/2026) : Leonardo Lucid Origin — le seul des deux à accepter largeur et hauteur (formats vertical /
 * horizontal, indispensables pour une image clé de vidéo 9:16). Fiche relevée le 15/12/2026 : prompt (requis), guidance
 * (0–10, 4,5 par défaut), seed, width / height (≤ 2500, 1120 par défaut), steps / num_steps (1–40) ; réponse : image en base64 ;
 * tarif : 0,007 $ par tuile 512×512 + 0,000132 $ par étape. On n'envoie PAS le nombre d'étapes (la fiche liste deux noms
 * sans dire lequel est lu) : le défaut du modèle s'applique ; l'estimation suppose 25 étapes (hypothèse prudente, à mesurer).
 */
const LUCID_PATH = "@cf/leonardo/lucid-origin";
const LUCID_DOCS = "https://developers.cloudflare.com/workers-ai/models/lucid-origin/";
const LUCID_USD_PER_TILE = 0.007;
const LUCID_USD_PER_STEP = 0.000132;
const LUCID_ASSUMED_STEPS = 25;
/** Formats proposés (multiples de 64, petit côté 576 px : rapide, et assez pour une image clé 720p). */
const LUCID_SIZES: Record<string, { w: number; h: number }> = {
  "9:16": { w: 576, h: 1024 }, "16:9": { w: 1024, h: 576 }, "1:1": { w: 1024, h: 1024 }, "4:5": { w: 832, h: 1024 },
};
const PRICING_URL = "https://developers.cloudflare.com/workers-ai/platform/pricing/";
// Tarif publié (USD) : par tuile 512×512 et par étape. Sortie supposée 1024×1024 = 4 tuiles (à mesurer avant activation).
const USD_PER_TILE = 0.0000528;
const USD_PER_STEP = 0.0001056;
const TILES = 4;
const MAX_PROMPT = 2048;

const model: ModelSpec = {
  id: "flux-1-schnell", label: "FLUX.1 schnell (Cloudflare)", kind: "image", async: false,
  inputs: { text: true, imageRefs: 0, audio: false },
  outputs: { formats: ["jpg"], aspectRatios: ["1:1"] },
  pricing: { currency: "USD", unit: "image", amount: Math.round((TILES * USD_PER_TILE + 4 * USD_PER_STEP) * 1e7) / 1e7, source: PRICING_URL },
};

const lucid: ModelSpec = {
  id: "lucid-origin", label: "Lucid Origin (Cloudflare) — vertical / horizontal", kind: "image", async: false,
  inputs: { text: true, imageRefs: 0, audio: false },
  outputs: { formats: ["jpg", "png"], aspectRatios: Object.keys(LUCID_SIZES) },
  pricing: { currency: "USD", unit: "image", amount: lucidCost("9:16"), source: PRICING_URL },
};
function lucidCost(ratio: string) {
  const { w, h } = LUCID_SIZES[ratio] ?? LUCID_SIZES["9:16"]!;
  const tiles = Math.ceil(w / 512) * Math.ceil(h / 512);
  return Math.round((tiles * LUCID_USD_PER_TILE + LUCID_ASSUMED_STEPS * LUCID_USD_PER_STEP) * 1e7) / 1e7;
}
/** Format demandé (paramètre « aspect_ratio ») ; null = invalide pour ce modèle. */
const ratioOf = (input: GenerationInput, allowed: string[], fallback: string) => {
  const r = input.params?.aspect_ratio;
  if (r === undefined || r === null || r === "") return fallback;
  return typeof r === "string" && allowed.includes(r) ? r : null;
};
/** Type réel d'après les premiers octets (le modèle peut renvoyer du JPEG ou du PNG). */
const sniff = (b: Uint8Array) => b[0] === 0x89 && b[1] === 0x50 ? "image/png" : b[0] === 0xff && b[1] === 0xd8 ? "image/jpeg" : null;

const stepsOf = (input: GenerationInput) => {
  const s = Number(input.params?.steps ?? 4);
  return Number.isInteger(s) && s >= 1 && s <= 8 ? s : null;
};

function classifyCloudflare(status: number, body: unknown, retryAfter: string | null): ProviderError {
  const codes = Array.isArray((body as { errors?: unknown })?.errors)
    ? ((body as { errors: Array<{ code?: unknown }> }).errors).map((e) => Number(e.code)) : [];
  if (codes.includes(3036)) return providerError("quota_exhausted", undefined, "not_executed");
  if (codes.includes(3040)) {
    const ra = retryAfter && /^\d{1,5}$/.test(retryAfter) ? Number(retryAfter) : 10;
    return providerError("rate_limited", ra, "not_executed");
  }
  if (codes.includes(3007) || codes.includes(3008)) return providerError("timeout", undefined, "unknown");
  if (codes.includes(5035)) return providerError("insufficient_credits", undefined, "not_executed");
  if (codes.includes(3023)) return providerError("auth_invalid", undefined, "not_executed");
  return classifyStatus(status, retryAfter);
}

export function createCloudflareProvider(deps: HttpDeps): GenerationProvider {
  const base = (cred: Credential) => {
    if (!cred.accountId || !/^[a-f0-9]{32}$/.test(cred.accountId)) throw fail("auth_invalid", "not_executed");
    return `${API}/client/v4/accounts/${cred.accountId}`;
  };
  const headers = (cred: Credential) => ({ authorization: `Bearer ${cred.apiKey}`, "content-type": "application/json" });

  const provider: GenerationProvider = {
    manifest: {
      id: "cloudflare", label: "Cloudflare Workers AI", kinds: ["image"], auth: "account_and_key", simulated: false, models: [model, lucid],
      credentialFields: [
        { name: "accountId", label: "Account ID Cloudflare", secret: false, pattern: "^[a-f0-9]{32}$", help: "32 caractères, visible dans le tableau de bord Cloudflare" },
        { name: "apiKey", label: "Jeton d'API (Workers AI)", secret: true, pattern: "^[A-Za-z0-9_-]{30,80}$", help: "Jeton limité à Workers AI (lecture + modification)" },
      ],
      supportsIdempotency: false, supportsCancel: false,
      // Synchrone : rien n'est débité avant la réponse (un échec ne laisse aucun débit à rembourser).
      billing: { chargedAtSubmit: false, failedTaskRefund: "not_applicable", refundConfirmation: "none" },
      capabilities: { async: false, referenceImages: false, progress: false, reportsActualCost: false, freeConnectionCheck: true },
      limits: {
        maxPromptChars: MAX_PROMPT, maxOutputsPerRequest: 1, requestsPerMinute: 720, freeAllocation: "10 000 neurones par jour (remis à zéro à 0 h UTC)",
        requestTimeoutSec: Math.round(deps.timeoutMs / 1000), maxResultBytes: deps.maxResponseBytes, minPollIntervalSec: null,
      },
      network: { hosts: ["api.cloudflare.com"] },
      usageTerms: "Conditions de Black Forest Labs liées par Cloudflare (bfl.ai/legal/terms-of-service) ; poids du modèle sous licence Apache-2.0 (usage commercial permis selon la fiche du modèle) ; Cloudflare : rétention des données nulle",
      notes: [
        "Pas d'idempotence : une réponse perdue donne « résultat inconnu », jamais un renvoi automatique",
        "Pas d'images de référence : la cohérence repose sur le texte du prompt",
        "FLUX.1 schnell : image carrée uniquement (aucun paramètre de format ; un autre format est refusé avant envoi) ; Lucid Origin : 9:16, 16:9, 1:1, 4:5",
        "Offre Workers Free : rien n'est facturé, l'allocation épuisée renvoie une erreur ; l'estimation est au tarif Workers Paid",
        "Coût réel non renvoyé par l'API : coût constaté = estimation publiée",
      ],
      evidence: {
        confirmed: [
          { fact: "POST /client/v4/accounts/{account_id}/ai/run/@cf/black-forest-labs/flux-1-schnell, Authorization: Bearer", source: DOCS, checkedAt: "2026-12-14" },
          { fact: "prompt 1 à 2048 caractères ; steps ≤ 8, 4 par défaut ; aucun paramètre largeur/hauteur", source: DOCS, checkedAt: "2026-12-14" },
          { fact: "réponse : image en base64 (exemples officiels en image/jpeg)", source: DOCS, checkedAt: "2026-12-14" },
          { fact: "0,0000528 $ par tuile 512×512 et 0,0001056 $ par étape (4,80 et 9,60 neurones)", source: PRICING_URL, checkedAt: "2026-12-14" },
          { fact: "10 000 neurones gratuits par jour (Free et Paid), remis à zéro à 0 h UTC ; au-delà : 0,011 $/1 000 neurones sur Workers Paid, erreur sur Workers Free", source: PRICING_URL, checkedAt: "2026-12-14" },
          { fact: "Lucid Origin : prompt, guidance 0–10, seed, width/height ≤ 2500 (1120 par défaut), steps 1–40 ; image en base64 ; 0,007 $/tuile 512×512 + 0,000132 $/étape", source: LUCID_DOCS, checkedAt: "2026-12-15" },
          { fact: "720 requêtes/min pour le texte → image", source: "https://developers.cloudflare.com/workers-ai/platform/limits/", checkedAt: "2026-12-13" },
          { fact: "codes d'erreur 3036, 3040, 3007, 3008, 5007, 3042, 3006, 5035, 3023", source: "https://developers.cloudflare.com/workers-ai/platform/errors/", checkedAt: "2026-12-13" },
          { fact: "vérification de clé sans génération : GET …/ai/models/search", source: "https://developers.cloudflare.com/api/resources/ai/subresources/models/methods/list/", checkedAt: "2026-12-13" },
        ],
        assumptions: [
          "Sortie de 1024×1024 (4 tuiles) pour l'estimation : la taille n'est pas documentée, à mesurer au premier vrai appel",
          "Le coût calculé suppose l'offre Workers Paid ; sur Workers Free le coût réel est 0 (dans l'allocation) ou la demande est refusée",
          "Le paramètre seed des exemples n'est pas transmis (absent de la liste officielle des paramètres)",
          "Lucid Origin : enveloppe de réponse supposée identique (success, result.image) ; nombre d'étapes par défaut inconnu, estimation sur 25",
        ],
      },
      docsUrl: DOCS, verifiedAt: "2026-12-13",
    },

    async checkConnection(cred: Credential): Promise<HealthStatus> {
      try {
        const res = await call(deps, `${base(cred)}/ai/models/search?per_page=1`, { method: "GET", headers: headers(cred) });
        const body = safeJson(await readLimited(res, 256 * 1024));
        if (res.ok && (body as { success?: unknown })?.success === true) return { ok: true };
        return { ok: false, error: classifyCloudflare(res.status, body, res.headers.get("retry-after")) };
      } catch (e) { return { ok: false, error: classifyNetworkError(e) }; }
    },

    estimate(input: GenerationInput) {
      if (input.modelId === lucid.id) {
        const r = ratioOf(input, Object.keys(LUCID_SIZES), "9:16");
        return r ? { currency: "USD", amount: lucidCost(r), unit: "image", quantity: 1 } : null;
      }
      if (input.modelId !== model.id) return null;
      const steps = stepsOf(input) ?? 4;
      const amount = Math.round((TILES * USD_PER_TILE + steps * USD_PER_STEP) * 1e7) / 1e7;
      return { currency: "USD", amount, unit: "image", quantity: 1 };
    },

    async submit(cred: Credential, input: GenerationInput): Promise<SubmitResult> {
      // Contrôles AVANT tout envoi : rien n'est exécuté si la demande est invalide.
      const invalid = { state: "failed", error: providerError("invalid_params", undefined, "not_executed") } as const;
      if (input.prompt.length < 1 || input.prompt.length > MAX_PROMPT) return invalid;
      let path: string; let payload: Record<string, unknown>;
      if (input.modelId === lucid.id) {
        const r = ratioOf(input, Object.keys(LUCID_SIZES), "9:16");
        if (!r) return invalid;
        const { w, h } = LUCID_SIZES[r]!;
        path = LUCID_PATH; payload = { prompt: input.prompt, width: w, height: h };
      } else if (input.modelId === model.id) {
        const steps = stepsOf(input);
        // FLUX.1 schnell ne sait faire que du carré : un autre format est refusé plutôt qu'ignoré en silence.
        if (steps === null || ratioOf(input, ["1:1"], "1:1") === null) return invalid;
        path = MODEL_PATH; payload = { prompt: input.prompt, steps };
      } else return invalid;
      try {
        const res = await call(deps, `${base(cred)}/ai/run/${path}`, {
          method: "POST", headers: headers(cred), body: JSON.stringify(payload),
        });
        // Base64 : ~4/3 de la taille du fichier, plus l'enveloppe JSON.
        const raw = await readLimited(res, Math.ceil(deps.maxResponseBytes * 1.4) + 64 * 1024);
        const body = safeJson(raw) as { success?: unknown; result?: { image?: unknown } } | undefined;
        if (!res.ok) return { state: "failed", error: classifyCloudflare(res.status, body, res.headers.get("retry-after")) };
        if (!body || body.success !== true) {
          // 200 sans enveloppe valide : traité mais inexploitable.
          return { state: "failed", error: body ? classifyCloudflare(500, body, null) : providerError("invalid_result", undefined, "executed") };
        }
        const b64 = body.result?.image;
        if (typeof b64 !== "string" || b64.length === 0) return { state: "failed", error: providerError("incomplete_result", undefined, "executed") };
        if (!/^[A-Za-z0-9+/]+={0,2}$/.test(b64)) return { state: "failed", error: providerError("invalid_result", undefined, "executed") };
        const bytes = Uint8Array.from(Buffer.from(b64, "base64"));
        if (bytes.byteLength === 0 || bytes.byteLength > deps.maxResponseBytes) return { state: "failed", error: providerError("invalid_result", undefined, "executed") };
        const mime = sniff(bytes);
        if (!mime) return { state: "failed", error: providerError("invalid_result", undefined, "executed") };
        return { state: "done", files: [{ mime, bytes }] };
      } catch (e) {
        return { state: "failed", error: classifyNetworkError(e) };
      }
    },

    async poll(): Promise<PollResult> {
      // Modèle synchrone : rien à interroger.
      return { state: "failed", error: providerError("unknown", undefined, "unknown") };
    },

    classifyError(err: unknown) {
      return err instanceof ProviderFailure ? err.error : classifyNetworkError(err);
    },
  };
  return provider;
}
