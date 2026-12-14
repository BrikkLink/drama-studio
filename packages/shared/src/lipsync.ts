/**
 * Phase 4.8 — synchronisation labiale : phonèmes, visèmes, syllabes, pauses, ouverture de bouche, timeline de dialogue.
 *
 * Tout est CALCULÉ (aucun modèle, aucun réseau) et partagé entre le serveur et l'écran.
 * Honnêteté des données :
 *  - phonèmes : estimation par RÈGLES pour le français (`drama-g2p-fr/1`), pas un aligneur acoustique ;
 *  - durée : « measured » seulement si elle vient d'un vrai fichier audio (lecture technique de l'Asset Vault),
 *    sinon « estimated » (14 caractères / s ÷ rythme) — jamais confondues.
 * Visèmes : les 15 visèmes MPEG-4 utilisés par Meta (sil, PP, FF, TH, DD, kk, CH, SS, nn, RR, aa, E, I, O, U).
 */

export const LIPSYNC_GENERATOR = "drama-g2p-fr/1";
export const VISEMES = ["sil", "PP", "FF", "TH", "DD", "kk", "CH", "SS", "nn", "RR", "aa", "E", "I", "O", "U"] as const;
export type Viseme = (typeof VISEMES)[number];
export const VISEME_LABELS: Record<Viseme, string> = {
  sil: "Repos", PP: "Lèvres fermées (p b m)", FF: "Lèvre sur dents (f v)", TH: "Langue aux dents", DD: "t d", kk: "k g",
  CH: "ch j (lèvres avancées)", SS: "s z", nn: "n l gn", RR: "r", aa: "a ouvert", E: "é è", I: "i", O: "o (arrondi)", U: "ou u (très arrondi)",
};
/** Ouverture de base (0 fermé → 1 grand ouvert) et arrondi des lèvres, avant intensité d'articulation. */
const SHAPE: Record<Viseme, { open: number; round: number }> = {
  sil: { open: 0, round: 0 }, PP: { open: 0, round: 0 }, FF: { open: 0.12, round: 0 }, TH: { open: 0.2, round: 0 },
  DD: { open: 0.3, round: 0 }, kk: { open: 0.35, round: 0 }, CH: { open: 0.3, round: 0.5 }, SS: { open: 0.18, round: 0 },
  nn: { open: 0.25, round: 0 }, RR: { open: 0.35, round: 0.1 }, aa: { open: 1, round: 0 }, E: { open: 0.6, round: 0 },
  I: { open: 0.4, round: 0 }, O: { open: 0.7, round: 0.8 }, U: { open: 0.35, round: 1 },
};
export const VISEME_SHAPES = SHAPE;

/** Tolérance de synchronisation image / son (EBU R37) : son en avance ≤ 40 ms, en retard ≤ 60 ms. */
export const SYNC_TOLERANCE_MS = { audioEarly: 40, audioLate: 60 } as const;
export const SPEECH_CHARS_PER_SECOND_EST = 14;

// ----------------------------------------------------------------- phonèmes (règles, français)

type Ph = { p: string; v: Viseme; vowel: boolean };
const V = (p: string, v: Viseme): Ph => ({ p, v, vowel: true });
const C = (p: string, v: Viseme): Ph => ({ p, v, vowel: false });
const VOWELS = "aeiouyàâäéèêëîïôöùûüœæ";
const isVowelChar = (c: string | undefined) => Boolean(c && VOWELS.includes(c));

/**
 * Graphèmes du français, du plus long au plus court. Règle volontairement simple : elle sert à placer des formes
 * de bouche plausibles, pas à transcrire parfaitement (un aligneur réel remplacera cette estimation).
 */
function g2pWord(word: string): Ph[] {
  const w = word.toLowerCase();
  const out: Ph[] = [];
  let i = 0;
  // Lettres finales muettes les plus courantes.
  let end = w.length;
  while (end > 1 && "stdxzp".includes(w[end - 1]!) && w.length > 2) end--;
  if (end > 2 && w[end - 1] === "e" && !isVowelChar(w[end - 2])) end--;
  const s = w.slice(0, end);
  const at = (k: number) => s[k];
  const nasalEnd = (k: number) => k >= s.length || !isVowelChar(at(k)) && at(k) !== "n" && at(k) !== "m";
  while (i < s.length) {
    const r = s.slice(i);
    const tri = r.slice(0, 3), bi = r.slice(0, 2), c = r[0]!;
    if (tri === "eau") { out.push(V("o", "O")); i += 3; continue; }
    if (tri === "ain" || tri === "ein") { if (nasalEnd(i + 3)) { out.push(V("ɛ̃", "E")); i += 3; continue; } }
    if (tri === "ill" && i > 0) { out.push(C("j", "I")); i += 3; continue; }
    if (bi === "au") { out.push(V("o", "O")); i += 2; continue; }
    if (bi === "ou" || bi === "où") { out.push(V("u", "U")); i += 2; continue; }
    if (bi === "oi") { out.push(C("w", "U"), V("a", "aa")); i += 2; continue; }
    if ((bi === "on" || bi === "om") && nasalEnd(i + 2)) { out.push(V("ɔ̃", "O")); i += 2; continue; }
    if ((bi === "an" || bi === "am" || bi === "en" || bi === "em") && nasalEnd(i + 2)) { out.push(V("ɑ̃", "aa")); i += 2; continue; }
    if ((bi === "in" || bi === "im" || bi === "un" || bi === "um") && nasalEnd(i + 2)) { out.push(V("ɛ̃", "E")); i += 2; continue; }
    if (bi === "ai" || bi === "ei") { out.push(V("ɛ", "E")); i += 2; continue; }
    if (bi === "eu" || bi === "œu") { out.push(V("ø", "O")); i += 2; continue; }
    if (bi === "ch") { out.push(C("ʃ", "CH")); i += 2; continue; }
    if (bi === "gn") { out.push(C("ɲ", "nn")); i += 2; continue; }
    if (bi === "ph") { out.push(C("f", "FF")); i += 2; continue; }
    if (bi === "qu") { out.push(C("k", "kk")); i += 2; continue; }
    if (bi === "gu" && "eiy".includes(r[2] ?? "")) { out.push(C("g", "kk")); i += 2; continue; }
    if (bi === "th") { out.push(C("t", "DD")); i += 2; continue; }
    if ((bi === "er" || bi === "ez") && i + 2 === s.length && s.length > 2) { out.push(V("e", "E")); i += 2; continue; }
    if (bi === "ss") { out.push(C("s", "SS")); i += 2; continue; }
    if (bi === "ll" || bi === "mm" || bi === "nn" || bi === "tt" || bi === "pp" || bi === "rr" || bi === "ff" || bi === "cc") { i += 1; continue; }
    switch (c) {
      case "a": case "à": case "â": out.push(V("a", "aa")); break;
      case "é": out.push(V("e", "E")); break;
      case "è": case "ê": case "ë": out.push(V("ɛ", "E")); break;
      case "e": out.push(V("ə", "E")); break;
      case "i": case "î": case "ï": case "y": out.push(isVowelChar(r[1]) && i > 0 ? C("j", "I") : V("i", "I")); break;
      case "o": case "ô": out.push(V("o", "O")); break;
      case "u": case "û": case "ü": case "ù": out.push(V("y", "U")); break;
      case "œ": out.push(V("œ", "O")); break;
      case "p": case "b": case "m": out.push(C(c, "PP")); break;
      case "f": case "v": out.push(C(c, "FF")); break;
      case "t": case "d": out.push(C(c, "DD")); break;
      case "k": out.push(C("k", "kk")); break;
      case "c": out.push("eiyéèê".includes(r[1] ?? "") ? C("s", "SS") : C("k", "kk")); break;
      case "ç": out.push(C("s", "SS")); break;
      case "g": out.push("eiyéèê".includes(r[1] ?? "") ? C("ʒ", "CH") : C("g", "kk")); break;
      case "j": out.push(C("ʒ", "CH")); break;
      case "s": out.push(isVowelChar(s[i - 1]) && isVowelChar(r[1]) ? C("z", "SS") : C("s", "SS")); break;
      case "z": out.push(C("z", "SS")); break;
      case "x": out.push(C("k", "kk"), C("s", "SS")); break;
      case "n": out.push(C("n", "nn")); break;
      case "l": out.push(C("l", "nn")); break;
      case "r": out.push(C("ʁ", "RR")); break;
      case "w": out.push(C("w", "U")); break;
      case "h": break; // muet
      default: break;
    }
    i += 1;
  }
  return out;
}

/** Fallback pour une langue non prise en charge : une forme par lettre (signalé comme très approximatif). */
function crudeWord(word: string): Ph[] {
  const out: Ph[] = [];
  for (const ch of word.toLowerCase()) {
    if ("aàâ".includes(ch)) out.push(V("a", "aa"));
    else if ("eéèêë".includes(ch)) out.push(V("e", "E"));
    else if ("iîïy".includes(ch)) out.push(V("i", "I"));
    else if ("oô".includes(ch)) out.push(V("o", "O"));
    else if ("uûü".includes(ch)) out.push(V("u", "U"));
    else if ("pbm".includes(ch)) out.push(C(ch, "PP"));
    else if ("fv".includes(ch)) out.push(C(ch, "FF"));
    else if (/[a-z]/.test(ch)) out.push(C(ch, "DD"));
  }
  return out;
}

// ----------------------------------------------------------------- piste labiale

export type DurationSource = "estimated" | "measured";
export interface LipTrackOptions {
  /** Durée parlée cible ; null = estimée depuis le texte et le rythme. */
  speechMs?: number | null;
  /** Source de `speechMs` : « measured » uniquement si elle vient d'un vrai fichier audio. */
  speechSource?: DurationSource;
  rate?: number;
  articulation?: number;
  language?: string | null;
  /** Durée des fondus entre deux formes de bouche (coarticulation). */
  transitionMs?: number;
}
export interface LipPhoneme { p: string; viseme: Viseme; startMs: number; endMs: number; word: number; syllable: number }
export interface LipViseme { viseme: Viseme; startMs: number; endMs: number; open: number; round: number; closed: boolean }
export interface LipSyllable { index: number; word: number; text: string; startMs: number; endMs: number }
export interface LipPause { startMs: number; endMs: number; reason: "punctuation" | "silence" }
export interface MouthKey { tMs: number; open: number; round: number; closed: boolean; viseme: Viseme }
export interface LipTrackData {
  format: "drama-lipsync/1";
  generator: string;
  language: string;
  languageSupported: boolean;
  text: string;
  durationMs: number;
  durationSource: DurationSource;
  rate: number;
  articulation: number;
  transitionMs: number;
  words: Array<{ text: string; startMs: number; endMs: number }>;
  syllables: LipSyllable[];
  phonemes: LipPhoneme[];
  visemes: LipViseme[];
  pauses: LipPause[];
  mouth: MouthKey[];
  warnings: string[];
}

const PAUSE_MS: Record<string, number> = { ",": 180, ";": 260, ":": 260, ".": 350, "!": 300, "?": 300, "…": 500 };

export function estimateSpeechMs(text: string, rate = 1): number {
  return Math.max(800, Math.ceil((text.trim().length / SPEECH_CHARS_PER_SECOND_EST) * 1000 / Math.max(0.5, Math.min(2, rate))));
}

/**
 * Construit la piste labiale d'une réplique : mots → phonèmes (règles) → syllabes → durées réparties sur la durée
 * cible (voyelles plus longues que consonnes, pauses de ponctuation) → visèmes fusionnés → images clés de bouche
 * avec fondus. Déterministe : mêmes entrées, même piste.
 */
export function buildLipTrack(text: string, opts: LipTrackOptions = {}): LipTrackData {
  const rate = clamp(opts.rate ?? 1, 0.5, 2);
  const articulation = clamp(opts.articulation ?? 1, 0.3, 1.5);
  const language = opts.language ?? "fr";
  const fr = language.toLowerCase().startsWith("fr");
  const warnings: string[] = [];
  if (!fr) warnings.push(`Langue « ${language} » non prise en charge par l'estimation : formes de bouche très approximatives`);
  if (/\d/.test(text)) warnings.push("Chiffres non convertis en mots : écris-les en lettres pour une bouche juste");

  // Découpage en mots et pauses de ponctuation.
  type Tok = { kind: "word"; text: string } | { kind: "pause"; ms: number };
  const toks: Tok[] = [];
  const re = /([A-Za-zÀ-ÖØ-öø-ÿœŒæÆ0-9]+(?:['’-][A-Za-zÀ-ÖØ-öø-ÿœŒ]+)*)|([,;:.!?…]+)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    if (m[1]) for (const part of m[1].split(/['’-]/).filter(Boolean)) toks.push({ kind: "word", text: part });
    else if (m[2]) {
      const ms = Math.max(...[...m[2]].map((c) => PAUSE_MS[c] ?? 0)) * (m[2].includes("...") ? 1.4 : 1);
      const last = toks.at(-1);
      if (last?.kind === "pause") last.ms = Math.max(last.ms, ms); else toks.push({ kind: "pause", ms });
    }
  }
  while (toks.at(-1)?.kind === "pause") toks.pop(); // la pause finale appartient à la réplique suivante

  const wordsPh = toks.map((t, k) => (t.kind === "word" ? (fr ? g2pWord(t.text) : crudeWord(t.text)) : []));
  const weightOf = (ph: Ph) => (ph.vowel ? (ph.p.length > 1 ? 1.15 : 1) : 0.55);
  const totalWeight = wordsPh.flat().reduce((a, p) => a + weightOf(p), 0) || 1;
  const pauseTotal = toks.reduce((a, t) => a + (t.kind === "pause" ? t.ms / rate : 0), 0);
  const durationSource: DurationSource = opts.speechMs ? (opts.speechSource ?? "estimated") : "estimated";
  const durationMs = Math.round(opts.speechMs ?? estimateSpeechMs(text, rate));
  let speakMs = durationMs - pauseTotal;
  let pauseScale = 1;
  if (speakMs < durationMs * 0.5) { pauseScale = (durationMs * 0.5) / pauseTotal; speakMs = durationMs * 0.5; warnings.push("Ponctuation très dense : pauses raccourcies pour tenir dans la durée"); }
  const msPerWeight = speakMs / totalWeight;

  const words: LipTrackData["words"] = [];
  const phonemes: LipPhoneme[] = [];
  const syllables: LipSyllable[] = [];
  const pauses: LipPause[] = [];
  let t = 0;
  let wordIndex = 0;
  let sylIndex = 0;
  for (const [k, tok] of toks.entries()) {
    if (tok.kind === "pause") {
      const d = (tok.ms / rate) * pauseScale;
      pauses.push({ startMs: round(t), endMs: round(t + d), reason: "punctuation" });
      t += d;
      continue;
    }
    const phs = wordsPh[k]!;
    const wStart = t;
    // Syllabes : une voyelle = un noyau ; consonnes de tête rattachées à la voyelle suivante, finales à la précédente.
    const sylOf: number[] = [];
    let nuclei = 0;
    for (const p of phs) if (p.vowel) nuclei++;
    let seen = 0;
    for (const p of phs) { sylOf.push(Math.min(seen, Math.max(0, nuclei - 1))); if (p.vowel) seen++; }
    const firstSyl = sylIndex;
    const sylBounds = new Map<number, { s: number; e: number }>();
    for (const [j, p] of phs.entries()) {
      const d = weightOf(p) * msPerWeight;
      const syl = firstSyl + sylOf[j]!;
      phonemes.push({ p: p.p, viseme: p.v, startMs: round(t), endMs: round(t + d), word: wordIndex, syllable: syl });
      const b = sylBounds.get(syl) ?? { s: t, e: t };
      b.e = t + d;
      sylBounds.set(syl, b);
      t += d;
    }
    for (const [syl, b] of sylBounds) {
      syllables.push({ index: syl, word: wordIndex, text: phs.filter((_, j) => firstSyl + sylOf[j]! === syl).map((x) => x.p).join(""), startMs: round(b.s), endMs: round(b.e) });
    }
    sylIndex += Math.max(1, nuclei);
    words.push({ text: tok.text, startMs: round(wStart), endMs: round(t) });
    wordIndex++;
  }

  // Visèmes : consécutifs identiques fusionnés ; pauses = repos (bouche fermée doucement).
  const raw: Array<{ v: Viseme; s: number; e: number }> = [];
  const events = [
    ...phonemes.map((p) => ({ v: p.viseme, s: p.startMs, e: p.endMs })),
    ...pauses.map((p) => ({ v: "sil" as Viseme, s: p.startMs, e: p.endMs })),
  ].sort((a, b) => a.s - b.s);
  for (const ev of events) {
    const last = raw.at(-1);
    if (last && last.v === ev.v && Math.abs(last.e - ev.s) <= 1) last.e = ev.e; else raw.push({ ...ev });
  }
  const amp = Math.min(1, articulation);
  const visemes: LipViseme[] = raw.map((r) => ({
    viseme: r.v, startMs: round(r.s), endMs: round(r.e),
    open: round2(Math.min(1, SHAPE[r.v].open * articulation)), round: round2(SHAPE[r.v].round * amp), closed: r.v === "PP" || r.v === "sil",
  }));

  // Images clés de bouche : fondu d'entrée de `transitionMs` (jamais plus de la moitié du visème).
  const transitionMs = clamp(opts.transitionMs ?? 40, 0, 120);
  const mouth: MouthKey[] = [{ tMs: 0, open: 0, round: 0, closed: true, viseme: "sil" }];
  for (const v of visemes) {
    const k = Math.min(transitionMs, (v.endMs - v.startMs) / 2);
    mouth.push({ tMs: round(v.startMs + k), open: v.open, round: v.round, closed: v.closed, viseme: v.viseme });
  }
  mouth.push({ tMs: durationMs, open: 0, round: 0, closed: true, viseme: "sil" });
  if (phonemes.length === 0) warnings.push("Aucun son articulé reconnu : bouche au repos");

  return {
    format: "drama-lipsync/1", generator: LIPSYNC_GENERATOR, language, languageSupported: fr, text, durationMs, durationSource,
    rate, articulation, transitionMs, words, syllables, phonemes, visemes, pauses, mouth, warnings,
  };
}

/** Ouverture de bouche interpolée à l'instant t (ms, relatif à la réplique). */
export function mouthAt(track: Pick<LipTrackData, "mouth">, tMs: number): { open: number; round: number; viseme: Viseme } {
  const k = track.mouth;
  if (!k.length) return { open: 0, round: 0, viseme: "sil" };
  if (tMs <= k[0]!.tMs) return { open: k[0]!.open, round: k[0]!.round, viseme: k[0]!.viseme };
  for (let i = 1; i < k.length; i++) {
    const a = k[i - 1]!, b = k[i]!;
    if (tMs <= b.tMs) {
      const f = b.tMs === a.tMs ? 1 : (tMs - a.tMs) / (b.tMs - a.tMs);
      return { open: a.open + (b.open - a.open) * f, round: a.round + (b.round - a.round) * f, viseme: f < 0.5 ? a.viseme : b.viseme };
    }
  }
  const last = k.at(-1)!;
  return { open: last.open, round: last.round, viseme: last.viseme };
}

/** Décalage son / image dans la tolérance EBU R37 ? (positif = son EN AVANCE sur l'image). */
export function syncOffsetStatus(offsetMs: number): "ok" | "audio_early" | "audio_late" {
  if (offsetMs > SYNC_TOLERANCE_MS.audioEarly) return "audio_early";
  if (offsetMs < -SYNC_TOLERANCE_MS.audioLate) return "audio_late";
  return "ok";
}

const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));
const round = (v: number) => Math.round(v);
const round2 = (v: number) => Math.round(v * 100) / 100;
