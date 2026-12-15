/**
 * Adaptateur PixVerse — vidéo (texte → vidéo et image → vidéo), modèle V6, tâches ASYNCHRONES suivies par le moteur.
 * DÉSACTIVÉ par défaut (REAL_PROVIDERS) ; phase 4.5 : exécuté UNIQUEMENT contre un faux serveur local.
 *
 * Documentation officielle lue le 14/12/2026 (docs.platform.pixverse.ai) :
 *  - base https://app-api.pixverse.ai ; en-têtes API-KEY et Ai-trace-id (UUID NEUF par requête) ;
 *    « Ai-trace-id est un identifiant de traçage, PAS une clé d'idempotence : le réutiliser peut créer une autre tâche » ;
 *  - POST /openapi/v2/video/text/generate { model, prompt ≤ 5000, duration 1–15, quality, aspect_ratio, seed? }
 *  - POST /openapi/v2/image/upload (multipart « image », JPEG/PNG/WebP < 20 Mo, ≤ 10 000 px) → Resp.img_id
 *  - POST /openapi/v2/video/img/generate { model, prompt ≤ 2048, duration, quality, img_id } (pas d'aspect_ratio)
 *  - réponse de création : ErrCode 0, Resp.video_id, Resp.credits (« valeur de la requête » ; le relevé du compte fait foi)
 *  - GET /openapi/v2/video/result/{video_id} : status 1 terminé (Resp.url), 5 en cours (interroger toutes les 3–5 s),
 *    7 refus de modération, 8 échec ; ErrCode ≠ 0 = erreur même en HTTP 200
 *  - GET /openapi/v2/account/balance : lecture seule, ne crée aucune tâche (vérification de la clé)
 *  - tarifs V6 (son coupé) : 5 / 7 / 9 / 18 crédits par seconde en 360p / 540p / 720p / 1080p ; 200 crédits = 1 $ (relevé le 15/12/2026, 225 auparavant)
 *
 * Revérifié le 14/12/2026 (phase 4.5 bis) :
 *  - CONTRADICTION dans la doc officielle : la page « Quick Start » dit que l'Ai-trace-id n'est PAS une clé d'idempotence
 *    (« Reusing it may create another task »), la page « PixVerse-api-llm.txt » dit que le réutiliser renvoie le résultat
 *    précédent. On retient la version PRUDENTE (aucune idempotence) tant que PixVerse ne l'a pas clarifié.
 *  - Hôte des vidéos NON documenté par PixVerse (son exemple utilise « media.example.com ») ; les exemples officiels de
 *    Cloudflare pour les modèles PixVerse montrent « media.pixverse.ai ». → hypothèse, téléchargement limité à *.pixverse.ai.
 *  - Aucune route d'annulation documentée → supportsCancel = false.
 *  - Remboursement : « pour une tâche échouée, vérifier l'écriture de remboursement et le solde rétabli ; les remboursements
 *    peuvent être différés ; le relevé du compte fait foi ». Le relevé d'usage (POST /openapi/v2/account/billing/usage-detail)
 *    ne documente que des débits (event_type « consume ») → un remboursement ne peut être confirmé QUE par l'utilisateur.
 */
import { randomUUID } from "node:crypto";
import { providerError } from "./errors.js";
import { call, classifyNetworkError, classifyStatus, discardDownloadFiles, downloadToFile, fail, readLimited, safeJson, ProviderFailure, type HttpDeps } from "./http.js";
import type {
  Credential, GenerationInput, GenerationProvider, HealthStatus, ModelSpec, PollResult, ProviderError, SubmitResult, VideoParams, VideoResolution,
} from "./types.js";

const API = "https://app-api.pixverse.ai";
const DOCS = "https://docs.platform.pixverse.ai";
const CHECKED = "2026-12-14";
const MODEL = "v6";
const CREDITS_PER_SEC: Record<VideoResolution, number> = { "360p": 5, "540p": 7, "720p": 9, "1080p": 18 };
const CREDITS_PER_USD = 200; // page « PixVerse API Pricing », relevée le 15/12/2026 (225 jusqu'au 14/12)
/** Hôtes autorisés pour TÉLÉCHARGER un résultat (l'URL vient d'une réponse : jamais un hôte arbitraire). */
const MEDIA_HOST_SUFFIXES = [".pixverse.ai"];
const MAX_TEXT_PROMPT = 5000;
const MAX_IMAGE_PROMPT = 2048;
const MAX_UPLOAD_BYTES = 20 * 1024 * 1024;

const model: ModelSpec = {
  id: MODEL, label: "PixVerse V6 (son coupé)", kind: "video", async: true,
  inputs: { text: true, imageRefs: 1, audio: false },
  outputs: { formats: ["mp4"], aspectRatios: ["16:9", "9:16", "1:1", "4:3", "3:4", "2:3", "3:2", "21:9"], maxDurationSec: 15 },
  video: {
    textToVideo: true, imageToVideo: true,
    durationsSec: Array.from({ length: 15 }, (_, i) => i + 1), defaultDurationSec: 5,
    resolutions: ["360p", "540p", "720p", "1080p"], defaultResolution: "720p",
    aspectRatios: ["9:16", "16:9", "1:1", "4:3", "3:4", "2:3", "3:2", "21:9"], defaultAspectRatio: "9:16",
  },
  // Prix de référence publié (720p, par seconde) ; l'estimation réelle dépend de la durée et de la résolution choisies.
  pricing: { currency: "USD", unit: "second", amount: Math.round((CREDITS_PER_SEC["720p"] / CREDITS_PER_USD) * 1e7) / 1e7, source: `${DOCS}/pixverse-api-pricing-2394995m0` },
};

/** Options normalisées du studio → valeurs PixVerse (refus AVANT tout envoi si hors limites documentées). */
export function pixverseOptions(input: GenerationInput) {
  const p = (input.params ?? {}) as VideoParams;
  const v = model.video!;
  const duration = Number(p.duration_sec ?? v.defaultDurationSec);
  const quality = (p.resolution ?? v.defaultResolution) as VideoResolution;
  const aspect = p.aspect_ratio ?? v.defaultAspectRatio;
  const ok = Number.isInteger(duration) && v.durationsSec.includes(duration) && v.resolutions.includes(quality) && v.aspectRatios.includes(aspect);
  const image = p.video_mode !== "text" && (input.referenceImages?.length ?? 0) > 0;
  return { ok, duration, quality, aspect, image };
}

const AUTH = new Set([10001, 10002, 10003, 10004, 10005, 400009, 400012, 500307]);
const PARAMS = new Set([400, 400011, 400013, 400017, 400018, 400019, 400032, 4000012, 500008, 500058, 500085, 701009, 500020]);
const IMAGE = new Set([500030, 500031, 500032, 500033, 500041, 500042, 500047]);
const MODERATION = new Set([500052, 500054, 500063]);
const BUSY = new Set([500044, 712008, 500069]);

/** ErrCode PixVerse (documenté) → erreur du studio. À la CRÉATION : refus avant traitement = rien d'exécuté. */
export function classifyPixverse(errCode: number, httpStatus: number, retryAfter: string | null): ProviderError {
  if (errCode === 0 && httpStatus >= 400) return classifyStatus(httpStatus, retryAfter);
  if (AUTH.has(errCode)) return providerError("auth_invalid", undefined, "not_executed");
  if (errCode === 500090) return providerError("insufficient_credits", undefined, "not_executed");
  if (MODERATION.has(errCode)) return providerError("content_refused", undefined, "not_executed");
  if (PARAMS.has(errCode) || IMAGE.has(errCode)) return providerError("invalid_params", undefined, "not_executed");
  if (BUSY.has(errCode)) return providerError("rate_limited", 15, "not_executed");
  if (errCode === 499001) return providerError("network", undefined, "unknown");
  // 500, 500010, 500100, 99999 et codes inconnus : issue impossible à garantir.
  return providerError("provider_5xx", undefined, "unknown");
}

export function createPixverseProvider(deps: HttpDeps & { minPollIntervalSec?: number }): GenerationProvider {
  const headers = (cred: Credential, json = true) => ({ "API-KEY": cred.apiKey, "Ai-trace-id": randomUUID(), ...(json ? { "content-type": "application/json" } : {}) });

  async function envelope(res: Response, max = 1024 * 1024) {
    const body = safeJson(await readLimited(res, max)) as { ErrCode?: unknown; Resp?: Record<string, unknown> } | undefined;
    return { body, err: typeof body?.ErrCode === "number" ? body.ErrCode : res.ok ? -1 : 0 };
  }

  async function uploadImage(cred: Credential, img: { mime: string; bytes: Uint8Array }): Promise<number> {
    if (!/^image\/(jpeg|png|webp)$/.test(img.mime) || img.bytes.byteLength === 0 || img.bytes.byteLength >= MAX_UPLOAD_BYTES) {
      throw fail("invalid_params", "not_executed");
    }
    const form = new FormData();
    form.append("image", new Blob([Buffer.from(img.bytes)], { type: img.mime }), `reference.${img.mime.split("/")[1]}`);
    const res = await call(deps, `${API}/openapi/v2/image/upload`, { method: "POST", headers: headers(cred, false), body: form });
    const { body, err } = await envelope(res);
    // L'envoi d'une image ne lance aucune génération : une erreur ici ne peut jamais être facturée.
    if (err !== 0 || !res.ok) throw new ProviderFailure({ ...classifyPixverse(err, res.status, res.headers.get("retry-after")), outcome: "not_executed" });
    const id = Number(body?.Resp?.img_id);
    if (!Number.isInteger(id) || id < 1) throw fail("invalid_result", "not_executed");
    return id;
  }

  /**
   * Télécharge le résultat SEULEMENT depuis un hôte PixVerse en HTTPS (l'URL vient d'une réponse distante), EN FLUX vers
   * un fichier temporaire, avec reprise après coupure (phase 4.5 bis). Aucune vidéo n'est gardée en mémoire.
   */
  async function download(url: unknown, remoteJobId: string) {
    let u: URL;
    try { u = new URL(String(url)); } catch { throw fail("result_download_failed", "executed"); }
    if (u.protocol !== "https:" || u.username || u.password || u.port || !MEDIA_HOST_SUFFIXES.some((s) => u.hostname.endsWith(s))) {
      // Sécurité : adresse hors des hôtes PixVerse → refus DÉFINITIF (la vidéo a été générée : coût dû). Seul le NOM d'hôte
      // est indiqué (l'URL complète peut contenir une signature) : il servira à corriger la liste lors du premier vrai test.
      const host = /^[a-z0-9.-]{1,253}$/i.test(u.hostname) ? u.hostname : "?";
      throw new ProviderFailure({ ...providerError("invalid_result", undefined, "executed"), retryable: false, message: `Adresse du résultat refusée : hôte « ${host} » non autorisé (hôtes acceptés : *.pixverse.ai)` });
    }
    return downloadToFile(deps, u.toString(), `pixverse-${remoteJobId}`);
  }

  const provider: GenerationProvider = {
    manifest: {
      id: "pixverse", label: "PixVerse", kinds: ["video"], auth: "api_key", simulated: false, models: [model],
      credentialFields: [{ name: "apiKey", label: "Clé API PixVerse", secret: true, pattern: "^[A-Za-z0-9_-]{16,200}$", help: "Clé créée dans la console de la plateforme API PixVerse" }],
      supportsIdempotency: false, supportsCancel: false,
      // Débit à la création (Resp.credits) ; tâche échouée : remboursement POSSIBLE, à confirmer dans le relevé.
      billing: { chargedAtSubmit: true, failedTaskRefund: "possible", refundConfirmation: "manual" },
      capabilities: { async: true, referenceImages: true, progress: false, reportsActualCost: true, freeConnectionCheck: true },
      limits: {
        maxPromptChars: MAX_TEXT_PROMPT, maxOutputsPerRequest: 1, requestsPerMinute: null,
        freeAllocation: null, requestTimeoutSec: Math.round(deps.timeoutMs / 1000), maxResultBytes: deps.maxResponseBytes,
        minPollIntervalSec: deps.minPollIntervalSec ?? 3,
      },
      network: { hosts: ["app-api.pixverse.ai", "*.pixverse.ai (téléchargement du résultat — hôte exact non documenté par PixVerse)"] },
      usageTerms: "Conditions de la plateforme API PixVerse (à relire avant tout usage commercial) ; crédits prépayés, le relevé du compte fait foi",
      notes: [
        "Pas d'idempotence (Ai-trace-id n'en est pas une) : une réponse perdue à la création donne « résultat inconnu », jamais un renvoi automatique",
        "Image → vidéo : la 1re image de référence VALIDÉE est envoyée (copie), jamais modifiée ; le format suit cette image",
        "Le nombre de tâches simultanées dépend de l'offre du compte (code 500044 si dépassé : nouvel essai plus tard)",
        "Échec (statut 8) ou refus de modération (7) : le débit annoncé reste compté ; remboursement « inconnu » tant que tu ne l'as pas constaté dans le relevé PixVerse",
        "Pas d'annulation chez PixVerse : annuler arrête le suivi local, le studio observe ensuite la tâche (lecture seule) pour savoir si elle s'est terminée et a été facturée",
        "Vidéos téléchargées en flux sur disque, avec reprise après coupure (jamais entières en mémoire)",
      ],
      evidence: {
        confirmed: [
          { fact: "Base https://app-api.pixverse.ai, en-têtes API-KEY et Ai-trace-id (UUID neuf à chaque requête)", source: `${DOCS}/quick-start-2394985m0`, checkedAt: CHECKED },
          { fact: "Quick Start : Ai-trace-id n'est PAS une clé d'idempotence ; le réutiliser peut créer une autre tâche ; avant de renvoyer, vérifier si la 1re requête a donné un identifiant de tâche", source: `${DOCS}/quick-start-2394985m0`, checkedAt: CHECKED },
          { fact: "CONTRADICTION : la page llm.txt dit au contraire que réutiliser l'Ai-trace-id renvoie le résultat précédent — le studio retient la version prudente (aucune idempotence)", source: `${DOCS}/pixverse-api-llm-txt-2109771m0`, checkedAt: CHECKED },
          { fact: "Résultat : « Resp.url contient l'URL finale de la vidéo » ; l'exemple officiel utilise un hôte fictif (media.example.com) : l'hôte réel n'est PAS documenté", source: `${DOCS}/query-task-status-43051212e0`, checkedAt: CHECKED },
          { fact: "Aucune route d'annulation de tâche n'est documentée (ni dans la référence API, ni dans llm.txt)", source: `${DOCS}/pixverse-api-llm-txt-2109771m0`, checkedAt: CHECKED },
          { fact: "Tâche échouée : vérifier l'écriture de remboursement et le solde rétabli ; les remboursements peuvent être différés ; le relevé du compte fait foi ; Resp.credits sert à l'estimation et au rapprochement préliminaire", source: `${DOCS}/pixverse-api-pricing-2394995m0`, checkedAt: CHECKED },
          { fact: "Relevé d'usage : POST /openapi/v2/account/billing/usage-detail (record_id, video_id, event_type, credits, created_at) ; seul event_type « consume » apparaît dans l'exemple", source: `${DOCS}/usage-deduction-query-41209884e0`, checkedAt: CHECKED },
          { fact: "Texte → vidéo : POST /openapi/v2/video/text/generate, prompt ≤ 5000, durée 1–15 s, qualité 360p/540p/720p/1080p, formats 16:9, 9:16, 4:3, 3:4, 1:1, 2:3, 3:2, 21:9", source: `${DOCS}/text-to-video-13016634e0`, checkedAt: CHECKED },
          { fact: "Image → vidéo : envoi POST /openapi/v2/image/upload (JPEG/PNG/WebP < 20 Mo, ≤ 10 000 px) puis POST /openapi/v2/video/img/generate avec img_id ; prompt ≤ 2048 ; V6 : 1–15 s", source: `${DOCS}/image-to-video-and-video-templates-13016633e0`, checkedAt: CHECKED },
          { fact: "Suivi : GET /openapi/v2/video/result/{video_id}, statut 1 terminé, 5 en cours (toutes les 3–5 s), 7 modération, 8 échec ; ErrCode ≠ 0 = erreur même en HTTP 200", source: `${DOCS}/query-task-status-43051212e0`, checkedAt: CHECKED },
          { fact: "Codes d'erreur (10001–10005 clé, 500044 simultanéité, 500090 solde insuffisant, 500052/500054/500063 modération, 712008 trop rapide…)", source: `${DOCS}/error-codes-2394992m0`, checkedAt: CHECKED },
          { fact: "V6 son coupé : 5 / 7 / 9 / 18 crédits par seconde (360p / 540p / 720p / 1080p) ; 200 crédits = 1 $ (relevé le 15/12/2026) ; Resp.credits à la création, le relevé du compte fait foi", source: `${DOCS}/pixverse-api-pricing-2394995m0`, checkedAt: CHECKED },
          { fact: "Solde : GET /openapi/v2/account/balance, lecture seule, ne crée aucune tâche", source: `${DOCS}/get-account-balance-13778057e0`, checkedAt: CHECKED },
        ],
        assumptions: [
          "Hôte de téléchargement des vidéos : « media.pixverse.ai » vu dans les exemples officiels de CLOUDFLARE pour les modèles PixVerse, pas dans la doc de l'API PixVerse ; le studio accepte *.pixverse.ai et refuse toute autre adresse (refus affiché avec le nom d'hôte)",
          "Le serveur des vidéos répond sans redirection et accepte la reprise (Range + ETag) ; sinon le téléchargement repart de zéro à chaque coupure",
          "Le débit a lieu dès la création (déduit de « solde rétabli » après un échec) ; un refus de modération (statut 7) est traité comme un échec (débit possible, remboursement à confirmer)",
          "Le type d'écriture « remboursement » du relevé d'usage n'est pas documenté : aucune confirmation automatique",
          "Format de la clé API (16 à 200 caractères alphanumériques) : non documenté",
          "Le format de sortie en image → vidéo suit l'image envoyée (le paramètre aspect_ratio n'existe pas pour cet appel)",
          "Offres gratuites, promotions et forfaits peuvent rendre le coût réel inférieur au tarif publié",
        ],
      },
      docsUrl: DOCS, verifiedAt: CHECKED,
    },

    async checkConnection(cred: Credential): Promise<HealthStatus> {
      try {
        const res = await call(deps, `${API}/openapi/v2/account/balance`, { method: "GET", headers: headers(cred, false) });
        const { body, err } = await envelope(res);
        if (res.ok && err === 0 && body?.Resp) return { ok: true };
        return { ok: false, error: classifyPixverse(err, res.status, res.headers.get("retry-after")) };
      } catch (e) { return { ok: false, error: classifyNetworkError(e) }; }
    },

    estimate(input: GenerationInput) {
      if (input.modelId !== MODEL) return null;
      const o = pixverseOptions(input);
      if (!o.ok) return null;
      const credits = CREDITS_PER_SEC[o.quality] * o.duration;
      return { currency: "USD", amount: Math.round((credits / CREDITS_PER_USD) * 1e7) / 1e7, unit: "second", quantity: o.duration };
    },

    async submit(cred: Credential, input: GenerationInput): Promise<SubmitResult> {
      const o = pixverseOptions(input);
      const max = o.image ? MAX_IMAGE_PROMPT : MAX_TEXT_PROMPT;
      if (input.modelId !== MODEL || !o.ok || input.prompt.length < 1 || input.prompt.length > max) {
        return { state: "failed", error: providerError("invalid_params", undefined, "not_executed") };
      }
      try {
        let path: string; let body: Record<string, unknown>;
        if (o.image) {
          const imgId = await uploadImage(cred, input.referenceImages![0]!);
          path = "/openapi/v2/video/img/generate";
          body = { model: MODEL, prompt: input.prompt, duration: o.duration, quality: o.quality, img_id: imgId };
        } else {
          path = "/openapi/v2/video/text/generate";
          body = { model: MODEL, prompt: input.prompt, duration: o.duration, quality: o.quality, aspect_ratio: o.aspect };
        }
        const res = await call(deps, `${API}${path}`, { method: "POST", headers: headers(cred), body: JSON.stringify(body) });
        const { body: env, err } = await envelope(res);
        if (!res.ok || err !== 0) return { state: "failed", error: classifyPixverse(err, res.status, res.headers.get("retry-after")) };
        const id = Number(env?.Resp?.video_id);
        // Acceptée sans identifiant : la tâche existe peut-être, impossible de la suivre → issue inconnue.
        if (!Number.isInteger(id) || id < 1) return { state: "failed", error: providerError("incomplete_result", undefined, "unknown") };
        const credits = Number(env?.Resp?.credits);
        return { state: "queued", remoteJobId: String(id), ...(Number.isFinite(credits) && credits >= 0 ? { cost: { currency: "USD", amount: Math.round((credits / CREDITS_PER_USD) * 1e7) / 1e7 } } : {}) };
      } catch (e) {
        return { state: "failed", error: classifyNetworkError(e) };
      }
    },

    async poll(cred: Credential, remoteJobId: string): Promise<PollResult> {
      if (!/^\d{1,20}$/.test(remoteJobId)) return { state: "failed", error: providerError("invalid_params") };
      try {
        const res = await call(deps, `${API}/openapi/v2/video/result/${remoteJobId}`, { method: "GET", headers: headers(cred, false) });
        const { body, err } = await envelope(res);
        if (!res.ok || err !== 0) {
          const e = classifyPixverse(err, res.status, res.headers.get("retry-after"));
          // Une interrogation est une simple lecture : une erreur temporaire n'a aucun effet chez le fournisseur.
          return { state: "failed", error: { ...e, outcome: undefined } };
        }
        const status = Number(body?.Resp?.status);
        if (status === 5) return { state: "running" };
        if (status === 7) return { state: "failed", error: providerError("content_refused") };
        if (status === 8) return { state: "failed", error: providerError("provider_5xx") };
        if (status !== 1) return { state: "failed", error: providerError("unknown") };
        if (!body?.Resp?.url) return { state: "failed", error: providerError("incomplete_result") };
        const file = await download(body.Resp.url, remoteJobId);
        return { state: "done", files: [{ mime: "video/mp4", path: file.path, size: file.size }] };
      } catch (e) {
        if (e instanceof ProviderFailure) return { state: "failed", error: e.error }; // téléchargement : la vidéo existe (exécutée)
        // Lecture de l'état impossible (réseau) : simple lecture, sans effet chez le fournisseur → on réinterrogera.
        return { state: "failed", error: { ...providerError("result_download_failed"), message: "Interrogation impossible pour le moment" } };
      }
    },

    async discardDownload(remoteJobId: string) {
      if (/^\d{1,20}$/.test(remoteJobId)) await discardDownloadFiles(deps.downloadDir, `pixverse-${remoteJobId}`);
    },

    classifyError(err: unknown) { return err instanceof ProviderFailure ? err.error : classifyNetworkError(err); },
  };
  return provider;
}

/** Pour les tests : tarif attendu (crédits → $). */
export const pixverseCreditsPerSecond = CREDITS_PER_SEC;
