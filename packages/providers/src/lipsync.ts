/**
 * Phase 4.8 — interface commune de synchronisation labiale, indépendante des fournisseurs.
 *
 * Le studio ne connaît que `LipSyncProvider`. Chaque moteur DÉCLARE ce qu'il accepte (vidéo, image, audio, texte),
 * ce qu'il produit (vidéo ou données), les canaux de jeu qu'il pilote réellement, sa licence (code ET poids séparés),
 * son matériel et ses sources. Rien n'est supposé.
 *
 * En 4.8, seul le moteur SIMULÉ est enregistrable. Il produit un RAPPORT DE SYNCHRONISATION structuré, jamais une
 * vidéo : aucun faux rendu n'est présenté comme une animation. Les moteurs réels sont seulement DÉCRITS
 * (`LIPSYNC_CANDIDATES`) : ni installés, ni appelés, ni activables.
 */
import { providerError } from "./errors.js";
import type { CostEstimate, PriceRule, ProviderError } from "./types.js";

/** Canaux de jeu qu'un moteur peut piloter PAR UN PARAMÈTRE (le reste ne peut être qu'une instruction en clair). */
export type LipSyncChannel = "mouth" | "jaw" | "expression" | "head" | "gaze" | "blink" | "emotion" | "body";

export interface LipSyncLicense {
  code: string;
  weights: string;
  /** yes = usage commercial permis par le code ET les poids ; conditional = sous conditions écrites ; no ; unknown. */
  commercial: "yes" | "conditional" | "no" | "unknown";
  notes: string[];
}
export interface LipSyncManifest {
  id: string;
  label: string;
  simulated: boolean;
  /** service = API en ligne ; self_hosted = modèle ouvert à faire tourner sur GPU ; local = sans GPU. */
  deployment: "simulated" | "service" | "self_hosted";
  inputs: { video: boolean; image: boolean; audio: boolean; text: boolean };
  output: "video" | "sync_report";
  /** Canaux pilotables par paramètre, chacun avec sa source. */
  channels: Partial<Record<LipSyncChannel, { how: string; source: string }>>;
  maxDurationSec: number | null;
  /** Ce que fait le moteur quand audio et vidéo n'ont pas la même durée (déclaré par sa doc). */
  durationMismatch: string[];
  async: boolean;
  supportsIdempotency: boolean;
  supportsCancel: boolean;
  pricing: PriceRule | null;
  license: LipSyncLicense;
  hardware: { gpu: string | null; platforms: Array<"linux-x86_64" | "linux-arm64" | "service">; notes: string[] };
  network: { hosts: string[] };
  evidence: { confirmed: Array<{ fact: string; source: string; checkedAt: string }>; assumptions: string[] };
  notes: string[];
}

export interface LipSyncInput {
  modelId: string;
  /** Piste labiale du studio (horaires, visèmes) : toujours fournie. */
  track: { durationMs: number; durationSource: "estimated" | "measured"; visemeCount: number; offsetMs: number; language: string };
  audio?: { mime: string; bytes: Uint8Array; durationMs: number | null } | null;
  video?: { mime: string; bytes: Uint8Array; durationMs: number | null } | null;
  params?: Record<string, unknown>;
}

/** Rapport de synchronisation (moteur simulé, ou contrôle d'un vrai moteur plus tard). Jamais une vidéo. */
export interface SyncReport {
  format: "drama-sync-report/1";
  simulated: boolean;
  notice: string;
  engine: string;
  inputDurationMs: number;
  audioDurationMs: number | null;
  durationSource: "estimated" | "measured";
  appliedOffsetMs: number;
  /** Erreur de synchronisation attendue (ms, + = son en avance). Simulée : calculée, pas mesurée. */
  expectedSyncErrorMs: number;
  withinTolerance: boolean;
  visemeCount: number;
  channelsDriven: LipSyncChannel[];
  warnings: string[];
}

export type LipSyncSubmit =
  | { state: "done"; report: SyncReport; cost?: { currency: "EUR" | "USD"; amount: number } }
  | { state: "queued"; remoteJobId: string }
  | { state: "failed"; error: ProviderError };
export type LipSyncPoll =
  | { state: "running"; progress?: number }
  | { state: "done"; report: SyncReport; cost?: { currency: "EUR" | "USD"; amount: number } }
  | { state: "failed"; error: ProviderError };

export interface LipSyncProvider {
  manifest: LipSyncManifest;
  estimate(input: LipSyncInput): CostEstimate | null;
  submit(input: LipSyncInput, idempotencyKey: string): Promise<LipSyncSubmit>;
  poll(remoteJobId: string): Promise<LipSyncPoll>;
  cancel?(remoteJobId: string): Promise<{ confirmed: boolean }>;
}

/** Refuse un moteur dont une déclaration manque (même règle que les fournisseurs 4.1). */
export function assertLipSyncManifest(m: LipSyncManifest): void {
  const missing: string[] = [];
  if (!m.id || !m.label) missing.push("id/label");
  if (m.inputs === undefined || m.output === undefined || m.channels === undefined) missing.push("inputs/output/channels");
  if (m.supportsIdempotency === undefined || m.supportsCancel === undefined || m.async === undefined) missing.push("idempotence/annulation/async");
  if (m.pricing === undefined) missing.push("pricing (null = non publié)");
  if (!m.license?.code || !m.license?.weights || !m.license?.commercial) missing.push("licence (code ET poids)");
  if (!m.hardware || !m.network || !m.evidence) missing.push("hardware/network/evidence");
  if (!m.simulated && !m.evidence?.confirmed?.length) missing.push("sources officielles");
  for (const [ch, d] of Object.entries(m.channels)) if (!d?.how || !d?.source) missing.push(`canal ${ch} sans source`);
  if (!m.simulated && m.license?.commercial === "no") missing.push("licence non commerciale : moteur refusé");
  if (missing.length) throw new Error(`Moteur de lip sync « ${m.id} » refusé : ${missing.join(", ")}`);
}

// ----------------------------------------------------------------- moteur SIMULÉ

/**
 * Scénarios du moteur simulé (tests et démonstration) : `params.simulate`.
 *  ok, slow (plusieurs interrogations), fail_retry (erreur temporaire puis succès), fail (définitif),
 *  lost (réponse perdue : le moteur ne sait pas si la tâche a été exécutée), garbage (résultat illisible).
 */
export const SIM_LIPSYNC_SCENARIOS = ["ok", "slow", "fail_retry", "fail", "lost", "garbage"] as const;
export type SimLipSyncScenario = (typeof SIM_LIPSYNC_SCENARIOS)[number];

const SIM_MANIFEST: LipSyncManifest = {
  id: "simulated-lipsync", label: "Lip sync simulé (rapport de données, aucune vidéo)", simulated: true, deployment: "simulated",
  inputs: { video: false, image: false, audio: true, text: true }, output: "sync_report",
  channels: { mouth: { how: "horaires des visèmes de la piste du studio", source: "simulation" } },
  maxDurationSec: 60, durationMismatch: ["report"], async: true, supportsIdempotency: false, supportsCancel: true,
  pricing: { currency: "EUR", unit: "second", amount: 0, source: "simulation : gratuit, aucune dépense" },
  license: { code: "interne", weights: "aucun modèle", commercial: "yes", notes: ["Aucun modèle : calcul déterministe"] },
  hardware: { gpu: null, platforms: ["linux-x86_64", "linux-arm64"], notes: ["Calcul instantané, aucun GPU"] },
  network: { hosts: [] }, evidence: { confirmed: [], assumptions: ["Simulation : aucune vidéo, aucune mesure acoustique"] },
  notes: ["Déclare volontairement « pas d'idempotence » pour exercer la voie « résultat inconnu »"],
};

interface SimJob { scenario: SimLipSyncScenario; input: LipSyncInput; polls: number; cancelled: boolean }
const simJobs = new Map<string, SimJob>();
/** Tâches (préfixe de clé = identifiant de la tâche du studio) dont l'erreur temporaire simulée a déjà eu lieu. */
const simFailedOnce = new Set<string>();
const simLostOnce = new Set<string>();
const simStats = { submits: 0, executions: 0 };
export function simulatedLipSyncStats() { return { ...simStats, jobs: simJobs.size }; }
export function resetSimulatedLipSync() { simJobs.clear(); simFailedOnce.clear(); simLostOnce.clear(); simStats.submits = 0; simStats.executions = 0; }

function simReport(input: LipSyncInput): SyncReport {
  const audioMs = input.audio?.durationMs ?? null;
  const mismatch = audioMs !== null ? audioMs - input.track.durationMs : 0;
  // Erreur attendue = décalage demandé + dérive due à une durée audio différente de la piste (calcul, pas mesure).
  const expected = Math.round(input.track.offsetMs + (mismatch > 0 ? Math.min(mismatch, 500) / 4 : Math.max(mismatch, -500) / 4));
  const warnings: string[] = [];
  if (input.track.durationSource === "estimated") warnings.push("Durée estimée : aucun audio mesuré");
  if (Math.abs(mismatch) > 80) warnings.push(`Audio et piste diffèrent de ${mismatch} ms`);
  return {
    format: "drama-sync-report/1", simulated: true, notice: "Données SIMULÉES : aucune vidéo produite, aucune mesure acoustique",
    engine: SIM_MANIFEST.id, inputDurationMs: input.track.durationMs, audioDurationMs: audioMs, durationSource: input.track.durationSource,
    appliedOffsetMs: input.track.offsetMs, expectedSyncErrorMs: expected, withinTolerance: expected <= 40 && expected >= -60,
    visemeCount: input.track.visemeCount, channelsDriven: ["mouth"], warnings,
  };
}

export function createSimulatedLipSyncProvider(): LipSyncProvider {
  return {
    manifest: SIM_MANIFEST,
    estimate: (input) => ({ currency: "EUR", amount: 0, unit: "second", quantity: Math.ceil(input.track.durationMs / 1000) }),
    async submit(input, key) {
      simStats.submits++;
      const scenario = (SIM_LIPSYNC_SCENARIOS as readonly string[]).includes(String(input.params?.simulate)) ? input.params!.simulate as SimLipSyncScenario : "ok";
      const existing = simJobs.get(key);
      if (existing) return { state: "queued", remoteJobId: key };
      if (scenario === "fail") return { state: "failed", error: providerError("content_refused", undefined, "not_executed") };
      simStats.executions++;
      simJobs.set(key, { scenario, input, polls: 0, cancelled: false });
      // Réponse perdue (une fois par tâche du studio) : la tâche a bien été exécutée, mais le studio ne le sait pas.
      const owner = key.split(":")[0]!;
      if (scenario === "lost" && !simLostOnce.has(owner)) { simLostOnce.add(owner); throw Object.assign(new Error("réponse perdue (simulée)"), { simulatedLost: true }); }
      return { state: "queued", remoteJobId: key };
    },
    async poll(id) {
      const j = simJobs.get(id);
      if (!j) return { state: "failed", error: providerError("unknown", undefined, "unknown") };
      if (j.cancelled) return { state: "failed", error: providerError("unknown", undefined, "executed") };
      j.polls++;
      if (j.scenario === "slow" && j.polls < 4) return { state: "running", progress: j.polls / 4 };
      const owner = id.split(":")[0]!;
      if (j.scenario === "fail_retry" && !simFailedOnce.has(owner)) { simFailedOnce.add(owner); return { state: "failed", error: providerError("provider_5xx", undefined, "not_executed") }; }
      if (j.scenario === "garbage") return { state: "done", report: { format: "x" } as unknown as SyncReport };
      return { state: "done", report: simReport(j.input), cost: { currency: "EUR", amount: 0 } };
    },
    async cancel(id) { const j = simJobs.get(id); if (j) j.cancelled = true; return { confirmed: Boolean(j) }; },
  };
}

/** Rapport bien formé ? (un rapport illisible = résultat invalide, jamais affiché comme un succès). */
export function isSyncReport(r: unknown): r is SyncReport {
  const x = r as SyncReport;
  return Boolean(x && x.format === "drama-sync-report/1" && typeof x.inputDurationMs === "number" && typeof x.expectedSyncErrorMs === "number" && Array.isArray(x.channelsDriven));
}

export function createLipSyncRegistry(opts: { simulated: boolean }): Map<string, LipSyncProvider> {
  const list: LipSyncProvider[] = opts.simulated ? [createSimulatedLipSyncProvider()] : [];
  for (const p of list) assertLipSyncManifest(p.manifest);
  return new Map(list.map((p) => [p.manifest.id, p]));
}

// ----------------------------------------------------------------- moteurs RÉELS : décrits, jamais intégrés en 4.8

const CHECKED = "2026-12-14";
/**
 * Candidats étudiés (docs/LIP_SYNC_PROVIDERS.md). Statut « candidate » : non enregistrables, aucun code d'appel.
 * Les canaux ne listent que ce que la documentation permet de piloter ; tout le reste est une instruction en clair
 * dans le prompt de la vidéo (ou rien).
 */
export const LIPSYNC_CANDIDATES: Array<LipSyncManifest & { status: "candidate" | "excluded"; why: string }> = [
  {
    id: "sync-lipsync-2", label: "sync. lipsync-2 / lipsync-2-pro / sync-3", simulated: false, deployment: "service", status: "candidate",
    why: "Service spécialisé ; vidéo + audio → vidéo ; seule la bouche est modifiée",
    inputs: { video: true, image: false, audio: true, text: false }, output: "video",
    channels: {
      mouth: { how: "audio → bouche sur la vidéo fournie", source: "https://sync.so/docs/models/lipsync" },
      emotion: { how: "« temperature » 0–1 : expressivité de la bouche (pas une émotion du visage)", source: "https://replicate.com/sync/lipsync-2-pro/api" },
    },
    maxDurationSec: null, durationMismatch: ["cut_off", "loop", "bounce", "silence", "remap"], async: true, supportsIdempotency: false, supportsCancel: false,
    pricing: null,
    license: { code: "service propriétaire", weights: "service propriétaire", commercial: "conditional", notes: ["Conditions du service à lire avant usage", "Accès API de lipsync-2-pro réservé à l'offre Scale (selon Replicate)"] },
    hardware: { gpu: null, platforms: ["service"], notes: ["Rien à installer"] },
    network: { hosts: ["api.sync.so"] },
    evidence: {
      confirmed: [
        { fact: "lipsync-2 et 2-pro exigent un mouvement de parole naturel dans la vidéo d'entrée", source: "https://sync.so/docs/models/lipsync", checkedAt: CHECKED },
        { fact: "Modes de durée cut_off, loop, bounce, silence, remap", source: "https://fal.ai/models/fal-ai/sync-lipsync/v2/api", checkedAt: CHECKED },
        { fact: "Un audio = un locuteur ; plusieurs locuteurs via l'API Segments", source: "https://sync.so/docs/compatibility-and-tips/improving-lip-sync-quality", checkedAt: CHECKED },
      ],
      assumptions: ["Prix par seconde à relire sur la page officielle avant toute activation (lu en 4.7 : 0,04 à 0,133 $/s selon le modèle)", "Idempotence non documentée"],
    },
    notes: ["Partir d'une animation où le personnage « parle » déjà (une image fixe ne suffit pas pour lipsync-2)"],
  },
  {
    id: "pixverse-lipsync", label: "PixVerse lip sync", simulated: false, deployment: "service", status: "candidate",
    why: "Même compte que la vidéo PixVerse (4.5)", inputs: { video: true, image: false, audio: true, text: true }, output: "video",
    channels: { mouth: { how: "vidéo PixVerse ou importée + audio → bouche", source: "https://docs.platform.pixverse.ai" } },
    maxDurationSec: null, durationMismatch: [], async: true, supportsIdempotency: false, supportsCancel: false, pricing: null,
    license: { code: "service propriétaire", weights: "service propriétaire", commercial: "conditional", notes: ["Ses voix « personnalisées » à partir d'un échantillon = clonage : INTERDIT dans le studio"] },
    hardware: { gpu: null, platforms: ["service"], notes: [] }, network: { hosts: ["app-api.pixverse.ai"] },
    evidence: { confirmed: [{ fact: "Route lip_sync/generate : vidéo source + audio ou synthèse vocale", source: "https://docs.platform.pixverse.ai", checkedAt: CHECKED }], assumptions: ["Prix et durée maximale à relire"] },
    notes: [],
  },
  {
    id: "kling-lipsync", label: "Kling lip sync", simulated: false, deployment: "service", status: "candidate",
    why: "Vidéo courte (2 à 10 s) + audio", inputs: { video: true, image: false, audio: true, text: true }, output: "video",
    channels: { mouth: { how: "audio → bouche", source: "https://app.klingai.com/global/dev/document-api" } },
    maxDurationSec: 10, durationMismatch: [], async: true, supportsIdempotency: false, supportsCancel: false, pricing: null,
    license: { code: "service propriétaire", weights: "service propriétaire", commercial: "conditional", notes: ["Conditions Kuaishou à lire"] },
    hardware: { gpu: null, platforms: ["service"], notes: [] }, network: { hosts: ["api.klingai.com"] },
    evidence: { confirmed: [{ fact: "Lip sync sur vidéo de 2 à 10 s (lu en 4.7)", source: "https://app.klingai.com/global/dev/document-api", checkedAt: CHECKED }], assumptions: ["Prix lu en 4.7 (0,07 $ / 5 s) à relire"] },
    notes: [],
  },
  {
    id: "latentsync", label: "LatentSync 1.5 / 1.6 (ByteDance)", simulated: false, deployment: "self_hosted", status: "candidate",
    why: "Modèle ouvert, qualité élevée, à héberger sur GPU loué", inputs: { video: true, image: false, audio: true, text: false }, output: "video",
    channels: { mouth: { how: "audio → région de la bouche", source: "https://github.com/bytedance/LatentSync" } },
    maxDurationSec: null, durationMismatch: [], async: true, supportsIdempotency: false, supportsCancel: false, pricing: null,
    license: { code: "Apache-2.0", weights: "OpenRAIL++ (restrictions d'usage)", commercial: "conditional", notes: ["Respecter les restrictions d'usage OpenRAIL++", "Certaines redistributions embarquent des modèles InsightFace NON commerciaux : à exclure"] },
    hardware: { gpu: "≥ 8 Go de VRAM (1.5), ≥ 18 Go (1.6)", platforms: ["linux-x86_64"], notes: ["Pas de GPU sur Oracle Ampere : GPU loué obligatoire", "Prise en charge ARM64 non documentée"] },
    network: { hosts: [] },
    evidence: { confirmed: [{ fact: "VRAM minimale d'inférence : 8 Go (1.5), 18 Go (1.6)", source: "https://github.com/bytedance/LatentSync", checkedAt: CHECKED }], assumptions: ["Débit réel sur GPU loué à mesurer"] },
    notes: [],
  },
  {
    id: "musetalk", label: "MuseTalk 1.5 (Tencent Music)", simulated: false, deployment: "self_hosted", status: "candidate",
    why: "Temps réel sur GPU, code MIT", inputs: { video: true, image: true, audio: true, text: false }, output: "video",
    channels: { mouth: { how: "audio → bouche (zone 256 px)", source: "https://github.com/TMElyralab/MuseTalk" } },
    maxDurationSec: null, durationMismatch: [], async: true, supportsIdempotency: false, supportsCancel: false, pricing: null,
    license: { code: "MIT", weights: "« tout usage, même commercial » selon la fiche, MAIS dépôt Hugging Face étiqueté creativeml-openrail-m", commercial: "conditional", notes: ["Contradiction entre la fiche et l'étiquette des poids : à trancher avant usage", "Dépendances à licences propres : whisper, sd-vae, dwpose, S3FD", "Données de test : recherche non commerciale uniquement"] },
    hardware: { gpu: "≈ 4 à 6 Go de VRAM (selon un miroir, non officiel)", platforms: ["linux-x86_64"], notes: ["GPU loué obligatoire sur notre infrastructure"] },
    network: { hosts: [] },
    evidence: { confirmed: [{ fact: "Code MIT ; modèles « disponibles pour tout usage, même commercial » ; autres modèles à leurs propres licences", source: "https://huggingface.co/TMElyralab/MuseTalk", checkedAt: CHECKED }], assumptions: ["VRAM réelle à mesurer"] },
    notes: [],
  },
  {
    id: "liveportrait", label: "LivePortrait (Kuaishou) — jeu facial piloté", simulated: false, deployment: "self_hosted", status: "candidate",
    why: "Transfert d'expressions et de mouvements de tête depuis une vidéo de référence (pas du lip sync par l'audio)",
    inputs: { video: true, image: true, audio: false, text: false }, output: "video",
    channels: {
      expression: { how: "expressions copiées d'une vidéo pilote", source: "https://github.com/KwaiVGI/LivePortrait" },
      head: { how: "pose de tête copiée d'une vidéo pilote", source: "https://github.com/KwaiVGI/LivePortrait" },
      blink: { how: "clignements copiés de la vidéo pilote", source: "https://github.com/KwaiVGI/LivePortrait" },
    },
    maxDurationSec: null, durationMismatch: [], async: true, supportsIdempotency: false, supportsCancel: false, pricing: null,
    license: { code: "MIT", weights: "MIT", commercial: "conditional", notes: ["Le détecteur de visage InsightFace par défaut est NON commercial : utilisable seulement en le remplaçant (ex. MediaPipe)"] },
    hardware: { gpu: "GPU recommandé", platforms: ["linux-x86_64"], notes: [] }, network: { hosts: [] },
    evidence: { confirmed: [{ fact: "Code et poids MIT ; modèles InsightFace pour usage non commercial uniquement", source: "https://huggingface.co/spaces/jbilcke-hf/FacePoke/blob/main/LICENSE", checkedAt: CHECKED }], assumptions: ["Qualité du remplacement MediaPipe à vérifier"] },
    notes: [],
  },
  {
    id: "wav2lip", label: "Wav2Lip", simulated: false, deployment: "self_hosted", status: "excluded",
    why: "EXCLU : usage commercial interdit (poids entraînés sur LRS2), aucun fichier de licence",
    inputs: { video: true, image: true, audio: true, text: false }, output: "video",
    channels: { mouth: { how: "audio → bouche", source: "https://github.com/Rudrabha/Wav2Lip" } },
    maxDurationSec: null, durationMismatch: [], async: true, supportsIdempotency: false, supportsCancel: false, pricing: null,
    license: { code: "aucune licence publiée", weights: "recherche uniquement (LRS2)", commercial: "no", notes: ["« Any form of commercial use is strictly prohibited » (README)"] },
    hardware: { gpu: "GPU", platforms: ["linux-x86_64"], notes: [] }, network: { hosts: [] },
    evidence: { confirmed: [{ fact: "README : usage commercial strictement interdit", source: "https://github.com/Rudrabha/Wav2Lip", checkedAt: CHECKED }], assumptions: [] },
    notes: [],
  },
];
