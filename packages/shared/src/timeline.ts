/**
 * Phase 7 — Final Cut : timeline multipiste et Sound Lab.
 *
 * Une timeline = une piste vidéo ordonnée (clips découpés, transitions) + des pistes audio (dialogues, musique,
 * bruitages, ambiance) placées dans le temps + des sous-titres. Le rendu est une opération FERMÉE du worker média
 * (`render_timeline`) : les fichiers d'origine ne sont jamais modifiés.
 */
import { z } from "zod";
import { assetRefSchema, outputFormatSchema, subtitleCueSchema } from "./media-base.js";

const ms = (max: number) => z.number().int().min(0).max(max);
const id = z.string().regex(/^[A-Za-z0-9_-]{1,40}$/);
export const TRANSITIONS = ["cut", "crossfade", "dip_black"] as const;
export const TRANSITION_LABELS: Record<(typeof TRANSITIONS)[number], string> = { cut: "Coupe franche", crossfade: "Fondu enchaîné", dip_black: "Fondu au noir" };
export const AUDIO_TRACKS = ["dialogue", "music", "sfx", "ambiance"] as const;
export type AudioTrack = (typeof AUDIO_TRACKS)[number];
export const AUDIO_TRACK_LABELS: Record<AudioTrack, string> = { dialogue: "Dialogues", music: "Musique", sfx: "Bruitages", ambiance: "Ambiance" };

export const videoClipSchema = z.object({
  id, source: assetRefSchema, inMs: ms(3_600_000).optional(), outMs: ms(3_600_000).optional(),
  /** Transition QUI MÈNE à ce clip depuis le précédent (ignorée pour le premier). */
  transition: z.object({ type: z.enum(TRANSITIONS).default("cut"), durationMs: z.number().int().min(0).max(3000).default(0) }).strict().default({ type: "cut", durationMs: 0 }),
  gainDb: z.number().min(-40).max(12).default(0),
  muted: z.boolean().default(false),
}).strict();
export const audioClipSchema = z.object({
  id, track: z.enum(AUDIO_TRACKS), source: assetRefSchema, startMs: ms(3_600_000),
  inMs: ms(3_600_000).optional(), outMs: ms(3_600_000).optional(),
  gainDb: z.number().min(-40).max(12).default(0), fadeInMs: ms(10_000).default(0), fadeOutMs: ms(10_000).default(0),
}).strict();
export const timelineDataSchema = z.object({
  format: outputFormatSchema.default({ aspect: "9:16", resolution: 1080, fps: 25, codec: "h264" }),
  video: z.array(videoClipSchema).max(60).default([]),
  audio: z.array(audioClipSchema).max(100).default([]),
  subtitles: z.array(subtitleCueSchema).max(500).default([]),
  burnSubtitles: z.boolean().default(true),
  /** Musique baissée automatiquement pendant les dialogues (compression déclenchée par la voix). */
  ducking: z.object({ enabled: z.boolean().default(true), amountDb: z.number().min(3).max(30).default(12) }).strict().default({ enabled: true, amountDb: 12 }),
  loudnessNormalize: z.boolean().default(true),
}).strict();
export type TimelineData = z.infer<typeof timelineDataSchema>;
export type VideoClip = z.infer<typeof videoClipSchema>;
export type AudioClip = z.infer<typeof audioClipSchema>;
export const emptyTimeline = (): TimelineData => timelineDataSchema.parse({});

export const timelineCreateSchema = z.object({ projectId: z.string().uuid(), title: z.string().trim().min(1).max(200), data: timelineDataSchema.optional() }).strict();
export const timelineUpdateSchema = z.object({ title: z.string().trim().min(1).max(200).optional(), data: timelineDataSchema, baseRevision: z.number().int().min(1) }).strict();

export interface ClipLayout { id: string; startMs: number; endMs: number; durationMs: number; transitionMs: number; problems: string[] }
export interface TimelineLayout { video: ClipLayout[]; audio: Array<ClipLayout & { track: AudioTrack }>; totalMs: number; problems: string[] }

/**
 * Placement des clips (fonction pure, partagée écran / serveur). `durations` : durée réelle de chaque fichier
 * (clé « assetId:version »). Une transition chevauche la fin du clip précédent.
 */
export function layoutTimeline(t: TimelineData, durations: Record<string, number | null>): TimelineLayout {
  const problems: string[] = [];
  const key = (r: { assetId: string; version?: number | undefined }) => `${r.assetId}:${r.version ?? ""}`;
  const video: ClipLayout[] = []; let cursor = 0;
  t.video.forEach((c, i) => {
    const p: string[] = [];
    const full = durations[key(c.source)] ?? null;
    if (full === null) p.push("Durée du fichier inconnue");
    const inMs = c.inMs ?? 0; const outMs = Math.min(c.outMs ?? full ?? 0, full ?? Number.MAX_SAFE_INTEGER);
    const d = Math.max(0, outMs - inMs);
    if (d < 100) p.push("Clip trop court après découpe (100 ms minimum)");
    let tr = i === 0 || c.transition.type === "cut" ? 0 : c.transition.durationMs;
    const prev = video[i - 1];
    if (tr > 0 && prev && (tr >= d || tr >= prev.durationMs)) { p.push("Transition plus longue qu'un des deux clips : ramenée à une coupe"); tr = 0; }
    const start = Math.max(0, cursor - tr);
    video.push({ id: c.id, startMs: start, endMs: start + d, durationMs: d, transitionMs: tr, problems: p });
    cursor = start + d;
  });
  const totalVideo = cursor;
  const audio = t.audio.map((c) => {
    const p: string[] = [];
    const full = durations[key(c.source)] ?? null;
    if (full === null) p.push("Durée du fichier inconnue");
    const inMs = c.inMs ?? 0; const outMs = Math.min(c.outMs ?? full ?? 0, full ?? Number.MAX_SAFE_INTEGER);
    const d = Math.max(0, outMs - inMs);
    if (d < 50) p.push("Clip audio vide après découpe");
    if (c.startMs + d > totalVideo && totalVideo > 0) p.push(`Dépasse la fin de la vidéo de ${c.startMs + d - totalVideo} ms : sera coupé`);
    if (c.fadeInMs + c.fadeOutMs > d) p.push("Fondus plus longs que le clip");
    return { id: c.id, track: c.track, startMs: c.startMs, endMs: c.startMs + d, durationMs: d, transitionMs: 0, problems: p };
  });
  if (!t.video.length) problems.push("Aucun clip vidéo");
  for (const s of t.subtitles) if (s.startMs >= totalVideo && totalVideo > 0) { problems.push("Sous-titres après la fin de la vidéo : ignorés au rendu"); break; }
  return { video, audio, totalMs: totalVideo, problems };
}

// ---------------------------------------------------------------- Sound Lab

export const ASSET_AUDIO_CATEGORIES = ["dialogue", "music", "sfx", "ambiance"] as const;
export const cleanAudioSchema = z.object({
  denoise: z.boolean().default(true),
  highpassHz: z.union([z.literal(0), z.literal(80), z.literal(120)]).default(80),
  lowpassHz: z.union([z.literal(0), z.literal(12000), z.literal(16000)]).default(0),
  trimSilence: z.boolean().default(false),
  normalize: z.boolean().default(true),
}).strict();
export type CleanAudioOptions = z.infer<typeof cleanAudioSchema>;

/** Métadonnées modifiables d'une ressource de l'Asset Vault (le fichier, lui, ne change jamais). */
export const ASSET_CATEGORIES = ["dialogue", "music", "sfx", "ambiance", "reference", "keyframe", "shot", "export", "other"] as const;
export const ASSET_CATEGORY_LABELS: Record<(typeof ASSET_CATEGORIES)[number], string> = {
  dialogue: "Dialogue", music: "Musique", sfx: "Bruitage", ambiance: "Ambiance", reference: "Référence", keyframe: "Image clé", shot: "Plan", export: "Export", other: "Autre",
};
export const assetMetaSchema = z.object({
  name: z.string().trim().min(1).max(200).optional(),
  description: z.string().trim().max(2000).nullable().optional(),
  category: z.enum(ASSET_CATEGORIES).nullable().optional(),
  license: z.string().trim().max(500).nullable().optional(),
  isFavorite: z.boolean().optional(),
}).strict().refine((o) => Object.keys(o).length > 0, "Aucune modification");

// ---------------------------------------------------------------- Asset Vault 2b

/** Tag : minuscules, lettres (accents compris), chiffres, espace, tiret, souligné ; 40 caractères max. */
export const normalizeTag = (t: string) => t.trim().toLowerCase().replace(/\s+/g, " ");
export const tagSchema = z.string().transform(normalizeTag).pipe(z.string().regex(/^[a-z0-9àâäçéèêëîïôöùûüÿœæ _-]{1,40}$/, "Tag invalide"));
export const assetTagsSchema = z.object({ tags: z.array(tagSchema).max(20) }).strict();
export const collectionSchema = z.object({ name: z.string().trim().min(1).max(100), description: z.string().trim().max(500).nullable().optional() }).strict();
