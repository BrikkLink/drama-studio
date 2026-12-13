/**
 * Contrat commun des fournisseurs IA (cahier des charges §5, architecture phase 4).
 * Le moteur du studio ne connaît que ces interfaces : changer de fournisseur = changer d'adaptateur.
 */

export type GenerationKind = "image" | "video" | "voice";

/** Règle de prix publiée par le fournisseur. Absente (null) = prix non communiqué : jamais inventé. */
export interface PriceRule {
  currency: "EUR" | "USD";
  /** Unité facturée : par image, par seconde de vidéo, par 1 000 caractères… */
  unit: "image" | "second" | "1k_chars" | "request";
  amount: number;
  /** Page où ce prix a été lu. */
  source: string;
}

export interface ModelSpec {
  id: string;
  label: string;
  kind: GenerationKind;
  inputs: { text: boolean; imageRefs: number; audio: boolean };
  outputs: { formats: string[]; aspectRatios?: string[]; maxDurationSec?: number };
  /** Résultat immédiat (false) ou tâche à interroger (true). */
  async: boolean;
  pricing: PriceRule | null;
}

export interface ProviderManifest {
  id: string;
  label: string;
  kinds: GenerationKind[];
  auth: "api_key" | "none";
  /** true = adaptateur de test : ne contacte personne, ne génère rien de réel, ne coûte rien. */
  simulated: boolean;
  models: ModelSpec[];
  /** Le fournisseur reconnaît une clé d'idempotence : une même clé ne lance jamais deux exécutions. */
  supportsIdempotency: boolean;
  /** Le fournisseur sait annuler une tâche en cours. */
  supportsCancel: boolean;
  /** Documentation officielle vérifiée, et date de vérification (ISO). */
  docsUrl: string | null;
  verifiedAt: string | null;
}

/** Identifiant déchiffré, en mémoire uniquement, le temps d'un appel. */
export interface Credential { apiKey: string }

export type ProviderErrorCode =
  | "timeout" | "network" | "provider_5xx" | "rate_limited" | "quota_exhausted" | "insufficient_credits"
  | "auth_invalid" | "content_refused" | "invalid_params" | "result_download_failed"
  | "incomplete_result" | "invalid_result" | "unknown";

/** Erreur normalisée. Le message est un texte fixe du studio, jamais le message brut du fournisseur. */
export interface ProviderError {
  code: ProviderErrorCode;
  retryable: boolean;
  message: string;
  /** Délai conseillé avant un nouvel essai (secondes), si le fournisseur l'indique. */
  retryAfterSec?: number;
}

export type HealthStatus = { ok: true } | { ok: false; error: ProviderError };

export interface GenerationInput {
  modelId: string;
  prompt: string;
  params?: Record<string, unknown>;
  /** Images de référence (octets) quand le modèle en accepte. */
  referenceImages?: Array<{ mime: string; bytes: Uint8Array }>;
}

export interface CostEstimate { currency: PriceRule["currency"]; amount: number; unit: PriceRule["unit"]; quantity: number }
export interface ActualCost { currency: PriceRule["currency"]; amount: number }

export interface ResultFile { mime: string; bytes: Uint8Array }

export type SubmitResult =
  | { state: "done"; files: ResultFile[]; cost?: ActualCost }
  | { state: "queued"; remoteJobId: string }
  | { state: "failed"; error: ProviderError };

export type PollResult =
  | { state: "running"; progress?: number }
  | { state: "done"; files: ResultFile[]; cost?: ActualCost }
  | { state: "failed"; error: ProviderError };

export interface GenerationProvider {
  manifest: ProviderManifest;
  /** Vérification gratuite (liste de modèles, solde) : ne génère jamais rien. */
  checkConnection(cred: Credential): Promise<HealthStatus>;
  /** null si le prix n'est pas communiqué. */
  estimate(input: GenerationInput): CostEstimate | null;
  submit(cred: Credential, input: GenerationInput, idempotencyKey: string): Promise<SubmitResult>;
  poll(cred: Credential, remoteJobId: string): Promise<PollResult>;
  /** Annulation au mieux (si supportsCancel). */
  cancel?(cred: Credential, remoteJobId: string): Promise<void>;
  classifyError(err: unknown): ProviderError;
}
