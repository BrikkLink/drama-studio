/**
 * Phase 4.10 — graphe de production : réglages, libellés et règles partagés serveur / écran.
 */
import { z } from "zod";
import { assetRefSchema, outputFormatSchema } from "./media-ops.js";

export const productionSettingsSchema = z.object({
  format: outputFormatSchema.default({ aspect: "9:16", resolution: 1080, fps: 25, codec: "h264" }),
  subtitles: z.boolean().default(true),
  burnSubtitles: z.boolean().default(true),
  keepOriginalAudio: z.boolean().default(true),
}).strict();
export type ProductionSettings = z.infer<typeof productionSettingsSchema>;
export const productionCreateSchema = z.object({
  title: z.string().trim().min(1).max(200).optional(),
  settings: productionSettingsSchema.default({ format: { aspect: "9:16", resolution: 1080, fps: 25, codec: "h264" }, subtitles: true, burnSubtitles: true, keepOriginalAudio: true }),
}).strict();
export const provideResultSchema = z.object({ asset: assetRefSchema, note: z.string().trim().max(500).optional() }).strict();

export const PRODUCTION_STATUS_LABELS = { draft: "Plan à confirmer", running: "En production", paused: "En pause", completed: "Terminée", canceled: "Annulée" } as const;
export const PRODUCTION_TASK_STATUS_LABELS = {
  blocked: "En attente des étapes précédentes", needs_input: "À fournir", queued: "Prête", running: "En cours",
  awaiting_validation: "À valider", validated: "Validée", failed: "Échouée", canceled: "Annulée",
} as const;
export type ProductionTaskKind = "video" | "voice" | "lipsync" | "mix" | "scene_assembly" | "render";
export const PRODUCTION_TASK_KIND_LABELS: Record<ProductionTaskKind, string> = {
  video: "Vidéo du plan", voice: "Voix", lipsync: "Lip sync (piste validée)", mix: "Pose des voix", scene_assembly: "Assemblage de la scène", render: "Rendu final",
};
/** Étapes dont le résultat est un fichier fourni par l'utilisateur (aucune génération automatique avant le jalon réel). */
export const PROVIDED_KINDS: ProductionTaskKind[] = ["video", "voice"];
