/**
 * Moteur de génération (phase 4.3) — schémas et types partagés serveur / écran.
 */
import { z } from "zod";
import { promptContextSchema } from "./prompts.js";
import type { GenerationKind } from "./index.js";

export const GENERATION_STATUSES = ["queued", "preparing", "running", "succeeded", "failed", "cancelled"] as const;
export type GenerationStatus = (typeof GENERATION_STATUSES)[number];
export const GENERATION_STATUS_LABELS: Record<GenerationStatus, string> = {
  queued: "En attente", preparing: "Préparation", running: "En cours", succeeded: "Terminé", failed: "Échoué", cancelled: "Annulé",
};
export const TERMINAL_STATUSES: readonly GenerationStatus[] = ["succeeded", "failed", "cancelled"];

export type CostNature = "real" | "simulated";
export const COST_NATURE_LABELS: Record<CostNature, string> = { real: "Réel", simulated: "Simulé (aucune dépense)" };
export type BudgetScope = "user" | "project" | "episode";
export const BUDGET_SCOPE_LABELS: Record<BudgetScope, string> = { user: "Tout le compte", project: "Projet", episode: "Épisode" };
export type BudgetPeriod = "month" | "total";
export const BUDGET_PERIOD_LABELS: Record<BudgetPeriod, string> = { month: "Par mois (UTC)", total: "Au total" };

/** Clé d'idempotence fournie par l'écran à chaque clic : un double envoi ne crée jamais deux générations. */
export const idempotencyKeySchema = z.string().regex(/^[A-Za-z0-9_-]{8,128}$/, "Clé d'idempotence invalide");

/**
 * Phase 4.5 — options vidéo NORMALISÉES (identiques pour tous les fournisseurs vidéo). Vérifiées côté serveur contre
 * ce que déclare le modèle choisi (durées, résolutions, formats, modes).
 */
export const VIDEO_RESOLUTIONS = ["360p", "540p", "720p", "1080p"] as const;
export const videoOptionsSchema = z.object({
  duration_sec: z.number().int().min(1).max(60).optional(),
  resolution: z.enum(VIDEO_RESOLUTIONS).optional(),
  aspect_ratio: z.string().regex(/^\d{1,2}:\d{1,2}$/).optional(),
  video_mode: z.enum(["text", "image"]).optional(),
}).strict();
export type VideoOptions = z.infer<typeof videoOptionsSchema>;
export const ASPECT_LABELS: Record<string, string> = {
  "9:16": "9:16 · vertical", "16:9": "16:9 · horizontal", "1:1": "1:1 · carré", "4:3": "4:3 · horizontal", "3:4": "3:4 · vertical",
  "2:3": "2:3 · vertical", "3:2": "3:2 · horizontal", "21:9": "21:9 · cinéma",
};

/** Phase 4.6 : voix du personnage (version courante validée par défaut, ou une version précise pour une écoute d'essai). */
export const voiceSelectionSchema = z.object({ voiceId: z.string().uuid(), versionId: z.string().uuid().optional() }).strict();
export const generationCreateSchema = promptContextSchema.extend({
  video: videoOptionsSchema.optional(),
  voice: voiceSelectionSchema.optional(),
  templateId: z.string().uuid(),
  model: z.string().regex(/^[a-z0-9][a-z0-9-]{1,40}\/[a-z0-9][a-z0-9._-]{0,80}$/),
  episodeId: z.string().uuid().optional(),
  idempotencyKey: idempotencyKeySchema,
  confirmBudgetOverride: z.boolean().optional(),
});
export const generationEstimateSchema = generationCreateSchema.omit({ idempotencyKey: true, confirmBudgetOverride: true });
export const generationRetrySchema = z.object({ confirmBudgetOverride: z.boolean().optional() });

export type UnknownResolution = "not_executed" | "executed" | "resubmitted";
/**
 * Résolution contrôlée d'un « résultat inconnu » (phase 4.4) :
 *  - not_executed : l'utilisateur a vérifié chez le fournisseur que rien n'a tourné → aucun coût ;
 *  - executed     : ça a tourné mais le résultat est perdu → coût confirmé ;
 *  - resubmit     : relancer malgré le risque de doublon → exige acknowledgeDuplicateRisk, coût présumé compté.
 */
export const unknownResolveSchema = z.discriminatedUnion("decision", [
  z.object({ decision: z.literal("not_executed") }),
  z.object({ decision: z.literal("executed") }),
  z.object({ decision: z.literal("resubmit"), acknowledgeDuplicateRisk: z.literal(true), confirmBudgetOverride: z.boolean().optional() }),
]);

const money = z.union([z.number(), z.string().regex(/^\d{1,8}(\.\d{1,6})?$/)]).transform(Number)
  .refine((n) => Number.isFinite(n) && n > 0 && n < 1e8, "Montant invalide");
export const budgetCreateSchema = z.object({
  scope: z.enum(["user", "project", "episode"]),
  projectId: z.string().uuid().optional(),
  episodeId: z.string().uuid().optional(),
  period: z.enum(["month", "total"]),
  nature: z.enum(["real", "simulated"]).default("real"),
  /** Devise du plafond : seuls les coûts de cette devise sont comptés (aucune conversion). */
  currency: z.enum(["EUR", "USD"]).default("EUR"),
  limitAmount: money,
}).refine((b) => (b.scope === "user" ? !b.projectId && !b.episodeId : b.scope === "project" ? b.projectId && !b.episodeId : b.episodeId && !b.projectId),
  "Cible incohérente avec la portée du budget");
export const budgetUpdateSchema = z.object({ limitAmount: money });

export interface BudgetCheck {
  budgetId: string; scope: BudgetScope; period: BudgetPeriod; nature: CostNature; targetName: string | null;
  /** spent = constaté − remboursements CONFIRMÉS ; refundPending = coûts dont le remboursement est « inconnu » (jamais déduits). */
  limit: number; spent: number; refunded: number; refundPending: number; presumed: number; committed: number; requested: number | null; projected: number | null; exceeded: boolean; unknownCost: boolean;
  /** Devise du budget ; une demande dans une autre devise n'est jamais convertie (confirmation exigée). */
  currency: string; currencyMismatch: boolean;
}
export type RefundStatus = "unknown" | "confirmed" | "refused";
export interface RefundInfo {
  /** État courant : unknown (à confirmer, jamais déduit) · confirmed (montant déduit) · refused (aucun remboursement). */
  status: RefundStatus; amount: number | null; source: "provider_policy" | "user" | "simulated"; note: string | null; at: string;
  history: Array<{ status: RefundStatus; amount: number | null; source: string; at: string }>;
}
export interface GenerationCostInfo {
  /** Identifiant du coût (pour déclarer un remboursement). */
  id: string;
  type: "estimated" | "actual"; nature: CostNature; amount: number | null; currency: string; unit: string | null;
  quantity: number | null; source: "published" | "reported" | "unknown" | "presumed" | "confirmed"; attemptNo: number | null; createdAt: string;
  /** Coûts réels seulement : remboursement (null = aucun ouvert) et coût net (coût − remboursement CONFIRMÉ). */
  refund: RefundInfo | null; net: number | null;
}
/** Issue précise d'une annulation (phase 4.5 bis) ; null = pas annulée, ou annulée avant cette phase (issue non suivie). */
export type CancelState = "before_submit" | "remote_cancelled" | "watching" | "completed_after_cancel" | "failed_after_cancel" | "remote_unknown";
export const CANCEL_STATE_LABELS: Record<CancelState, string> = {
  before_submit: "Annulée avant envoi : rien n'a été lancé chez le fournisseur",
  remote_cancelled: "Annulée chez le fournisseur (annulation confirmée)",
  watching: "Suivi arrêté — le fournisseur ne permet pas d'annuler : sa tâche est observée pour savoir si elle se termine",
  completed_after_cancel: "Terminée chez le fournisseur malgré l'annulation : coût dû, vidéo gardée en brouillon",
  failed_after_cancel: "Échouée chez le fournisseur après l'annulation",
  remote_unknown: "Issue inconnue chez le fournisseur : à vérifier puis à trancher",
};
export const refundDeclareSchema = z.discriminatedUnion("decision", [
  z.object({ decision: z.literal("confirmed"), amount: z.number().positive().max(1e9), note: z.string().trim().max(500).optional() }).strict(),
  z.object({ decision: z.literal("refused"), note: z.string().trim().max(500).optional() }).strict(),
]);
export interface GenerationAttemptInfo {
  attemptNo: number; status: "submitting" | "running" | "succeeded" | "failed" | "abandoned";
  startedAt: string; submittedAt: string | null; finishedAt: string | null; errorCode: string | null; errorMessage: string | null; retryable: boolean | null;
}
export interface GenerationEventInfo { fromStatus: GenerationStatus | null; toStatus: GenerationStatus; attemptNo: number | null; actor: string; reason: string | null; at: string }
export interface GenerationResultInfo { position: number; assetId: string; assetVersion: number; mimeType: string; kind: string }
export interface GenerationInfo {
  id: string; status: GenerationStatus; kind: GenerationKind; adapterId: string; modelId: string; simulated: boolean;
  templateId: string; templateName: string | null; templateVersion: number | null; projectId: string | null; episodeId: string | null; sceneId: string | null; shotId: string | null;
  prompt: string; attemptCount: number; maxAttempts: number; nextRunAt: string; deadlineAt: string;
  cancelRequested: boolean; lastErrorCode: string | null; lastErrorMessage: string | null; budgetOverride: boolean;
  /** Issue inconnue chez un fournisseur sans idempotence : jamais renvoyée automatiquement. */
  outcomeUnknown: boolean; unknownResolution: UnknownResolution | null; unknownResolvedAt: string | null;
  cancelState: CancelState | null; watchUntil: string | null;
  /** Voix utilisée (phase 4.6) : version figée de la fiche vocale du personnage. */
  voice: { voiceId: string; versionId: string; version: number; voiceKey: string; language: string; draft: boolean } | null;
  /** Options vidéo demandées (vidéo uniquement) et nombre d'images de référence envoyées. */
  video: VideoOptions | null; referencesSent: number;
  estimated: { amount: number | null; currency: string; nature: CostNature };
  createdAt: string; startedAt: string | null; finishedAt: string | null;
}
export interface GenerationDetail extends GenerationInfo {
  attempts: GenerationAttemptInfo[]; events: GenerationEventInfo[]; results: GenerationResultInfo[]; costs: GenerationCostInfo[];
}
export interface CostSummary {
  /** Une ligne par nature ET par devise : réel et simulé, euros et dollars ne sont jamais additionnés. */
  nature: CostNature; currency: string; estimatedOpen: number; actual: number; unknownCount: number;
  /**
   * `actual` = constaté (publié, rapporté ou confirmé) ; `presumed` = exécutions sans résultat exploitable, À PART
   * (jamais additionné à `actual`) ; réel et simulé sont des lignes différentes.
   */
  presumed: number; unresolvedUnknown: number;
  /** Phase 4.5 bis : remboursements CONFIRMÉS (déduits de `net`), coûts au remboursement inconnu (jamais déduits), net = actual − refunded. */
  refunded: number; refundPending: number; net: number;
  byProvider: Array<{ adapterId: string; modelId: string; actual: number; count: number }>;
}
