/**
 * Phase 4.9 — worker média : liste FERMÉE d'opérations. Aucune commande libre : chaque opération est un schéma
 * strict, traduit en arguments FFmpeg par le serveur (`@drama/media-engine`), jamais par le navigateur.
 * Les fichiers d'entrée sont des versions de l'Asset Vault du même compte ; les originaux ne sont jamais modifiés,
 * le résultat entre dans l'Asset Vault comme une nouvelle ressource.
 */
import { z } from "zod";
import { DEFAULT_COHERENCE_THRESHOLDS, coherenceThresholdsSchema } from "./coherence.js";

const uuid = z.string().uuid();
export const assetRefSchema = z.object({ assetId: uuid, version: z.number().int().positive().optional() }).strict();
export type AssetRef = z.infer<typeof assetRefSchema>;

export const MEDIA_ASPECTS = ["9:16", "16:9", "1:1"] as const;
export type MediaAspect = (typeof MEDIA_ASPECTS)[number];
export const MEDIA_HEIGHTS = [720, 1080, 2160] as const;
export const MEDIA_FPS = [24, 25, 30] as const;
export const MEDIA_CODECS = ["h264", "h265"] as const;

/** Dimensions exactes d'une sortie : « 1080 » = le petit côté (1080 × 1920 en vertical). */
export function outputSize(aspect: MediaAspect, shortSide: number): { width: number; height: number } {
  const long = Math.round((shortSide * 16) / 9 / 2) * 2;
  if (aspect === "9:16") return { width: shortSide, height: long };
  if (aspect === "16:9") return { width: long, height: shortSide };
  return { width: shortSide, height: shortSide };
}

export const outputFormatSchema = z.object({
  aspect: z.enum(MEDIA_ASPECTS).default("9:16"),
  resolution: z.union([z.literal(720), z.literal(1080), z.literal(2160)]).default(1080),
  fps: z.union([z.literal(24), z.literal(25), z.literal(30)]).default(25),
  codec: z.enum(MEDIA_CODECS).default("h264"),
}).strict();
export type OutputFormat = z.infer<typeof outputFormatSchema>;

const ms = (max: number) => z.number().int().min(0).max(max);
export const expectationsSchema = z.object({
  width: z.number().int().min(16).max(8192).optional(),
  height: z.number().int().min(16).max(8192).optional(),
  aspect: z.enum(MEDIA_ASPECTS).optional(),
  minDurationMs: ms(3_600_000).optional(),
  maxDurationMs: ms(3_600_000).optional(),
  audio: z.enum(["required", "forbidden", "any"]).default("any"),
  container: z.enum(["mp4", "mov", "wav", "mp3", "aac", "flac"]).optional(),
}).strict();
export type MediaExpectations = z.infer<typeof expectationsSchema>;

export const subtitleCueSchema = z.object({
  startMs: ms(3_600_000), endMs: ms(3_600_000),
  text: z.string().trim().min(1).max(300).refine((t) => !/[\u0000-\u0008\u000b-\u001f]/.test(t), "Caractères de contrôle interdits"),
}).strict().refine((c) => c.endMs > c.startMs, "Fin avant le début");
export type SubtitleCue = z.infer<typeof subtitleCueSchema>;

export const mediaOpSchema = z.discriminatedUnion("op", [
  /** Contrôle technique (ffprobe + décodage complet) ; aucun fichier produit. */
  z.object({ op: z.literal("check"), source: assetRefSchema, expect: expectationsSchema.optional() }).strict(),
  /** Découpe d'une vidéo ou d'un audio. */
  z.object({ op: z.literal("trim"), source: assetRefSchema, startMs: ms(3_600_000), endMs: ms(3_600_000) }).strict()
    .refine((o) => o.endMs - o.startMs >= 100, "Durée de découpe trop courte (100 ms minimum)"),
  /** Pose une ou plusieurs répliques sur une vidéo (image copiée, son remixé). */
  z.object({
    op: z.literal("mix_lines"), video: assetRefSchema,
    lines: z.array(z.object({ audio: assetRefSchema, atMs: ms(600_000), gainDb: z.number().min(-30).max(12).default(0) }).strict()).min(1).max(20),
    keepOriginalAudio: z.boolean().default(false), originalGainDb: z.number().min(-40).max(6).default(-12),
  }).strict(),
  /** Assemble des clips (normalisés au format de sortie) en une seule vidéo. */
  z.object({
    op: z.literal("assemble"),
    clips: z.array(z.object({ source: assetRefSchema, startMs: ms(3_600_000).optional(), endMs: ms(3_600_000).optional() }).strict()).min(1).max(60),
    format: outputFormatSchema,
  }).strict(),
  /** Rendu final : format, codec, sous-titres incrustés ou en piste. */
  z.object({
    op: z.literal("render_final"), source: assetRefSchema, format: outputFormatSchema,
    subtitles: z.array(subtitleCueSchema).max(500).default([]), burnSubtitles: z.boolean().default(true),
    loudnessNormalize: z.boolean().default(true),
  }).strict(),
  /** Phase 4.11 — cohérence visuelle (couleurs, lumière, structure) d'une vidéo ou image face à un jeu de référence. */
  z.object({
    op: z.literal("analyze"), source: assetRefSchema, references: z.array(assetRefSchema).min(1).max(12),
    samples: z.number().int().min(1).max(12).default(5), thresholds: coherenceThresholdsSchema.default(DEFAULT_COHERENCE_THRESHOLDS),
  }).strict(),
]);
export type MediaOp = z.infer<typeof mediaOpSchema>;
export type MediaOpName = MediaOp["op"];
export const MEDIA_OP_LABELS: Record<MediaOpName, string> = {
  check: "Contrôle technique", analyze: "Contrôle de cohérence", trim: "Découpe", mix_lines: "Pose des répliques", assemble: "Assemblage", render_final: "Rendu final",
};

export const mediaJobCreateSchema = z.object({
  idempotencyKey: z.string().regex(/^[A-Za-z0-9_-]{8,128}$/),
  projectId: uuid.optional(), shotId: uuid.optional(), sceneId: uuid.optional(),
  spec: mediaOpSchema,
}).strict();
export const MEDIA_JOB_STATUS_LABELS = { pending: "En attente", running: "En cours", completed: "Terminée", failed: "Échouée", canceled: "Annulée" } as const;

// ---------------------------------------------------------------- rapports

export interface MediaStreamInfo { codec: string; startMs: number; durationMs: number | null }
export interface MediaInfo {
  container: string; durationMs: number | null; sizeBytes: number | null; bitRate: number | null;
  video: (MediaStreamInfo & { width: number; height: number; fps: number | null; pixFmt: string | null }) | null;
  audio: (MediaStreamInfo & { sampleRate: number | null; channels: number | null }) | null;
}
export interface QcCheck { code: string; level: "error" | "warning" | "ok"; message: string; expected?: unknown; actual?: unknown }
export interface QcReport { format: "drama-qc/1"; ok: boolean; info: MediaInfo; decodeErrors: number; checks: QcCheck[] }

/** Contrôles techniques purs (testables sans FFmpeg) à partir des mesures. */
export function evaluateQc(info: MediaInfo, decodeErrors: number, e: Partial<MediaExpectations> = {}): QcReport {
  const checks: QcCheck[] = [];
  const add = (code: string, level: QcCheck["level"], message: string, expected?: unknown, actual?: unknown) => checks.push({ code, level, message, expected, actual });
  if (decodeErrors > 0) add("corrupted", "error", `Fichier corrompu : ${decodeErrors} erreur(s) au décodage complet`, 0, decodeErrors);
  else add("decodes", "ok", "Décodage complet sans erreur");
  if (!info.video && !info.audio) add("no_streams", "error", "Aucun flux audio ni vidéo");
  if (e.container && info.container !== e.container) add("container", "error", `Conteneur ${info.container} au lieu de ${e.container}`, e.container, info.container);
  const v = info.video;
  if ((e.width || e.height || e.aspect) && !v) add("video_missing", "error", "Vidéo attendue, aucun flux vidéo");
  if (v) {
    if (e.width && v.width !== e.width) add("width", "error", `Largeur ${v.width} au lieu de ${e.width}`, e.width, v.width);
    if (e.height && v.height !== e.height) add("height", "error", `Hauteur ${v.height} au lieu de ${e.height}`, e.height, v.height);
    if (e.aspect) {
      const [a, b] = e.aspect.split(":").map(Number) as [number, number];
      const ratio = v.width / v.height;
      if (Math.abs(ratio - a / b) > 0.01) add("aspect", "error", `Format ${v.width}×${v.height} : pas du ${e.aspect}`, e.aspect, `${v.width}×${v.height}`);
      else add("aspect", "ok", `Format ${e.aspect} respecté`);
    }
    if (v.width % 2 || v.height % 2) add("odd_size", "warning", "Dimensions impaires : certains lecteurs refusent ce fichier");
  }
  const d = info.durationMs;
  if (e.minDurationMs !== undefined && (d ?? 0) < e.minDurationMs) add("too_short", "error", `Durée ${d ?? "?"} ms < ${e.minDurationMs} ms`, e.minDurationMs, d);
  if (e.maxDurationMs !== undefined && d !== null && d > e.maxDurationMs) add("too_long", "error", `Durée ${d} ms > ${e.maxDurationMs} ms`, e.maxDurationMs, d);
  if (e.audio === "required" && !info.audio) add("audio_missing", "error", "Piste audio manquante");
  if (e.audio === "forbidden" && info.audio) add("audio_present", "error", "Piste audio présente alors qu'elle est interdite");
  if (v && info.audio) {
    const offset = info.audio.startMs - v.startMs;
    // Même tolérance que le lip sync (EBU R37) : son en avance ≤ 40 ms, en retard ≤ 60 ms.
    if (offset < -40 || offset > 60) add("av_offset", "error", `Décalage audio / vidéo au démarrage de ${offset} ms (tolérance −40 / +60)`, "−40…+60", offset);
    else add("av_offset", "ok", `Audio et vidéo calés (${offset} ms)`);
    if (v.durationMs !== null && info.audio.durationMs !== null && Math.abs(v.durationMs - info.audio.durationMs) > 200) {
      add("av_length", "warning", `Durées différentes : vidéo ${v.durationMs} ms, audio ${info.audio.durationMs} ms`, v.durationMs, info.audio.durationMs);
    }
  }
  return { format: "drama-qc/1", ok: !checks.some((c) => c.level === "error"), info, decodeErrors, checks };
}

/** Sous-titres au format SubRip, écrits par le serveur (texte nettoyé, jamais interprété par FFmpeg). */
export function toSrt(cues: SubtitleCue[]): string {
  const t = (n: number) => {
    const h = Math.floor(n / 3_600_000), m = Math.floor(n / 60_000) % 60, s = Math.floor(n / 1000) % 60, r = n % 1000;
    return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")},${String(r).padStart(3, "0")}`;
  };
  return [...cues].sort((a, b) => a.startMs - b.startMs)
    .map((c, i) => `${i + 1}\n${t(c.startMs)} --> ${t(c.endMs)}\n${c.text.replace(/\r/g, "").replace(/\n{2,}/g, "\n").replace(/[<{}\\]/g, "")}\n`).join("\n");
}
