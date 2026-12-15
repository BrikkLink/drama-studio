/** Définitions de base des médias (partagées par le worker média, la production et le Final Cut). */
import { z } from "zod";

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

const msB = (max: number) => z.number().int().min(0).max(max);
export const subtitleCueSchema = z.object({
  startMs: msB(3_600_000), endMs: msB(3_600_000),
  text: z.string().trim().min(1).max(300).refine((t) => !/[\u0000-\u0008\u000b-\u001f]/.test(t), "Caractères de contrôle interdits"),
}).strict().refine((c) => c.endMs > c.startMs, "Fin avant le début");
export type SubtitleCue = z.infer<typeof subtitleCueSchema>;
