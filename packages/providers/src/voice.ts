/**
 * Phase 4.6 — voix : architecture INDÉPENDANTE du moteur vocal.
 *
 * Le studio ne parle à aucun moteur directement. Il lance un « exécutant » (programme local) avec un protocole fixe,
 * « drama-voice/1 » : une requête JSON sur l'entrée standard, un fichier WAV écrit à l'emplacement imposé, une ligne
 * JSON de réponse sur la sortie standard. Kokoro, Piper ou tout autre moteur = un exécutant différent + une déclaration
 * (voix, langues, accents, réglages, licences). Remplacer ou ajouter un moteur ne touche ni le moteur de production,
 * ni l'Asset Vault, ni l'interface.
 *
 * Sécurité de l'exécution :
 *  - commande et arguments FIXÉS par la configuration du serveur (jamais par une requête), lancés SANS shell ;
 *  - environnement réduit (PATH, LANG), dossier de travail dédié, délai maximal puis arrêt forcé (SIGKILL) ;
 *  - le texte et les réglages passent uniquement par l'entrée standard (aucune injection d'argument possible) ;
 *  - sortie standard et erreurs bornées ; fichier produit contrôlé (en-tête WAV, taille maximale) avant import.
 *
 * Phase 4.6 : AUCUN moteur réel n'est installé ni exécuté. Les tests utilisent un FAUX exécutable.
 */
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, open, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { providerError } from "./errors.js";
import { ProviderFailure } from "./http.js";
import type {
  Credential, DeclaredVoice, GenerationInput, GenerationProvider, ModelSpec, PollResult, ProviderError, ProviderManifest,
  SubmitResult, VoiceParams, VoiceSpec,
} from "./types.js";

export const VOICE_PROTOCOL = "drama-voice/1";

export interface VoiceRunnerConfig {
  /** Chemin ABSOLU de l'exécutant (configuration serveur). */
  command: string;
  /** Arguments fixes (configuration serveur). */
  args: string[];
  /** Dossier des fichiers temporaires produits (même disque que le stockage). */
  workDir: string;
  timeoutMs: number;
  maxOutputBytes: number;
}

/** Erreurs de validation communes à tous les moteurs vocaux (avant toute exécution). */
export function checkVoiceParams(spec: VoiceSpec, raw: Record<string, unknown>): { ok: true; params: VoiceParams; voice: DeclaredVoice } | { ok: false; code: string; message: string } {
  const voice = spec.voices.find((v) => v.id === raw.voice_id);
  if (!voice) return { ok: false, code: "voice_unknown", message: "Voix inconnue pour ce moteur" };
  if (!voice.license) return { ok: false, code: "voice_license_unknown", message: "Licence de la voix inconnue : voix inutilisable" };
  if (raw.language !== undefined && raw.language !== voice.language) return { ok: false, code: "voice_language", message: `Cette voix ne parle que ${voice.language}` };
  const out: VoiceParams = { voice_id: voice.id, language: voice.language };
  for (const k of Object.keys(raw)) {
    if (k === "voice_id" || k === "language" || k === "voice_version_id") continue;
    if (k !== "speed" && k !== "variation") return { ok: false, code: "voice_param_unsupported", message: `Réglage « ${k} » non pris en charge` };
    const range = spec.params[k];
    if (!range) return { ok: false, code: "voice_param_unsupported", message: `Réglage « ${k} » non pris en charge par ce moteur` };
    const v = raw[k];
    if (typeof v !== "number" || !Number.isFinite(v) || v < range.min || v > range.max) return { ok: false, code: "voice_param_range", message: `« ${k} » doit être entre ${range.min} et ${range.max}` };
    out[k] = v;
  }
  return { ok: true, params: out, voice };
}

/** Contrôle minimal d'un WAV RIFF (en-tête), sans le charger entièrement. */
async function looksLikeWav(path: string): Promise<boolean> {
  const fh = await open(path, "r");
  try {
    const head = Buffer.alloc(12);
    const { bytesRead } = await fh.read(head, 0, 12, 0);
    return bytesRead === 12 && head.subarray(0, 4).toString("latin1") === "RIFF" && head.subarray(8, 12).toString("latin1") === "WAVE";
  } finally { await fh.close(); }
}

type RunnerReply = { ok: true; durationSec?: number } | { ok: false; code?: string; message?: string };
const RUNNER_CODES: Record<string, ProviderError["code"]> = {
  invalid_params: "invalid_params", voice_missing: "invalid_params", text_too_long: "invalid_params", content_refused: "content_refused",
};

/** Lance l'exécutant une fois (aucune relance ici : c'est le moteur de production qui décide). */
export async function runVoiceRunner(cfg: VoiceRunnerConfig, request: Record<string, unknown>): Promise<{ path: string; size: number }> {
  await mkdir(cfg.workDir, { recursive: true, mode: 0o700 });
  const out = join(cfg.workDir, `voice-${randomUUID()}.wav`);
  const fail = (code: ProviderError["code"], message: string, retryable?: boolean): never => {
    throw new ProviderFailure({ ...providerError(code, undefined, "not_executed"), message, ...(retryable === undefined ? {} : { retryable }) });
  };
  const child = spawn(cfg.command, cfg.args, {
    shell: false, cwd: cfg.workDir, stdio: ["pipe", "pipe", "pipe"],
    env: { PATH: "/usr/local/bin:/usr/bin:/bin", LANG: "C.UTF-8" },
  });
  let stdout = ""; let stderrBytes = 0; let killed = false;
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (d: string) => { if (stdout.length < 64 * 1024) stdout += d; });
  child.stderr.on("data", (d: Buffer) => { stderrBytes += d.length; }); // jamais renvoyé ni journalisé tel quel
  const timer = setTimeout(() => { killed = true; child.kill("SIGKILL"); }, cfg.timeoutMs);
  const exit = new Promise<number | null>((resolve, reject) => {
    child.once("error", reject);
    child.once("close", (code) => resolve(code));
  });
  child.stdin.on("error", () => undefined);
  child.stdin.end(JSON.stringify({ ...request, protocol: VOICE_PROTOCOL, output: out }));
  let code: number | null;
  try { code = await exit; } catch {
    clearTimeout(timer);
    return fail("provider_5xx", "Moteur vocal introuvable ou impossible à lancer", false);
  } finally { clearTimeout(timer); }
  const cleanup = () => rm(out, { force: true });
  if (killed) { await cleanup(); return fail("timeout", "Le moteur vocal a dépassé le délai maximal"); }
  let reply: RunnerReply | null = null;
  try { reply = JSON.parse(stdout.trim().split("\n").pop() ?? "") as RunnerReply; } catch { reply = null; }
  if (code !== 0 || !reply || reply.ok !== true) {
    await cleanup();
    const mapped = reply && reply.ok === false && reply.code ? RUNNER_CODES[reply.code] : undefined;
    if (mapped) return fail(mapped, mapped === "content_refused" ? "Texte refusé par le moteur vocal" : "Réglages refusés par le moteur vocal", false);
    return fail("provider_5xx", `Le moteur vocal a échoué${code !== 0 ? ` (code ${code})` : " (réponse illisible)"}`);
  }
  const st = await stat(out).catch(() => null);
  if (!st || st.size === 0) { await cleanup(); return fail("incomplete_result", "Le moteur vocal n'a produit aucun fichier"); }
  if (st.size > cfg.maxOutputBytes) { await cleanup(); return fail("invalid_result", "Fichier audio trop grand", false); }
  if (!(await looksLikeWav(out))) { await cleanup(); return fail("invalid_result", "Le fichier produit n'est pas un WAV"); }
  void stderrBytes;
  return { path: out, size: st.size };
}

/** Fabrique un adaptateur voix local à partir d'une déclaration et d'un exécutant. */
export function createLocalVoiceProvider(manifest: ProviderManifest, runner: VoiceRunnerConfig, translate: (p: VoiceParams) => Record<string, unknown>): GenerationProvider {
  const spec = (modelId: string): { model: ModelSpec; voice: VoiceSpec } | null => {
    const model = manifest.models.find((m) => m.id === modelId);
    return model?.voice ? { model, voice: model.voice } : null;
  };
  return {
    manifest,
    async checkConnection() { return { ok: true }; },
    // Calcul local : aucun tarif, aucun crédit. Le coût est enregistré à 0 (publié : « calcul local »).
    estimate(input: GenerationInput) {
      const s = spec(input.modelId);
      if (!s?.model.pricing) return null;
      return { currency: s.model.pricing.currency, amount: 0, unit: s.model.pricing.unit, quantity: Math.max(1, Math.ceil(input.prompt.length / 1000)) };
    },
    async submit(_cred: Credential, input: GenerationInput): Promise<SubmitResult> {
      const s = spec(input.modelId);
      if (!s) return { state: "failed", error: providerError("invalid_params", undefined, "not_executed") };
      if (input.prompt.length === 0 || input.prompt.length > s.voice.maxChars) return { state: "failed", error: { ...providerError("invalid_params", undefined, "not_executed"), message: `Texte vide ou trop long (${s.voice.maxChars} caractères max.)` } };
      const checked = checkVoiceParams(s.voice, input.params ?? {});
      if (!checked.ok) return { state: "failed", error: { ...providerError("invalid_params", undefined, "not_executed"), message: checked.message } };
      try {
        const file = await runVoiceRunner(runner, { model: s.model.id, text: input.prompt, ...translate(checked.params) });
        return { state: "done", files: [{ mime: "audio/wav", path: file.path, size: file.size }], cost: { currency: "EUR", amount: 0 } };
      } catch (e) {
        if (e instanceof ProviderFailure) return { state: "failed", error: e.error };
        return { state: "failed", error: providerError("provider_5xx", undefined, "not_executed") };
      }
    },
    async poll(): Promise<PollResult> { return { state: "failed", error: providerError("invalid_params") }; },
    classifyError(err: unknown) { return err instanceof ProviderFailure ? err.error : providerError("provider_5xx"); },
  };
}

// =============================================================================================================
//  Déclarations des moteurs candidats (vérifiées le 14/12/2026). AUCUN n'est installé ni exécuté en phase 4.6.
// =============================================================================================================

const CHECKED = "2026-12-14";
const HF_K = "https://huggingface.co/hexgrad/Kokoro-82M";
const HF_P = "https://huggingface.co/rhasspy/piper-voices/blob/main/fr/fr_FR";
const SIWIS_ATTR = "SIWIS French Speech Synthesis Database — Yamagishi, Honnet, Garner, Lazaridis (2017), University of Edinburgh, CSTR, doi:10.7488/ds/1705 — CC BY 4.0";

const base = (id: string, label: string, models: ModelSpec[], docsUrl: string, usageTerms: string, notes: string[],
  evidence: ProviderManifest["evidence"], timeoutMs: number, maxBytes: number): ProviderManifest => ({
  id, label, kinds: ["voice"], auth: "none", credentialFields: [], simulated: false, models,
  supportsIdempotency: true, // local : rien n'est facturé, relancer ne coûte rien
  supportsCancel: false,
  billing: { chargedAtSubmit: false, failedTaskRefund: "not_applicable", refundConfirmation: "none" },
  capabilities: { async: false, referenceImages: false, progress: false, reportsActualCost: true, freeConnectionCheck: true },
  limits: {
    maxPromptChars: 2000, maxOutputsPerRequest: 1, requestsPerMinute: null, freeAllocation: "Calcul local : aucun crédit",
    requestTimeoutSec: Math.round(timeoutMs / 1000), maxResultBytes: maxBytes, minPollIntervalSec: null,
  },
  network: { hosts: [] },
  usageTerms, notes, evidence, docsUrl, verifiedAt: CHECKED,
});

/** Kokoro-82M (premier candidat). Une seule voix française documentée : ff_siwis. */
export function kokoroManifest(timeoutMs: number, maxBytes: number): ProviderManifest {
  const voice: VoiceSpec = {
    voices: [{
      id: "ff_siwis", label: "Siwis (française)", language: "fr-FR", accent: null, gender: "female", sampleRateHz: null, quality: "B-",
      license: {
        id: "CC-BY-4.0", appliesTo: "corpus d'entraînement de la voix (SIWIS) — les poids du modèle sont, eux, sous Apache-2.0",
        attribution: SIWIS_ATTR, source: `${HF_K}/blob/main/VOICES.md`, checkedAt: CHECKED, status: "partial",
        warnings: [
          "VOICES.md indique seulement « CC BY » pour ff_siwis ; la version 4.0 vient du README du corpus (copie publiée par un tiers)",
          "Le document « End-user Licence » officiel d'Édimbourg n'a pas pu être lu : à confirmer avant tout usage commercial",
        ],
      },
    }],
    params: { speed: { min: 0.5, max: 2, step: 0.05, default: 1 } },
    notExposed: [
      { name: "mélange de voix", reason: "documenté (voix séparées par des virgules, moyenne des voix) mais change l'identité vocale et mélange les licences : non proposé" },
    ],
    maxChars: 2000, outputFormat: "wav",
  };
  return base("kokoro", "Kokoro-82M (local)", [{
    id: "kokoro-82m-v1.0", label: "Kokoro-82M v1.0", kind: "voice", inputs: { text: true, imageRefs: 0, audio: false },
    outputs: { formats: ["wav"] }, voice, async: false,
    pricing: { currency: "EUR", unit: "1k_chars", amount: 0, source: "calcul local (aucun tarif)" },
  }], HF_K,
  "Poids Apache-2.0 ; bibliothèque kokoro Apache-2.0 ; misaki Apache-2.0. Le FRANÇAIS passe par espeak-ng (GPL-3.0 ou ultérieure) — à garder dans un programme séparé. Chaque voix a sa propre licence (voir la voix).",
  [
    "Non installé, jamais exécuté en phase 4.6 (faux exécutable en test)",
    "Français = espeak-ng obligatoire (GPL) : l'exécutant reste un programme séparé du studio",
    "Faisabilité ARM (Oracle Ampere) : voir docs/VOICE_ENGINES.md — à valider par un essai réel avant activation",
  ],
  {
    confirmed: [
      { fact: "Poids sous licence Apache-2.0 ; v1.0 (27/01/2025) : 54 voix, 8 langues", source: HF_K, checkedAt: CHECKED },
      { fact: "Données d'entraînement : audio sous licences permissives / non protégé ; SIWIS (<11 h) en CC BY", source: HF_K, checkedAt: CHECKED },
      { fact: "Voix française unique : ff_siwis (femme), qualité visée B, note globale B-, <11 h d'entraînement", source: `${HF_K}/blob/main/VOICES.md`, checkedAt: CHECKED },
      { fact: "Français (fr-fr) : phonétisation par espeak-ng", source: `${HF_K}/blob/main/VOICES.md`, checkedAt: CHECKED },
      { fact: "Bibliothèque kokoro : Apache-2.0 ; code de langue « f » = français ; réglages : voice, speed (multiplicateur) ; aucun réglage d'émotion, de hauteur ou de style", source: "https://github.com/hexgrad/kokoro", checkedAt: CHECKED },
      { fact: "misaki (phonétisation) : Apache-2.0", source: "https://github.com/hexgrad/misaki", checkedAt: CHECKED },
      { fact: "espeak-ng : GPL version 3 ou ultérieure", source: "https://github.com/espeak-ng/espeak-ng", checkedAt: CHECKED },
      { fact: "PyPI kokoro 0.9.4 : Python ≥ 3.10 et < 3.13, paquet pur Python", source: "https://pypi.org/project/kokoro/", checkedAt: CHECKED },
    ],
    assumptions: [
      "Le format de sortie retenu est WAV (choix de l'exécutant du studio, non imposé par Kokoro)",
      "L'accent n'est pas documenté : non déclaré",
    ],
  }, timeoutMs, maxBytes);
}

/** Piper (alternative légère). Seules les voix françaises à UN locuteur, licence lue sur leur fiche, sont déclarées. */
export function piperManifest(timeoutMs: number, maxBytes: number): ProviderManifest {
  const lic = (id: string, appliesTo: string, attribution: string | null, src: string, warnings: string[] = []) => ({
    id, appliesTo, attribution, source: src, checkedAt: CHECKED, status: "partial" as const,
    warnings: ["Voix affinée à partir d'un modèle de base anglais dont la licence n'a pas été vérifiée ici", ...warnings],
  });
  const voice: VoiceSpec = {
    voices: [
      { id: "fr_FR-siwis-medium", label: "Siwis (moyenne)", language: "fr-FR", accent: null, gender: null, sampleRateHz: 22050, quality: "medium",
        license: lic("CC-BY-4.0", "corpus d'entraînement SIWIS", SIWIS_ATTR, `${HF_P}/siwis/medium/MODEL_CARD`) },
      { id: "fr_FR-gilles-low", label: "Gilles (basse)", language: "fr-FR", accent: null, gender: null, sampleRateHz: 16000, quality: "low",
        license: lic("CC0-1.0", "corpus d'entraînement (french-single-speaker-speech-dataset, Kaggle)", null, `${HF_P}/gilles/low/MODEL_CARD`) },
      { id: "fr_FR-tom-medium", label: "Tom (moyenne)", language: "fr-FR", accent: null, gender: null, sampleRateHz: 44100, quality: "medium",
        license: { id: "AGPL-3.0", appliesTo: "corpus et poids (French-tts-model-piper)", attribution: null, source: `${HF_P}/tom/medium/MODEL_CARD`, checkedAt: CHECKED, status: "verified",
          warnings: ["Licence copyleft forte (AGPL-3.0) : l'usage des audios produits, surtout commercial, est à faire valider avant utilisation"] } },
    ],
    params: { speed: { min: 0.5, max: 2, step: 0.05, default: 1 }, variation: { min: 0, max: 1, step: 0.05, default: 0.667 } },
    notExposed: [
      { name: "noise_w_scale", reason: "variation du rythme de parole : documentée mais non proposée en 4.6 (un seul réglage de variation)" },
      { name: "volume", reason: "le volume se règle au mixage (Final Cut), pas à la génération" },
      { name: "voix à plusieurs locuteurs (upmc, mls)", reason: "le choix du locuteur n'a pas été vérifié dans la documentation lue : voix non déclarées" },
    ],
    maxChars: 2000, outputFormat: "wav",
  };
  return base("piper", "Piper (local)", [{
    id: "piper-1", label: "Piper 1.x", kind: "voice", inputs: { text: true, imageRefs: 0, audio: false },
    outputs: { formats: ["wav"] }, voice, async: false,
    pricing: { currency: "EUR", unit: "1k_chars", amount: 0, source: "calcul local (aucun tarif)" },
  }], "https://github.com/OHF-Voice/piper1-gpl",
  "Moteur piper-tts : GPL-3.0 ou ultérieure (programme séparé du studio). Chaque voix a SA licence (CC BY 4.0, CC0, AGPL-3.0…), lue sur sa fiche.",
  [
    "Non installé, jamais exécuté en phase 4.6 (faux exécutable en test)",
    "Voix fr_FR-mls_1840-low non déclarée : fiche non lue",
  ],
  {
    confirmed: [
      { fact: "piper-tts 1.9.1 (11/12/2026) : GPL-3.0-or-later ; Python ≥ 3.9 ; paquet Linux aarch64 (manylinux, glibc 2.17+/2.28+) publié", source: "https://pypi.org/project/piper-tts/", checkedAt: CHECKED },
      { fact: "Réglages de synthèse : length_scale (lenteur), noise_scale (variation audio), noise_w_scale (variation de parole), volume ; aucun réglage d'émotion ni de hauteur", source: "https://github.com/OHF-Voice/piper1-gpl/blob/main/docs/API_PYTHON.md", checkedAt: CHECKED },
      { fact: "Voix françaises publiées : gilles, mls, mls_1840, siwis, tom, upmc", source: "https://huggingface.co/rhasspy/piper-voices/tree/main/fr/fr_FR", checkedAt: CHECKED },
      { fact: "siwis medium : corpus SIWIS, CC BY 4.0, 22 050 Hz, 1 locuteur, affinée depuis hifi_tts_92 (anglais)", source: `${HF_P}/siwis/medium/MODEL_CARD`, checkedAt: CHECKED },
      { fact: "gilles low : corpus Kaggle, CC0, 16 000 Hz, 1 locuteur, affinée depuis la voix anglaise Ryan", source: `${HF_P}/gilles/low/MODEL_CARD`, checkedAt: CHECKED },
      { fact: "tom medium : French-tts-model-piper, AGPLv3, 44 100 Hz, 1 locuteur", source: `${HF_P}/tom/medium/MODEL_CARD`, checkedAt: CHECKED },
      { fact: "upmc medium : CC BY-SA 4.0, 2 locuteurs ; mls medium : CC BY 4.0, 125 locuteurs (non déclarées)", source: `${HF_P}/upmc/medium/MODEL_CARD`, checkedAt: CHECKED },
    ],
    assumptions: [
      "Débit du studio (speed) traduit en length_scale = 1 / speed",
      "La page des options en ligne de commande n'a pas pu être lue : l'exécutant utilisera l'API Python documentée",
      "Le genre des voix n'est pas indiqué sur leurs fiches : non déclaré",
    ],
  }, timeoutMs, maxBytes);
}

/** Traductions des réglages normalisés vers chaque moteur (utilisées par l'exécutant). */
export const translateKokoro = (p: VoiceParams) => ({ voice: p.voice_id, lang_code: "f", ...(p.speed !== undefined ? { speed: p.speed } : {}) });
export const translatePiper = (p: VoiceParams) => ({
  voice: p.voice_id,
  ...(p.speed !== undefined ? { length_scale: Math.round((1 / p.speed) * 1000) / 1000 } : {}),
  ...(p.variation !== undefined ? { noise_scale: p.variation } : {}),
});
