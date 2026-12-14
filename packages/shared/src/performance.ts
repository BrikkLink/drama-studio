/**
 * Phase 4.8 — performance de personnage : visage, corps, interprétation, calculés depuis la mise en scène (4.7),
 * les pistes labiales et les directions de jeu. Partagé serveur / écran, déterministe.
 *
 * Chaque élément dit d'où il vient (temps de jeu, réplique, piste labiale, direction, automatique) et sa NATURE :
 *  - « parametric » : valeurs chiffrées (ouverture de bouche, clignements, horaires) qu'un moteur PEUT recevoir ;
 *  - « artistic »   : instruction de jeu en clair, qui ne devient jamais un paramètre inventé.
 * Ce qu'un moteur sait réellement exploiter est décidé par SA déclaration (packages/providers/src/lipsync.ts).
 */
import { z } from "zod";
import { mouthAt, syncOffsetStatus, type LipTrackData, type Viseme } from "./lipsync.js";
import { SCREEN_POSITION_LABELS, type ShotInfo, type ScreenPosition, type ShotSize } from "./staging.js";

export const PERFORMANCE_CHANNELS = {
  face: ["mouth", "brows", "eyes", "blink", "gaze", "expression", "micro_expression"],
  body: ["gesture", "head", "posture", "orientation", "movement"],
  interpretation: ["intention", "emotion", "intensity", "rhythm", "pause", "reaction"],
} as const;
export type PerformanceChannel = (typeof PERFORMANCE_CHANNELS)[keyof typeof PERFORMANCE_CHANNELS][number];
export const CHANNEL_LABELS: Record<PerformanceChannel, string> = {
  mouth: "Bouche", brows: "Sourcils", eyes: "Yeux", blink: "Clignements", gaze: "Regard", expression: "Expression", micro_expression: "Micro-expression",
  gesture: "Geste", head: "Tête", posture: "Posture", orientation: "Orientation", movement: "Déplacement",
  intention: "Intention", emotion: "Émotion", intensity: "Intensité", rhythm: "Rythme", pause: "Pause", reaction: "Réaction",
};

// ----------------------------------------------------------------- directions de jeu (saisies par l'utilisateur)

export const GAZE_DEFAULTS = ["speaker", "camera", "down", "away"] as const;
export const GAZE_DEFAULT_LABELS: Record<(typeof GAZE_DEFAULTS)[number], string> = {
  speaker: "Vers celui qui parle", camera: "Vers la caméra", down: "Vers le bas", away: "Ailleurs, perdu",
};
const characterDirectionSchema = z.object({
  posture: z.string().trim().max(200).nullable().optional(),
  headStyle: z.string().trim().max(200).nullable().optional(),
  gazeDefault: z.enum(GAZE_DEFAULTS).optional(),
  /** Clignements par minute (0 = aucun ; défaut 15, choix artistique et non mesure). */
  blinkPerMin: z.number().int().min(0).max(40).optional(),
  microExpressions: z.array(z.object({ atMs: z.number().int().min(0).max(120000), durationMs: z.number().int().min(80).max(3000), label: z.string().trim().min(1).max(80) })).max(20).optional(),
}).strict();
export const performanceDirectionsSchema = z.object({
  characters: z.record(z.string().uuid(), characterDirectionSchema).refine((o) => Object.keys(o).length <= 20, "20 personnages maximum").default({}),
  notes: z.string().trim().max(1000).nullable().optional(),
}).strict();
export type PerformanceDirections = z.infer<typeof performanceDirectionsSchema>;
export const performanceCreateSchema = z.object({ directions: performanceDirectionsSchema.default({ characters: {} }), note: z.string().trim().max(500).nullable().optional() });
export const performanceUpdateSchema = z.object({ directions: performanceDirectionsSchema });

// ----------------------------------------------------------------- types

export type ItemSource = "beat" | "line" | "lip_track" | "direction" | "automatic";
export interface PerformanceItem {
  channel: PerformanceChannel; startMs: number; endMs: number; label: string; nature: "parametric" | "artistic"; source: ItemSource;
  value?: number; target?: string | null; beatId?: string;
}
export interface DialogueIssue { level: "error" | "warning" | "info"; code: string; message: string; beatId?: string; characterId?: string }
export interface LineTiming {
  beatId: string; characterId: string; name: string; startMs: number; speechStartMs: number; speechMs: number; endMs: number;
  speechSource: "estimated" | "measured"; offsetMs: number; offsetStatus: ReturnType<typeof syncOffsetStatus>;
  lipSync: "on_screen" | "off_screen" | "voice_over"; visible: boolean; mouthDriven: boolean;
  interruptedBy: string | null; interrupts: string | null; overflowMs: number; continuesFromBeatId: string | null;
  track: { id: string; status: "draft" | "validated" | "rejected"; stale: boolean } | null; voiceVersionId: string | null;
}
export interface CharacterPerformance {
  characterId: string; name: string; position: ScreenPosition; visible: boolean;
  items: PerformanceItem[];
  /** Images clés de bouche dans le temps DU PLAN (décalage son/image appliqué). */
  mouth: Array<{ tMs: number; open: number; round: number; viseme: Viseme }>;
  speaking: Array<{ startMs: number; endMs: number; beatId: string }>;
  listening: Array<{ startMs: number; endMs: number; speakerId: string }>;
}
export interface PerformanceData {
  format: "drama-performance/1"; shotId: string; shotRevision: number; shotMs: number; timelineMs: number;
  dialogue: LineTiming[]; characters: CharacterPerformance[]; issues: DialogueIssue[];
  directions: PerformanceDirections; trackIds: string[];
}
/** Données approuvées des personnages, pour les contrôles de cohérence (§5). */
export interface CharacterMeta {
  characterId: string; identityValidated: boolean; neverChange: string[];
  expressions: Array<{ id: string; name: string; validatedReference: boolean }>;
}
export interface PerformanceContext {
  shot: ShotInfo;
  /** Piste labiale retenue pour chaque réplique (la plus récente non rejetée), avec son empreinte d'entrée. */
  tracks: Map<string, { id: string; status: "draft" | "validated" | "rejected"; stale: boolean; data: LipTrackData }>;
  characters: CharacterMeta[];
  directions: PerformanceDirections;
  styleFamily: string | null;
}

// ----------------------------------------------------------------- calcul

const CLOSE: ShotSize[] = ["close", "extreme_close"];
const FAR: ShotSize[] = ["extreme_wide", "wide"];
const SIDE: Record<ScreenPosition, number> = { left: -2, center_left: -1, center: 0, center_right: 1, right: 2, background: 0, off_screen: 0 };
const hash = (s: string) => { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return (h >>> 0) / 4294967295; };

export function buildPerformance(ctx: PerformanceContext): PerformanceData {
  const { shot, tracks, directions } = ctx;
  const issues: DialogueIssue[] = [];
  const nameOf = (id: string | null) => shot.characters.find((c) => c.characterId === id)?.name ?? "?";
  const posOf = (id: string | null) => shot.characters.find((c) => c.characterId === id)?.screenPosition ?? "off_screen";

  // ---- 1. Dialogue : horaires réels de chaque réplique dans le plan
  const lines = shot.beats.filter((b) => b.kind === "line" && b.line && b.characterId);
  const dialogue: LineTiming[] = lines.map((b) => {
    const l = b.line!;
    const t = tracks.get(b.id);
    const speechMs = l.measuredDurationMs ?? t?.data.durationMs ?? b.plannedMs - l.pauseBeforeMs - l.pauseAfterMs;
    const visible = posOf(b.characterId) !== "off_screen";
    const speechStartMs = b.startMs + l.pauseBeforeMs;
    const endMs = speechStartMs + speechMs;
    return {
      beatId: b.id, characterId: b.characterId!, name: nameOf(b.characterId), startMs: b.startMs, speechStartMs, speechMs, endMs,
      speechSource: l.measuredDurationMs ? "measured" : "estimated", offsetMs: l.syncOffsetMs, offsetStatus: syncOffsetStatus(l.syncOffsetMs),
      lipSync: l.lipSync, visible, mouthDriven: l.lipSync === "on_screen" && visible,
      interruptedBy: null, interrupts: null, overflowMs: Math.max(0, endMs - shot.durationMs), continuesFromBeatId: l.continuesFromBeatId,
      track: t ? { id: t.id, status: t.status, stale: t.stale } : null, voiceVersionId: l.voiceVersionId,
    };
  });
  // Interruptions / chevauchements : deux personnages parlent en même temps ; celui qui commence PLUS TARD coupe
  // la parole à l'autre (quel que soit l'ordre d'écriture des temps de jeu).
  const byStart = [...dialogue].sort((a, b) => a.speechStartMs - b.speechStartMs || dialogue.indexOf(a) - dialogue.indexOf(b));
  for (let i = 1; i < byStart.length; i++) {
    const cur = byStart[i]!;
    for (let j = i - 1; j >= 0; j--) {
      const prev = byStart[j]!;
      if (prev.characterId !== cur.characterId && cur.speechStartMs < prev.endMs && !prev.interruptedBy) {
        prev.interruptedBy = cur.beatId; cur.interrupts = prev.beatId;
        issues.push({ level: "info", code: "interruption", beatId: cur.beatId, characterId: cur.characterId, message: `${cur.name} coupe la parole à ${prev.name} à ${s(cur.speechStartMs)}` });
        break;
      }
    }
  }
  for (const d of dialogue) {
    const audioMs = shot.beats.find((b) => b.id === d.beatId)?.line?.measuredDurationMs;
    if (d.lipSync === "on_screen" && !d.visible) issues.push({ level: "error", code: "speaker_not_visible", beatId: d.beatId, characterId: d.characterId, message: `${d.name} est hors champ mais sa réplique demande des lèvres synchronisées : passe-la en « hors champ » ou rends-le visible` });
    if (d.lipSync === "off_screen") issues.push({ level: "info", code: "off_screen_voice", beatId: d.beatId, characterId: d.characterId, message: `Voix hors champ de ${d.name} : aucune animation de bouche` });
    if (d.lipSync === "voice_over") issues.push({ level: "info", code: "voice_over", beatId: d.beatId, characterId: d.characterId, message: `Voix off de ${d.name} : aucune animation de bouche` });
    if (audioMs && audioMs > shot.durationMs) issues.push({ level: "error", code: "audio_longer_than_shot", beatId: d.beatId, characterId: d.characterId, message: `L'audio de ${d.name} (${s(audioMs)}) est plus long que le plan (${s(shot.durationMs)})` });
    else if (d.overflowMs > 0) issues.push({ level: "warning", code: "line_overflows_shot", beatId: d.beatId, characterId: d.characterId, message: `La réplique de ${d.name} dépasse la fin du plan de ${s(d.overflowMs)} : allonge le plan ou continue la réplique dans le plan suivant` });
    if (d.offsetStatus !== "ok") issues.push({ level: "warning", code: `sync_${d.offsetStatus}`, beatId: d.beatId, characterId: d.characterId, message: `Décalage son / image de ${d.name} hors tolérance (${d.offsetMs} ms ; son en avance ≤ 40 ms, en retard ≤ 60 ms)` });
    if (d.speechSource === "estimated" && d.mouthDriven) issues.push({ level: "info", code: "duration_estimated", beatId: d.beatId, characterId: d.characterId, message: `Durée de la réplique de ${d.name} ESTIMÉE (aucun audio mesuré)` });
    if (d.mouthDriven && !d.track) issues.push({ level: "warning", code: "track_missing", beatId: d.beatId, characterId: d.characterId, message: `Réplique de ${d.name} sans piste labiale calculée` });
    if (d.track?.stale) issues.push({ level: "warning", code: "track_stale", beatId: d.beatId, characterId: d.characterId, message: `Piste labiale de ${d.name} obsolète (réplique, rythme ou audio modifiés depuis)` });
  }

  // ---- 2. Performance par personnage
  const characters: CharacterPerformance[] = shot.characters.map((c) => {
    const dir = directions.characters[c.characterId] ?? {};
    const visible = c.screenPosition !== "off_screen";
    const items: PerformanceItem[] = [];
    const speaking = dialogue.filter((d) => d.characterId === c.characterId).map((d) => ({ startMs: d.speechStartMs, endMs: d.endMs, beatId: d.beatId }));
    const listening = dialogue.filter((d) => d.characterId !== c.characterId).map((d) => ({ startMs: d.speechStartMs, endMs: d.endMs, speakerId: d.characterId }));
    const end = Math.max(shot.durationMs, shot.timelineMs);

    // Bouche : seulement pour une réplique à l'image d'un personnage visible, depuis sa piste labiale.
    const mouth: CharacterPerformance["mouth"] = [];
    for (const d of dialogue.filter((x) => x.characterId === c.characterId && x.mouthDriven)) {
      const t = tracks.get(d.beatId);
      if (!t) continue;
      const shift = d.speechStartMs - d.offsetMs; // son en avance (offset > 0) → la bouche doit partir plus tôt
      for (const k of t.data.mouth) mouth.push({ tMs: Math.round(k.tMs + shift), open: k.open, round: k.round, viseme: k.viseme });
      items.push({ channel: "mouth", startMs: d.speechStartMs, endMs: d.endMs, label: `Articulation (${t.data.visemes.length} visèmes)`, nature: "parametric", source: "lip_track", beatId: d.beatId, value: t.data.articulation });
    }

    // Regard : temps de jeu « regard », sinon vers celui qui parle (écoute), sinon direction par défaut.
    const looks = shot.beats.filter((b) => b.kind === "look" && b.characterId === c.characterId);
    for (const b of looks) items.push({ channel: "gaze", startMs: b.startMs, endMs: b.startMs + b.plannedMs, label: `Regarde ${b.targetCharacterId ? nameOf(b.targetCharacterId) : b.description ?? "ailleurs"}`, nature: "artistic", source: "beat", target: b.targetCharacterId, beatId: b.id });
    const gazeDefault = dir.gazeDefault ?? "speaker";
    if (gazeDefault === "speaker") {
      for (const l of listening) {
        if (looks.some((b) => b.startMs < l.endMs && b.startMs + b.plannedMs > l.startMs)) continue;
        items.push({ channel: "gaze", startMs: l.startMs, endMs: l.endMs, label: `Écoute ${nameOf(l.speakerId)} (le regarde)`, nature: "artistic", source: "automatic", target: l.speakerId });
      }
    } else items.push({ channel: "gaze", startMs: 0, endMs: end, label: `Regard par défaut : ${GAZE_DEFAULT_LABELS[gazeDefault]}`, nature: "artistic", source: "direction" });

    // Clignements : horaires déterministes (rythme choisi, défaut 15/min = choix artistique), jamais pendant un « p b m ».
    const perMin = dir.blinkPerMin ?? 15;
    if (visible && perMin > 0) {
      const step = 60000 / perMin;
      for (let k = 0, t = step * (0.3 + 0.4 * hash(`${c.characterId}:0`)); t < end - 150; k++, t += step * (0.7 + 0.6 * hash(`${c.characterId}:${k + 1}`))) {
        items.push({ channel: "blink", startMs: Math.round(t), endMs: Math.round(t + 150), label: "Clignement", nature: "parametric", source: "automatic", value: 150 });
      }
    }

    // Expressions, sourcils, gestes, tête, déplacements, réactions : depuis les temps de jeu (instructions artistiques).
    for (const b of shot.beats.filter((x) => x.characterId === c.characterId)) {
      const range = { startMs: b.startMs, endMs: b.startMs + b.plannedMs, beatId: b.id };
      const target = b.targetCharacterId ? ` vers ${nameOf(b.targetCharacterId)}` : "";
      if (b.kind === "expression" || (b.expressionName && b.kind !== "line")) {
        items.push({ ...range, channel: "expression", label: b.expressionName ?? b.description ?? "Expression", nature: "artistic", source: "beat", ...(b.intensity ? { value: b.intensity } : {}) });
        items.push({ ...range, channel: "brows", label: `Sourcils selon « ${b.expressionName ?? b.description ?? "expression"} »`, nature: "artistic", source: "beat" });
      }
      if (b.kind === "gesture") items.push({ ...range, channel: "gesture", label: `${b.description ?? "Geste"}${target}`, nature: "artistic", source: "beat" });
      if (b.kind === "movement") items.push({ ...range, channel: "movement", label: b.description ?? "Déplacement", nature: "artistic", source: "beat" });
      if (b.kind === "look" && b.targetCharacterId) {
        const d = SIDE[posOf(b.targetCharacterId)] - SIDE[c.screenPosition];
        items.push({ ...range, channel: "head", label: `Tourne la tête ${d > 0 ? "vers la droite" : d < 0 ? "vers la gauche" : "face"} (${nameOf(b.targetCharacterId)})`, nature: "artistic", source: "beat", target: b.targetCharacterId });
      }
      if (b.kind === "reaction") items.push({ ...range, channel: "reaction", label: `${b.description ?? "Réagit"}${target}`, nature: "artistic", source: "beat", target: b.targetCharacterId, ...(b.intensity ? { value: b.intensity } : {}) });
      if (b.bodyRegion === "eyes" && b.kind !== "look") items.push({ ...range, channel: "eyes", label: b.description ?? "Jeu des yeux", nature: "artistic", source: "beat" });
      if (b.intention) items.push({ ...range, channel: "intention", label: b.intention, nature: "artistic", source: "beat" });
      if (b.intensity && b.kind !== "reaction") items.push({ ...range, channel: "intensity", label: `${b.intensity}/5`, nature: "parametric", source: "beat", value: b.intensity });
      if (b.kind === "line" && b.line) {
        const l = b.line;
        const dl = dialogue.find((x) => x.beatId === b.id)!;
        if (l.emotion) items.push({ ...range, channel: "emotion", label: l.emotion, nature: "artistic", source: "line" });
        if (l.rate !== 1) items.push({ ...range, channel: "rhythm", label: `Rythme ×${l.rate}`, nature: "parametric", source: "line", value: l.rate });
        if (l.pauseBeforeMs) items.push({ channel: "pause", startMs: b.startMs, endMs: dl.speechStartMs, label: `Silence avant (${s(l.pauseBeforeMs)})`, nature: "parametric", source: "line", value: l.pauseBeforeMs, beatId: b.id });
        if (l.pauseAfterMs) items.push({ channel: "pause", startMs: dl.endMs, endMs: dl.endMs + l.pauseAfterMs, label: `Silence après (${s(l.pauseAfterMs)})`, nature: "parametric", source: "line", value: l.pauseAfterMs, beatId: b.id });
      }
    }
    // Orientation : vers le partenaire principal (position à l'image).
    const partner = shot.characters.find((o) => o.characterId !== c.characterId && o.screenPosition !== "off_screen");
    if (visible && partner) {
      const d = SIDE[partner.screenPosition] - SIDE[c.screenPosition];
      items.push({ channel: "orientation", startMs: 0, endMs: end, label: `Tourné ${d > 0 ? "vers la droite" : d < 0 ? "vers la gauche" : "face caméra"} (${partner.name}, ${SCREEN_POSITION_LABELS[partner.screenPosition].toLowerCase()})`, nature: "artistic", source: "automatic", target: partner.characterId });
    }
    if (dir.posture) items.push({ channel: "posture", startMs: 0, endMs: end, label: dir.posture, nature: "artistic", source: "direction" });
    if (dir.headStyle) items.push({ channel: "head", startMs: 0, endMs: end, label: dir.headStyle, nature: "artistic", source: "direction" });
    for (const m of dir.microExpressions ?? []) items.push({ channel: "micro_expression", startMs: m.atMs, endMs: m.atMs + m.durationMs, label: m.label, nature: "artistic", source: "direction" });

    items.sort((a, b) => a.startMs - b.startMs || a.channel.localeCompare(b.channel));
    mouth.sort((a, b) => a.tMs - b.tMs);
    return { characterId: c.characterId, name: c.name, position: c.screenPosition, visible, items, mouth, speaking, listening };
  });

  // ---- 3. Cohérence avec les données approuvées (§5) : avertissements, jamais de modification
  for (const c of characters) {
    const meta = ctx.characters.find((m) => m.characterId === c.characterId);
    if (!c.visible || !meta) continue;
    if (!meta.identityValidated) issues.push({ level: "warning", code: "identity_not_locked", characterId: c.characterId, message: `${c.name} : aucune référence d'identité validée — l'animation risque de dériver du personnage` });
    for (const it of c.items.filter((x) => x.channel === "expression" && x.beatId)) {
      const b = shot.beats.find((x) => x.id === it.beatId);
      const e = meta.expressions.find((x) => x.id === b?.expressionId);
      if (e && !e.validatedReference) issues.push({ level: "warning", code: "expression_unreferenced", characterId: c.characterId, beatId: it.beatId, message: `${c.name} : l'expression « ${e.name} » n'a pas d'image de référence validée (risque d'incohérence)` });
      if ((it.value ?? 0) >= 4 && CLOSE.includes(shot.shotSize)) issues.push({ level: "warning", code: "deformation_risk", characterId: c.characterId, beatId: it.beatId, message: `${c.name} : expression très intense en gros plan — risque de déformation du visage${meta.neverChange.length ? ` (à ne jamais changer : ${meta.neverChange.join(", ")})` : ""}` });
    }
    if (c.mouth.length && FAR.includes(shot.shotSize)) issues.push({ level: "info", code: "mouth_too_small", characterId: c.characterId, message: `${c.name} : plan large, la bouche sera à peine visible (lip sync peu utile)` });
    if (c.mouth.length && shot.shotSize === "over_shoulder") issues.push({ level: "info", code: "profile_risk", characterId: c.characterId, message: `${c.name} : plan par-dessus l'épaule, visage possiblement de profil — certains moteurs de lip sync le gèrent mal` });
    const strong = shot.beats.filter((b) => b.characterId === c.characterId && b.kind === "line" && (b.line?.articulation ?? 1) > 1.2);
    if (strong.length && ctx.styleFamily && ["realistic"].includes(ctx.styleFamily)) issues.push({ level: "info", code: "articulation_vs_style", characterId: c.characterId, message: `${c.name} : articulation exagérée dans une série réaliste` });
  }
  for (const b of shot.beats.filter((x) => x.kind === "reaction" && x.characterId)) {
    issues.push({ level: "info", code: "silent_reaction", beatId: b.id, characterId: b.characterId!, message: `${nameOf(b.characterId)} réagit sans parler (${b.description ?? "réaction"})` });
  }

  return {
    format: "drama-performance/1", shotId: shot.id, shotRevision: shot.revision, shotMs: shot.durationMs, timelineMs: shot.timelineMs,
    dialogue, characters, issues, directions, trackIds: [...tracks.values()].map((t) => t.id).sort(),
  };
}

/** État du personnage à l'instant t (aperçu schématique — ce n'est PAS une animation). */
export function performanceAt(c: CharacterPerformance, tMs: number) {
  const active = (ch: PerformanceChannel) => c.items.filter((i) => i.channel === ch && i.startMs <= tMs && tMs < i.endMs);
  const speaking = c.speaking.some((x) => x.startMs <= tMs && tMs < x.endMs);
  const m = c.mouth.length ? mouthAt({ mouth: c.mouth.map((k) => ({ ...k, closed: k.open === 0 })) }, tMs) : { open: 0, round: 0, viseme: "sil" as Viseme };
  return {
    speaking, mouth: m, blink: active("blink").length > 0,
    gaze: active("gaze").at(-1)?.label ?? null, expression: active("expression").at(-1)?.label ?? null,
    gesture: active("gesture").at(-1)?.label ?? null, head: active("head").at(-1)?.label ?? null,
    micro: active("micro_expression").at(-1)?.label ?? null, reaction: active("reaction").at(-1)?.label ?? null,
  };
}

const s = (ms: number) => `${(ms / 1000).toFixed(ms % 100 ? 2 : 1).replace(".", ",")} s`;
