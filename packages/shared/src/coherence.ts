/**
 * Phase 4.11 — contrôle de cohérence visuelle, calculé localement (aucun modèle téléchargé).
 *
 * Ce qui est mesuré : palette de couleurs (histogramme HSV), lumière (luminosité, contraste, saturation),
 * structure de l'image (empreinte perceptuelle dHash). Comparé à un JEU DE RÉFÉRENCE propre à la série.
 * Ce qui n'est PAS mesuré : la ressemblance d'un visage (pas de reconnaissance faciale). L'identité d'un personnage
 * reste validée par l'utilisateur ; ces indicateurs servent à repérer une dérive de style, de lumière ou de cadrage.
 */
import { z } from "zod";

export const COHERENCE_SIZE = 64;
export const coherenceThresholdsSchema = z.object({
  /** Proximité minimale de la palette (0 = rien en commun, 1 = identique). */
  palette: z.number().min(0).max(1).default(0.55),
  /** Proximité minimale de la lumière (luminosité, contraste, saturation). */
  light: z.number().min(0).max(1).default(0.7),
  /** Proximité minimale de la structure (empreinte perceptuelle) — utile pour les plans d'un même cadrage. */
  structure: z.number().min(0).max(1).default(0.0),
}).strict();
export type CoherenceThresholds = z.infer<typeof coherenceThresholdsSchema>;
export const DEFAULT_COHERENCE_THRESHOLDS: CoherenceThresholds = { palette: 0.55, light: 0.7, structure: 0 };

export interface FrameStats { luma: number; contrast: number; saturation: number; hist: number[]; hash: string }
export interface CoherenceScores { palette: number; light: number; structure: number }
export interface CoherenceReport {
  format: "drama-coherence/1";
  method: string;
  notice: string;
  frames: Array<{ tMs: number | null; luma: number; contrast: number; saturation: number; hash: string }>;
  references: Array<{ index: number; luma: number; contrast: number; saturation: number; hash: string }>;
  scores: CoherenceScores;
  perFrame: Array<{ tMs: number | null; scores: CoherenceScores }>;
  thresholds: CoherenceThresholds;
  verdict: "ok" | "drift";
  findings: string[];
}
export const COHERENCE_NOTICE = "Indicateurs de couleur, de lumière et de structure ; ce n'est pas une reconnaissance de visage : l'identité reste à valider à l'œil.";

const H_BINS = 12, S_BINS = 3, V_BINS = 3;

/** Statistiques d'une image RVB 8 bits (largeur × hauteur × 3). */
export function frameStats(rgb: Uint8Array, w: number, h: number): FrameStats {
  const hist = new Array<number>(H_BINS * S_BINS * V_BINS).fill(0);
  let sumY = 0, sumY2 = 0, sumS = 0;
  const n = w * h;
  const gray = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const r = rgb[i * 3]! / 255, g = rgb[i * 3 + 1]! / 255, b = rgb[i * 3 + 2]! / 255;
    const y = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    gray[i] = y; sumY += y; sumY2 += y * y;
    const mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn;
    const s = mx === 0 ? 0 : d / mx; sumS += s;
    let hue = 0;
    if (d > 0) hue = mx === r ? ((g - b) / d) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
    hue = (hue * 60 + 360) % 360;
    const hb = Math.min(H_BINS - 1, Math.floor((hue / 360) * H_BINS));
    const sb = Math.min(S_BINS - 1, Math.floor(s * S_BINS));
    const vb = Math.min(V_BINS - 1, Math.floor(mx * V_BINS));
    // Les gris (saturation faible) ne portent pas de teinte : rangés à part pour ne pas fausser la palette.
    hist[(sb === 0 ? 0 : hb) * S_BINS * V_BINS + sb * V_BINS + vb]! += 1;
  }
  const luma = sumY / n;
  return { luma, contrast: Math.sqrt(Math.max(0, sumY2 / n - luma * luma)), saturation: sumS / n, hist: hist.map((x) => x / n), hash: dHash(gray, w, h) };
}

/** Empreinte perceptuelle « différence » 64 bits (image réduite à 9 × 8 en niveaux de gris). */
export function dHash(gray: Float64Array, w: number, h: number): string {
  const cell = (x: number, y: number) => {
    let s = 0, c = 0;
    const x0 = Math.floor((x * w) / 9), x1 = Math.max(x0 + 1, Math.floor(((x + 1) * w) / 9));
    const y0 = Math.floor((y * h) / 8), y1 = Math.max(y0 + 1, Math.floor(((y + 1) * h) / 8));
    for (let yy = y0; yy < y1; yy++) for (let xx = x0; xx < x1; xx++) { s += gray[yy * w + xx]!; c++; }
    return s / c;
  };
  let bits = "";
  for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) bits += cell(x, y) < cell(x + 1, y) ? "1" : "0";
  let hex = "";
  for (let i = 0; i < 64; i += 4) hex += parseInt(bits.slice(i, i + 4), 2).toString(16);
  return hex;
}

export function hammingHex(a: string, b: string): number {
  let d = 0;
  for (let i = 0; i < Math.min(a.length, b.length); i++) { let x = parseInt(a[i]!, 16) ^ parseInt(b[i]!, 16); while (x) { d += x & 1; x >>= 1; } }
  return d;
}

/** Intersection d'histogrammes normalisés (1 = palettes identiques). */
export const histIntersection = (a: number[], b: number[]) => a.reduce((s, v, i) => s + Math.min(v, b[i] ?? 0), 0);

export function compareFrames(x: FrameStats, ref: FrameStats): CoherenceScores {
  const light = 1 - Math.min(1, (Math.abs(x.luma - ref.luma) * 2 + Math.abs(x.contrast - ref.contrast) * 2 + Math.abs(x.saturation - ref.saturation)) / 2);
  return { palette: round(histIntersection(x.hist, ref.hist)), light: round(Math.max(0, light)), structure: round(1 - hammingHex(x.hash, ref.hash) / 64) };
}
const round = (n: number) => Math.round(n * 1000) / 1000;

/**
 * Compare chaque image échantillon au jeu de référence : pour chaque image, on retient la référence la plus proche
 * (une série a plusieurs décors et personnages) ; le score global est la moyenne, le verdict suit les seuils.
 */
export function evaluateCoherence(frames: Array<{ tMs: number | null; stats: FrameStats }>, refs: FrameStats[], thresholds: CoherenceThresholds): CoherenceReport {
  const perFrame = frames.map((f) => {
    const all = refs.map((r) => compareFrames(f.stats, r));
    const best = all.reduce((a, b) => ((b.palette + b.light + b.structure) > (a.palette + a.light + a.structure) ? b : a), all[0] ?? { palette: 0, light: 0, structure: 0 });
    return { tMs: f.tMs, scores: best };
  });
  const avg = (k: keyof CoherenceScores) => round(perFrame.reduce((s, p) => s + p.scores[k], 0) / Math.max(1, perFrame.length));
  const scores = { palette: avg("palette"), light: avg("light"), structure: avg("structure") };
  const findings: string[] = [];
  if (!refs.length) findings.push("Aucune référence : rien à comparer");
  if (scores.palette < thresholds.palette) findings.push(`Palette éloignée des références (${pct(scores.palette)} < seuil ${pct(thresholds.palette)})`);
  if (scores.light < thresholds.light) findings.push(`Lumière éloignée des références (${pct(scores.light)} < seuil ${pct(thresholds.light)})`);
  if (scores.structure < thresholds.structure) findings.push(`Cadrage / structure éloignés (${pct(scores.structure)} < seuil ${pct(thresholds.structure)})`);
  const worst = perFrame.filter((p) => p.scores.palette < thresholds.palette || p.scores.light < thresholds.light);
  if (worst.length && worst.length < perFrame.length) findings.push(`Dérive sur ${worst.length} image(s) sur ${perFrame.length} (changement en cours de plan)`);
  const st = (s: FrameStats) => ({ luma: round(s.luma), contrast: round(s.contrast), saturation: round(s.saturation), hash: s.hash });
  return {
    format: "drama-coherence/1", method: "hsv-hist-12x3x3 + luma/contraste/saturation + dHash-64", notice: COHERENCE_NOTICE,
    frames: frames.map((f) => ({ tMs: f.tMs, ...st(f.stats) })), references: refs.map((r, index) => ({ index, ...st(r) })),
    scores, perFrame, thresholds, verdict: refs.length && !findings.some((f) => !f.startsWith("Dérive")) ? "ok" : "drift", findings,
  };
}
const pct = (n: number) => `${Math.round(n * 100)} %`;
