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

export const generationCreateSchema = promptContextSchema.extend({
  templateId: z.string().uuid(),
  model: z.string().regex(/^[a-z0-9][a-z0-9-]{1,40}\/[a-z0-9][a-z0-9._-]{0,80}$/),
  episodeId: z.string().uuid().optional(),
  idempotencyKey: idempotencyKeySchema,
  confirmBudgetOverride: z.boolean().optional(),
});
export const generationEstimateSchema = generationCreateSchema.omit({ idempotencyKey: true, confirmBudgetOverride: true });
export const generationRetrySchema = z.object({ confirmBudgetOverride: z.boolean().optional() });

const money = z.union([z.number(), z.string().regex(/^\d{1,8}(\.\d{1,6})?$/)]).transform(Number)
  .refine((n) => Number.isFinite(n) && n > 0 && n < 1e8, "Montant invalide");
export const budgetCreateSchema = z.object({
  scope: z.enum(["user", "project", "episode"]),
  projectId: z.string().uuid().optional(),
  episodeId: z.string().uuid().optional(),
  period: z.enum(["month", "total"]),
  nature: z.enum(["real", "simulated"]).default("real"),
  limitAmount: money,
}).refine((b) => (b.scope === "user" ? !b.projectId && !b.episodeId : b.scope === "project" ? b.projectId && !b.episodeId : b.episodeId && !b.projectId),
  "Cible incohérente avec la portée du budget");
export const budgetUpdateSchema = z.object({ limitAmount: money });

export interface BudgetCheck {
  budgetId: string; scope: BudgetScope; period: BudgetPeriod; nature: CostNature; targetName: string | null;
  limit: number; spent: number; committed: number; requested: number | null; projected: number | null; exceeded: boolean; unknownCost: boolean;
}
export interface GenerationCostInfo {
  type: "estimated" | "actual"; nature: CostNature; amount: number | null; currency: string; unit: string | null;
  quantity: number | null; source: "published" | "reported" | "unknown"; attemptNo: number | null; createdAt: string;
}
export interface GenerationAttemptInfo {
  attemptNo: number; status: "submitting" | "running" | "succeeded" | "failed" | "abandoned";
  startedAt: string; submittedAt: string | null; finishedAt: string | null; errorCode: string | null; errorMessage: string | null; retryable: boolean | null;
}
export interface GenerationEventInfo { fromStatus: GenerationStatus | null; toStatus: GenerationStatus; attemptNo: number | null; actor: string; reason: string | null; at: string }
export interface GenerationResultInfo { position: number; assetId: string; assetVersion: number; mimeType: string; kind: string }
export interface GenerationInfo {
  id: string; status: GenerationStatus; kind: GenerationKind; adapterId: string; modelId: string; simulated: boolean;
  templateId: string; templateName: string | null; templateVersion: number | null; projectId: string | null; episodeId: string | null; sceneId: string | null;
  prompt: string; attemptCount: number; maxAttempts: number; nextRunAt: string; deadlineAt: string;
  cancelRequested: boolean; lastErrorCode: string | null; lastErrorMessage: string | null; budgetOverride: boolean;
  estimated: { amount: number | null; currency: string; nature: CostNature };
  createdAt: string; startedAt: string | null; finishedAt: string | null;
}
export interface GenerationDetail extends GenerationInfo {
  attempts: GenerationAttemptInfo[]; events: GenerationEventInfo[]; results: GenerationResultInfo[]; costs: GenerationCostInfo[];
}
export interface CostSummary {
  nature: CostNature; currency: string; estimatedOpen: number; actual: number; unknownCount: number;
  byProvider: Array<{ adapterId: string; modelId: string; actual: number; count: number }>;
}
