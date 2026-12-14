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
  /**
   * Phase 4.5 — options vidéo NORMALISÉES (communes à tous les fournisseurs vidéo) : chaque adaptateur traduit
   * `duration_sec`, `resolution`, `aspect_ratio` et le mode (texte → vidéo / image → vidéo) vers son API.
   * Changer de fournisseur vidéo = choisir un autre modèle qui déclare ces mêmes options.
   */
  video?: VideoSpec;
  /** Phase 4.6 : modèles voix — voix, langues, accents et réglages déclarés. */
  voice?: VoiceSpec;
  /** Résultat immédiat (false) ou tâche à interroger (true). */
  async: boolean;
  pricing: PriceRule | null;
}

/** Champ d'identifiant demandé à l'utilisateur. Seuls les champs `secret` sont considérés comme sensibles, mais TOUS sont chiffrés. */
export interface CredentialField {
  name: "apiKey" | "accountId";
  label: string;
  secret: boolean;
  /** Format attendu (expression régulière, ancrée). */
  pattern: string;
  help: string;
}

/** Capacités déclarées explicitement : le studio ne suppose rien d'autre. */
export interface ProviderCapabilities {
  /** Tâches asynchrones (identifiant distant + interrogation) ou réponse immédiate. */
  async: boolean;
  /** Images de référence acceptées en entrée. */
  referenceImages: boolean;
  /** Le fournisseur renvoie une progression réelle. */
  progress: boolean;
  /** Le fournisseur renvoie le coût réellement facturé. */
  reportsActualCost: boolean;
  /** Vérification de la clé sans rien générer ni consommer. */
  freeConnectionCheck: boolean;
}

/** Limites déclarées explicitement (publiées par le fournisseur ou imposées par l'adaptateur). */
export interface ProviderLimits {
  maxPromptChars: number;
  maxOutputsPerRequest: number;
  /** Débit publié par le fournisseur (null = non publié). */
  requestsPerMinute: number | null;
  /** Offre gratuite publiée, en clair (null = aucune). */
  freeAllocation: string | null;
  /** Délai maximal qu'un appel peut prendre avant d'être abandonné par l'adaptateur. */
  requestTimeoutSec: number;
  /** Taille maximale d'un fichier reçu. */
  maxResultBytes: number;
  /** Intervalle minimal entre deux interrogations d'une tâche (null = modèle synchrone). */
  minPollIntervalSec: number | null;
}

export type VideoResolution = "360p" | "540p" | "720p" | "1080p";
export interface VideoSpec {
  textToVideo: boolean;
  imageToVideo: boolean;
  durationsSec: number[];
  defaultDurationSec: number;
  resolutions: VideoResolution[];
  defaultResolution: VideoResolution;
  /** Formats proposés en texte → vidéo (en image → vidéo, le format suit l'image de départ). */
  aspectRatios: string[];
  defaultAspectRatio: string;
}

/** Options vidéo normalisées transmises dans `GenerationInput.params`. */
export interface VideoParams {
  duration_sec?: number;
  resolution?: VideoResolution;
  aspect_ratio?: string;
  /** "image" = partir de la 1re image de référence ; "text" = ignorer les images. */
  video_mode?: "text" | "image";
}

/**
 * Phase 4.6 — voix. Tout est DÉCLARÉ par l'adaptateur à partir de sa documentation : le studio ne suppose aucune capacité.
 * Licence d'une voix : vérifiée voix par voix sur sa propre fiche, JAMAIS déduite de la licence du moteur.
 */
export interface VoiceLicense {
  /** Identifiant court (SPDX quand il existe), ex. « CC-BY-4.0 », « CC0-1.0 », « AGPL-3.0 ». */
  id: string;
  /** Ce sur quoi porte la licence (ex. « corpus d'entraînement SIWIS »). */
  appliesTo: string;
  /** Mention à reproduire (null = aucune exigée par la licence). */
  attribution: string | null;
  source: string;
  checkedAt: string;
  /** verified = lu sur la fiche officielle ; partial = une partie de la chaîne (modèle de base, document officiel) n'a pas pu être lue. */
  status: "verified" | "partial";
  /** Points restant à confirmer, avertissements (copyleft…), en clair. */
  warnings: string[];
}
export interface DeclaredVoice {
  /** Identifiant de la voix chez le moteur (ex. « ff_siwis », « fr_FR-siwis-medium »). */
  id: string;
  label: string;
  /** Langue déclarée (BCP 47, ex. « fr-FR ») : seule langue possible pour cette voix. */
  language: string;
  /** Accent DÉCLARÉ par la documentation ; null = non documenté (jamais inventé). */
  accent: string | null;
  gender: "female" | "male" | null;
  sampleRateHz: number | null;
  /** Qualité telle que nommée par le moteur (ex. « B- », « medium »), null = non publiée. */
  quality: string | null;
  /** null = licence inconnue → voix inutilisable dans le studio. */
  license: VoiceLicense | null;
}
export interface VoiceRange { min: number; max: number; step: number; default: number }
export interface VoiceSpec {
  voices: DeclaredVoice[];
  /**
   * Réglages RÉELLEMENT pris en charge par le moteur (absents = non pris en charge, jamais proposés) :
   *  speed : débit (1 = normal, 2 = deux fois plus rapide) ; variation : variation de l'audio (Piper noise_scale) ;
   *  timbre / emotions : réservés, déclarés seulement si le moteur les documente.
   */
  params: { speed?: VoiceRange; variation?: VoiceRange; timbre?: { options: string[] }; emotions?: { options: string[] } };
  /** Réglages documentés mais volontairement NON proposés en 4.6, avec la raison (ex. mélange de voix). */
  notExposed: Array<{ name: string; reason: string }>;
  maxChars: number;
  outputFormat: "wav";
}
/** Réglages vocaux normalisés transmis dans `GenerationInput.params`. */
export interface VoiceParams { voice_id: string; language: string; speed?: number; variation?: number }

export interface ProviderManifest {
  id: string;
  label: string;
  kinds: GenerationKind[];
  auth: "api_key" | "account_and_key" | "none";
  credentialFields: CredentialField[];
  /** true = adaptateur de test : ne contacte personne, ne génère rien de réel, ne coûte rien. */
  simulated: boolean;
  models: ModelSpec[];
  /** Le fournisseur reconnaît une clé d'idempotence : une même clé ne lance jamais deux exécutions. */
  supportsIdempotency: boolean;
  /** Le fournisseur sait annuler une tâche en cours (documenté). */
  supportsCancel: boolean;
  /**
   * Phase 4.5 bis — facturation déclarée explicitement :
   *  chargedAtSubmit : le fournisseur débite dès l'acceptation d'une tâche (coût annoncé à la création), même si elle échoue ensuite ;
   *  failedTaskRefund : après un échec côté fournisseur, un remboursement est « possible » (jamais considéré comme acquis),
   *                     « none » (jamais remboursé) ou « not_applicable » (rien n'est débité avant le résultat) ;
   *  refundConfirmation : « manual » = seul l'utilisateur peut confirmer, en lisant le relevé du fournisseur.
   */
  billing: { chargedAtSubmit: boolean; failedTaskRefund: "possible" | "none" | "not_applicable"; refundConfirmation: "manual" | "none" };
  capabilities: ProviderCapabilities;
  limits: ProviderLimits;
  /** Seuls hôtes que l'adaptateur contacte (aucune URL fournie par un utilisateur ou une réponse). */
  network: { hosts: string[] };
  /** Conditions d'usage connues (commercial, mentions…), en clair ; null = à vérifier. */
  usageTerms: string | null;
  /** Points à reconfirmer avant activation réelle, limites connues. */
  notes: string[];
  /**
   * Phase 4.4 bis — ce qui est CONFIRMÉ par une source officielle (avec la source et la date de lecture),
   * séparé de ce qui n'est qu'une HYPOTHÈSE de l'adaptateur (à vérifier lors du premier vrai appel).
   */
  evidence: {
    confirmed: Array<{ fact: string; source: string; checkedAt: string }>;
    assumptions: string[];
  };
  /** Documentation officielle vérifiée, et date de vérification (ISO). */
  docsUrl: string | null;
  verifiedAt: string | null;
}

/** Identifiant déchiffré, en mémoire uniquement, le temps d'un appel. */
export interface Credential { apiKey: string; accountId?: string }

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
  /**
   * Ce que l'on sait de l'exécution chez le fournisseur au moment de l'erreur :
   *  - not_executed : certain que rien n'a été lancé (refus avant traitement, connexion impossible) → nouvel essai sans risque ;
   *  - executed     : le fournisseur a traité la demande (peut être facturé) mais le résultat est inutilisable ;
   *  - unknown      : impossible à savoir (délai, connexion coupée, erreur serveur) → chez un fournisseur SANS
   *                   idempotence, le moteur ne renvoie JAMAIS automatiquement (statut « résultat inconnu »).
   * Absent = adaptateur idempotent ou erreur sans ambiguïté.
   */
  outcome?: "not_executed" | "executed" | "unknown";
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

/**
 * Fichier produit. Petits fichiers (images) : en mémoire (`bytes`). Phase 4.5 bis — vidéos : écrites EN FLUX sur disque
 * (`path`, fichier temporaire du dossier de téléchargement) ; le moteur les fait entrer par le même circuit Asset Vault
 * puis supprime le fichier temporaire. Aucune vidéo n'est gardée entière en mémoire.
 */
export type ResultFile = { mime: string; bytes: Uint8Array; path?: undefined } | { mime: string; path: string; size: number; bytes?: undefined };

export type SubmitResult =
  | { state: "done"; files: ResultFile[]; cost?: ActualCost }
  | { state: "queued"; remoteJobId: string; /** Coût annoncé à la création (ex. Resp.credits PixVerse). */ cost?: ActualCost }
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
  /** Annulation (si supportsCancel). `confirmed` = le fournisseur a confirmé l'arrêt ; sinon la tâche continue peut-être. */
  cancel?(cred: Credential, remoteJobId: string): Promise<{ confirmed: boolean }>;
  /** Phase 4.5 bis : supprime les téléchargements partiels d'une tâche (fin définitive, abandon). Sans effet chez le fournisseur. */
  discardDownload?(remoteJobId: string): Promise<void>;
  classifyError(err: unknown): ProviderError;
}
