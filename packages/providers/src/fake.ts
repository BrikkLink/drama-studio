/**
 * Fournisseur SIMULÉ : sert aux tests et à la démonstration. Il ne contacte AUCUN service, ne génère rien de réel,
 * ne consomme aucun crédit. Jamais activé en production (voir createRegistry).
 *
 * Il se comporte comme un fournisseur EXTERNE : son état (tâches, exécutions) vit hors du moteur du studio —
 * en mémoire partagée par identifiant de fournisseur, ou dans un fichier (`stateFile`) pour survivre au
 * redémarrage du processus du studio. Il honore la clé d'idempotence et COMPTE les exécutions : c'est ce qui
 * permet de prouver qu'une reprise ne relance jamais une génération déjà lancée.
 *
 * Clé API (vérification et appels) :
 *   fake_ok…      acceptée        fake_quota…  quota_exhausted     fake_down…  provider_5xx
 *   fake_throw…   lève une erreur dont le message CONTIENT la clé (SDK bavard)
 *   autre chose   auth_invalid
 * Prompt (scénarios) :
 *   [[fail:<code>]]       échoue toujours              [[fail:<code>:N]]  échoue les N premières exécutions de ce prompt
 *   [[polls:N]]           tâche asynchrone, N interrogations « en cours » avant la fin (défaut : 2)
 *   [[hang]]              ne se termine jamais (tâche bloquée)     [[slow:MS]]  la soumission répond après MS ms
 *   [[incomplete]]        terminé sans aucun fichier               [[corrupt]]  fichier illisible
 *   [[poll_fail:<code>]]  l'interrogation échoue                   [[cost:X]]   coût réel rapporté X (au lieu de l'estimation)
 *   [[async]]             force l'asynchrone sur un modèle synchrone
 *   [[charge:X]]          coût X annoncé (débité) dès l'acceptation de la tâche, comme PixVerse (Resp.credits)
 *   [[nocancel]]          l'annulation n'est pas confirmée : la tâche continue « chez le fournisseur »
 *   [[after_cancel:failed]] après une annulation non confirmée, la tâche échoue au lieu de se terminer
 * Prix simulés (marqués « simulé », jamais des dépenses réelles) : 0,04 €/image, 0,05 €/s de vidéo, 0,03 €/1 000 caractères.
 */
import { createHash, randomUUID } from "node:crypto";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { providerError } from "./errors.js";
import { simulatedMp4, simulatedPng, simulatedWav } from "./simmedia.js";
import type {
  Credential, GenerationInput, GenerationKind, GenerationProvider, HealthStatus, ModelSpec, PollResult, ProviderErrorCode, ResultFile, SubmitResult, VideoResolution, VoiceSpec,
} from "./types.js";

class SimulatedError extends Error { constructor(public code: ProviderErrorCode) { super(code); } }

function keyBehaviour(apiKey: string): HealthStatus {
  if (apiKey.startsWith("fake_throw")) throw new Error(`SDK simulé : la clé ${apiKey} a été refusée par https://api.example.invalid/v1?key=${apiKey}`);
  if (apiKey.startsWith("fake_ok")) return { ok: true };
  if (apiKey.startsWith("fake_quota")) return { ok: false, error: providerError("quota_exhausted") };
  if (apiKey.startsWith("fake_down")) return { ok: false, error: providerError("provider_5xx") };
  return { ok: false, error: providerError("auth_invalid") };
}

// ------------------------------------------------------------------ état « côté fournisseur »

interface SimJob {
  key: string; remoteJobId: string; modelId: string; kind: GenerationKind;
  executions: number; submitCalls: number; pollsDone: number; pollsNeeded: number | null; // null = bloquée
  outcome: "done" | "failed"; failCode?: ProviderErrorCode; pollFail?: ProviderErrorCode;
  incomplete: boolean; corrupt: boolean; cost: number | null; cancelled: boolean; async: boolean;
  charge?: number; noCancel?: boolean; failAfterCancel?: boolean; cancelAsked?: boolean;
}
interface SimState { jobs: Record<string, SimJob>; failCounters: Record<string, number> }

interface SimStore { read(): SimState; write(s: SimState): void }
const memory = new Map<string, SimState>();
function memoryStore(id: string): SimStore {
  return { read: () => memory.get(id) ?? { jobs: {}, failCounters: {} }, write: (s) => { memory.set(id, s); } };
}
function fileStore(file: string): SimStore {
  return {
    read: () => (existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) as SimState : { jobs: {}, failCounters: {} }),
    write: (s) => { const tmp = `${file}.${process.pid}.tmp`; writeFileSync(tmp, JSON.stringify(s)); renameSync(tmp, file); },
  };
}

/** Statistiques « vues par le fournisseur » : sert aux tests (aucune double exécution). */
export function simulatedProviderStats(id: string, stateFile?: string) {
  const s = (stateFile ? fileStore(stateFile) : memoryStore(id)).read();
  const jobs = Object.values(s.jobs);
  return {
    jobs: jobs.length,
    executions: jobs.reduce((n, j) => n + j.executions, 0),
    submitCalls: jobs.reduce((n, j) => n + j.submitCalls, 0),
    cancelled: jobs.filter((j) => j.cancelled).length,
    byKey: Object.fromEntries(jobs.map((j) => [j.key, { executions: j.executions, submitCalls: j.submitCalls, cancelled: j.cancelled }])),
  };
}
export function resetSimulatedProvider(id: string) { memory.delete(id); }

const marker = (prompt: string, name: string) => new RegExp(`\\[\\[${name}(?::([^\\]]+))?\\]\\]`).exec(prompt);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// ------------------------------------------------------------------ voix déclarées (phase 4.6)

/** Voix fictives du simulateur : mêmes déclarations que les vrais moteurs (langue, accent, licence, réglages). */
const SIM_LICENSE = { id: "SIMULATED", appliesTo: "voix fictive de test (aucun enregistrement réel)", attribution: null, source: "simulé", checkedAt: "2026-12-14", status: "verified" as const, warnings: [] };
export const SIM_VOICE: VoiceSpec = {
  voices: [
    { id: "sim-fr-a", label: "Simulée A (française)", language: "fr-FR", accent: null, gender: "female", sampleRateHz: 16000, quality: "simulée", license: SIM_LICENSE },
    { id: "sim-fr-b", label: "Simulée B (française, accent belge)", language: "fr-BE", accent: "belge", gender: "male", sampleRateHz: 16000, quality: "simulée", license: SIM_LICENSE },
    { id: "sim-en", label: "Simulée C (anglaise)", language: "en-GB", accent: null, gender: null, sampleRateHz: 16000, quality: "simulée", license: SIM_LICENSE },
    { id: "sim-nolicense", label: "Simulée sans licence", language: "fr-FR", accent: null, gender: null, sampleRateHz: 16000, quality: "simulée", license: null },
  ],
  params: { speed: { min: 0.5, max: 2, step: 0.1, default: 1 } },
  notExposed: [{ name: "émotions", reason: "non prises en charge par le simulateur" }],
  maxChars: 2000, outputFormat: "wav",
};

// ------------------------------------------------------------------ fournisseur

export function createFakeProvider(opts: { id: string; label: string; kinds: GenerationKind[]; stateFile?: string; idempotent?: boolean }): GenerationProvider {
  const store = opts.stateFile ? fileStore(opts.stateFile) : memoryStore(opts.id);
  const price = { image: { unit: "image" as const, amount: 0.04 }, video: { unit: "second" as const, amount: 0.05 }, voice: { unit: "1k_chars" as const, amount: 0.03 } };
  const models: ModelSpec[] = opts.kinds.flatMap((kind) => [
    { id: `${kind}-free`, label: `Simulé ${kind} (gratuit)`, kind, async: kind !== "image",
      inputs: { text: true, imageRefs: kind === "voice" ? 0 : 2, audio: false },
      outputs: { formats: [kind === "image" ? "png" : kind === "video" ? "mp4" : "wav"], aspectRatios: kind === "voice" ? undefined : ["9:16", "16:9", "1:1"] },
      pricing: { currency: "EUR" as const, ...price[kind], source: "simulé" },
      ...(kind === "voice" ? { voice: SIM_VOICE } : {}),
      ...(kind === "video" ? { video: {
        textToVideo: true, imageToVideo: true, durationsSec: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10], defaultDurationSec: 5,
        resolutions: ["360p", "540p", "720p", "1080p"] as VideoResolution[], defaultResolution: "720p" as VideoResolution,
        aspectRatios: ["9:16", "16:9", "1:1"], defaultAspectRatio: "9:16",
      } } : {}) },
    { id: `${kind}-unpriced`, label: `Simulé ${kind} (prix non communiqué)`, kind, async: true,
      inputs: { text: true, imageRefs: 0, audio: false }, outputs: { formats: [kind === "image" ? "png" : kind === "video" ? "mp4" : "wav"] }, pricing: null },
  ]);

  const quantityOf = (m: ModelSpec, input: GenerationInput) => {
    if (m.kind === "video") { const d = Number(input.params?.duration_sec ?? 5); return Number.isFinite(d) && d > 0 ? d : 5; }
    if (m.kind === "voice") return Math.max(1, Math.ceil(input.prompt.length / 1000));
    return 1;
  };
  const filesOf = (job: SimJob): ResultFile[] => {
    if (job.incomplete) return [];
    if (job.corrupt) return [{ mime: job.kind === "image" ? "image/png" : job.kind === "video" ? "video/mp4" : "audio/wav", bytes: Uint8Array.from(Buffer.from("ceci n'est pas un fichier média")) }];
    if (job.kind === "image") return [{ mime: "image/png", bytes: simulatedPng(job.key) }];
    if (job.kind === "video") return [{ mime: "video/mp4", bytes: simulatedMp4(job.key) }];
    return [{ mime: "audio/wav", bytes: simulatedWav(job.key) }];
  };
  const reply = (job: SimJob): SubmitResult => {
    if (job.outcome === "failed") return { state: "failed", error: providerError(job.failCode!, job.failCode === "rate_limited" ? 1 : undefined) };
    if (job.async) return { state: "queued", remoteJobId: job.remoteJobId, ...(job.charge !== undefined ? { cost: { currency: "EUR", amount: job.charge } } : {}) };
    return { state: "done", files: filesOf(job), ...(job.cost !== null ? { cost: { currency: "EUR", amount: job.cost } } : {}) };
  };

  const provider: GenerationProvider = {
    manifest: {
      id: opts.id, label: opts.label, kinds: opts.kinds, auth: "api_key", simulated: true, models,
      credentialFields: [{ name: "apiKey", label: "Clé de test", secret: true, pattern: "^\\S{6,200}$", help: "fake_ok… pour une clé acceptée" }],
      supportsIdempotency: opts.idempotent ?? true, supportsCancel: true,
      // Comme un fournisseur vidéo prépayé : avec [[charge:X]], X est débité dès l'acceptation et un échec peut être remboursé.
      billing: { chargedAtSubmit: true, failedTaskRefund: "possible", refundConfirmation: "manual" },
      capabilities: { async: opts.kinds.some((k) => k !== "image"), referenceImages: true, progress: true, reportsActualCost: true, freeConnectionCheck: true },
      limits: { maxPromptChars: 20000, maxOutputsPerRequest: 1, requestsPerMinute: null, freeAllocation: "illimité (simulé)", requestTimeoutSec: 60, maxResultBytes: 10 * 1024 * 1024, minPollIntervalSec: null },
      network: { hosts: [] }, usageTerms: "Simulation : aucun fichier réel, aucun crédit", notes: ["Adaptateur de test : ne contacte personne"],
      evidence: { confirmed: [], assumptions: ["Tarifs et comportements entièrement simulés"] },
      docsUrl: null, verifiedAt: null,
    },

    async checkConnection(cred: Credential) { return keyBehaviour(cred.apiKey); },

    estimate(input: GenerationInput) {
      const m = models.find((x) => x.id === input.modelId);
      if (!m?.pricing) return null;
      const quantity = quantityOf(m, input);
      return { currency: m.pricing.currency, amount: Math.round(m.pricing.amount * quantity * 1e6) / 1e6, unit: m.pricing.unit, quantity };
    },

    async submit(cred: Credential, input: GenerationInput, idempotencyKey: string): Promise<SubmitResult> {
      const health = keyBehaviour(cred.apiKey);
      if (!health.ok) return { state: "failed", error: health.error };
      const m = models.find((x) => x.id === input.modelId);
      if (!m) return { state: "failed", error: providerError("invalid_params") };

      const state = store.read();
      const existing = state.jobs[idempotencyKey];
      if (existing) {                                  // même clé : AUCUNE nouvelle exécution
        existing.submitCalls += 1;
        store.write(state);
        return reply(existing);
      }
      const p = input.prompt;
      const promptHash = createHash("sha256").update(`${m.id}|${p}`).digest("hex");
      const fail = marker(p, "fail");
      let failCode: ProviderErrorCode | undefined;
      if (fail?.[1]) {
        const [code, n] = fail[1].split(":") as [ProviderErrorCode, string | undefined];
        const used = state.failCounters[promptHash] ?? 0;
        if (n === undefined || used < Number(n)) { failCode = code; state.failCounters[promptHash] = used + 1; }
      }
      const polls = marker(p, "polls");
      const hang = Boolean(marker(p, "hang"));
      const isAsync = m.async || Boolean(marker(p, "async")) || Boolean(polls) || hang;
      const est = provider.estimate(input);
      const costMark = marker(p, "cost");
      const job: SimJob = {
        key: idempotencyKey, remoteJobId: `sim-${randomUUID()}`, modelId: m.id, kind: m.kind,
        executions: 1, submitCalls: 1, pollsDone: 0, pollsNeeded: hang ? null : Number(polls?.[1] ?? 2),
        outcome: failCode ? "failed" : "done", failCode, pollFail: marker(p, "poll_fail")?.[1] as ProviderErrorCode | undefined,
        incomplete: Boolean(marker(p, "incomplete")), corrupt: Boolean(marker(p, "corrupt")),
        cost: costMark?.[1] !== undefined ? Number(costMark[1]) : (est?.amount ?? null), cancelled: false, async: isAsync && !failCode,
        ...(marker(p, "charge")?.[1] !== undefined ? { charge: Number(marker(p, "charge")![1]) } : {}),
        noCancel: Boolean(marker(p, "nocancel")), failAfterCancel: marker(p, "after_cancel")?.[1] === "failed",
      };
      state.jobs[idempotencyKey] = job;
      store.write(state);                              // l'exécution est comptée AVANT la réponse (comme un vrai service)
      const slow = marker(p, "slow");
      if (slow?.[1]) await sleep(Number(slow[1]));
      return reply(job);
    },

    async poll(cred: Credential, remoteJobId: string): Promise<PollResult> {
      const health = keyBehaviour(cred.apiKey);
      if (!health.ok) return { state: "failed", error: health.error };
      const state = store.read();
      const job = Object.values(state.jobs).find((j) => j.remoteJobId === remoteJobId);
      if (!job || job.cancelled) return { state: "failed", error: providerError("unknown") };
      if (job.pollFail) return { state: "failed", error: providerError(job.pollFail) };
      job.pollsDone += 1;
      store.write(state);
      if (job.cancelAsked && job.failAfterCancel) return { state: "failed", error: providerError("provider_5xx") };
      if (job.pollsNeeded === null || job.pollsDone < job.pollsNeeded) {
        return { state: "running", ...(job.pollsNeeded ? { progress: Math.round((job.pollsDone / job.pollsNeeded) * 100) / 100 } : {}) };
      }
      const final = job.charge ?? job.cost;
      return { state: "done", files: filesOf(job), ...(final !== null ? { cost: { currency: "EUR", amount: final } } : {}) };
    },

    async cancel(_cred: Credential, remoteJobId: string) {
      const state = store.read();
      const job = Object.values(state.jobs).find((j) => j.remoteJobId === remoteJobId);
      if (!job) return { confirmed: false };
      job.cancelAsked = true;
      if (!job.noCancel) job.cancelled = true;
      store.write(state);
      return { confirmed: !job.noCancel };
    },

    classifyError(err: unknown) {
      if (err instanceof SimulatedError) return providerError(err.code);
      return providerError("unknown");
    },
  };
  return provider;
}
