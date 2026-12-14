/**
 * Phase 4.9 — moteur média : FFmpeg / ffprobe en opérations FERMÉES.
 *
 *  - Aucun shell : `spawn` avec une liste d'arguments construite ici, jamais un texte venu du navigateur.
 *  - Les graphes de filtres ne contiennent que des nombres validés et des noms de fichiers créés par le serveur
 *    (les sous-titres sont écrits dans un fichier, jamais insérés dans la commande).
 *  - Processus isolé : environnement réduit, dossier de travail dédié, limite de mémoire et de temps CPU (prlimit),
 *    délai maximal puis arrêt forcé, taille de sortie plafonnée (-fs), jamais d'écrasement (-n).
 *  - Les fichiers sources sont lus, jamais écrits.
 */
import { spawn } from "node:child_process";
import { access, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { COHERENCE_SIZE, outputSize, toSrt, type MediaInfo, type MediaOp, type OutputFormat } from "@drama/shared";

export interface ProcessLimits { timeoutMs: number; maxMemoryMb: number; threads: number; maxOutputBytes: number }
export interface ProcessResult { code: number | null; stdout: string; stderrTail: string; killed: boolean; spawnError: string | null }

const ENV = { PATH: "/usr/local/bin:/usr/bin:/bin", LANG: "C.UTF-8", HOME: "/nonexistent", FONTCONFIG_PATH: "/etc/fonts" };
let prlimitAvailable: boolean | null = null;
async function hasPrlimit() {
  if (prlimitAvailable === null) prlimitAvailable = await access("/usr/bin/prlimit").then(() => true, () => false);
  return prlimitAvailable;
}

/** Statistiques (preuve dans les tests que tout passe par ici, et qu'aucun shell n'est utilisé). */
export const mediaStats = { runs: 0, lastArgs: [] as string[], lastCommand: "", history: [] as Array<{ cmd: string; args: string[] }> };

export async function runProcess(cmd: "ffmpeg" | "ffprobe", args: string[], o: { cwd: string; limits: ProcessLimits; captureStdout?: number }): Promise<ProcessResult> {
  const limited = await hasPrlimit();
  const real = limited
    ? ["prlimit", [`--as=${o.limits.maxMemoryMb * 1024 * 1024}`, `--cpu=${Math.ceil(o.limits.timeoutMs / 1000) * Math.max(1, o.limits.threads)}`, "--", cmd, ...args]] as const
    : [cmd, args] as const;
  mediaStats.runs++; mediaStats.lastArgs = args; mediaStats.lastCommand = cmd;
  mediaStats.history.push({ cmd, args: [...args] }); if (mediaStats.history.length > 50) mediaStats.history.shift();
  return new Promise((resolve) => {
    const child = spawn(real[0], [...real[1]], { shell: false, cwd: o.cwd, env: ENV, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = ""; let err = ""; let killed = false;
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (d: string) => { if (stdout.length < (o.captureStdout ?? 64 * 1024)) stdout += d; });
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (d: string) => { err = (err + d).slice(-8000); });
    const timer = setTimeout(() => { killed = true; child.kill("SIGKILL"); }, o.limits.timeoutMs);
    child.once("error", (e) => { clearTimeout(timer); resolve({ code: null, stdout, stderrTail: "", killed, spawnError: (e as NodeJS.ErrnoException).code ?? "spawn_failed" }); });
    child.once("close", (code) => { clearTimeout(timer); resolve({ code, stdout, stderrTail: err, killed, spawnError: null }); });
  });
}

// ---------------------------------------------------------------- mesures

interface RawStream { codec_type?: string; codec_name?: string; width?: number; height?: number; r_frame_rate?: string; avg_frame_rate?: string; pix_fmt?: string; start_time?: string; duration?: string; sample_rate?: string; channels?: number }
const toMs = (s?: string) => (s === undefined || s === "N/A" || !Number.isFinite(Number(s)) ? null : Math.round(Number(s) * 1000));
const fps = (r?: string) => { if (!r) return null; const [a, b] = r.split("/").map(Number); return a && b ? Math.round((a / b) * 100) / 100 : null; };

export function parseProbe(json: string): MediaInfo {
  const d = JSON.parse(json) as { streams?: RawStream[]; format?: { format_name?: string; duration?: string; size?: string; bit_rate?: string } };
  const v = d.streams?.find((s) => s.codec_type === "video" && s.codec_name !== "mjpeg" && s.codec_name !== "png");
  const a = d.streams?.find((s) => s.codec_type === "audio");
  const fmt = d.format?.format_name ?? "unknown";
  // ffprobe ne distingue pas MP4 et MOV (« mov,mp4,m4a,… ») : même famille de conteneur.
  const container = fmt.includes("mp4") ? "mp4" : fmt.split(",")[0]!;
  return {
    container, durationMs: toMs(d.format?.duration), sizeBytes: d.format?.size ? Number(d.format.size) : null, bitRate: d.format?.bit_rate ? Number(d.format.bit_rate) : null,
    video: v ? { codec: v.codec_name ?? "?", width: v.width ?? 0, height: v.height ?? 0, fps: fps(v.avg_frame_rate) ?? fps(v.r_frame_rate), pixFmt: v.pix_fmt ?? null, startMs: toMs(v.start_time) ?? 0, durationMs: toMs(v.duration) } : null,
    audio: a ? { codec: a.codec_name ?? "?", sampleRate: a.sample_rate ? Number(a.sample_rate) : null, channels: a.channels ?? null, startMs: toMs(a.start_time) ?? 0, durationMs: toMs(a.duration) } : null,
  };
}

export class MediaFailure extends Error {
  constructor(public code: "ffmpeg_missing" | "timeout" | "media_failed" | "unreadable_input" | "output_too_large" | "invalid_request", message: string, public retryable = false) { super(message); }
}

export async function probe(file: string, cwd: string, limits: ProcessLimits): Promise<MediaInfo> {
  const r = await runProcess("ffprobe", ["-v", "error", "-print_format", "json", "-show_format", "-show_streams", "--", file], { cwd, limits, captureStdout: 1024 * 1024 });
  if (r.spawnError) throw new MediaFailure("ffmpeg_missing", "ffprobe est introuvable sur ce serveur", false);
  if (r.killed) throw new MediaFailure("timeout", "Lecture technique trop longue", true);
  if (r.code !== 0) throw new MediaFailure("unreadable_input", "Fichier illisible par ffprobe");
  return parseProbe(r.stdout);
}

/** Décodage COMPLET du fichier (détecte la corruption) ; renvoie le nombre de lignes d'erreur. */
export async function decodeErrors(file: string, cwd: string, limits: ProcessLimits): Promise<number> {
  const r = await runProcess("ffmpeg", ["-nostdin", "-v", "error", "-threads", String(limits.threads), "-i", file, "-f", "null", "-"], { cwd, limits });
  if (r.spawnError) throw new MediaFailure("ffmpeg_missing", "FFmpeg est introuvable sur ce serveur", false);
  if (r.killed) throw new MediaFailure("timeout", "Décodage trop long", true);
  const lines = r.stderrTail.split("\n").filter((l) => l.trim()).length;
  return r.code !== 0 ? Math.max(1, lines) : lines;
}

// ---------------------------------------------------------------- construction des commandes

export interface ResolvedInput { path: string; info: MediaInfo }
export interface BuiltCommand { args: string[]; output: string; kind: "video" | "audio"; files: Array<{ name: string; content: string }>; warnings: string[]; expectedDurationMs: number }

const sec = (msv: number) => (msv / 1000).toFixed(3);
const num = (n: number) => { if (!Number.isFinite(n)) throw new MediaFailure("invalid_request", "Valeur numérique invalide"); return String(Math.round(n * 1000) / 1000); };
const videoCodec = (codec: OutputFormat["codec"]) => (codec === "h265"
  ? ["-c:v", "libx265", "-preset", "fast", "-crf", "24", "-tag:v", "hvc1", "-x265-params", "log-level=error"]
  : ["-c:v", "libx264", "-preset", "veryfast", "-crf", "20", "-profile:v", "high"]);
const AUDIO_OUT = ["-c:a", "aac", "-b:a", "192k", "-ar", "48000", "-ac", "2"];
const AFMT = "aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo";

function normalizeVideo(label: string, f: OutputFormat, trim?: { s: number; e: number }) {
  const { width: W, height: H } = outputSize(f.aspect, f.resolution);
  return `${trim ? `trim=start=${sec(trim.s)}:end=${sec(trim.e)},setpts=PTS-STARTPTS,` : ""}scale=${W}:${H}:force_original_aspect_ratio=decrease,pad=${W}:${H}:(ow-iw)/2:(oh-ih)/2:color=black,setsar=1,fps=${f.fps},format=yuv420p${label}`;
}

/**
 * Traduit une opération validée en arguments FFmpeg. `inputs` suit l'ordre des références de l'opération.
 * Le fichier de sortie est un nom créé par le serveur dans le dossier de travail.
 */
export function buildCommand(spec: Exclude<MediaOp, { op: "check" | "analyze" }>, inputs: ResolvedInput[], outBase: string, limits: ProcessLimits): BuiltCommand {
  const common = ["-nostdin", "-hide_banner", "-v", "error", "-n"];
  const tail = (out: string) => ["-threads", String(limits.threads), "-fs", String(limits.maxOutputBytes), "-map_metadata", "-1", out];
  const warnings: string[] = [];
  switch (spec.op) {
    case "trim": {
      const src = inputs[0]!;
      const total = src.info.durationMs ?? 0;
      if (spec.startMs >= total) throw new MediaFailure("invalid_request", "Le début de la découpe est après la fin du fichier");
      const end = Math.min(spec.endMs, total);
      if (end < spec.endMs) warnings.push(`Fin ramenée à la durée du fichier (${total} ms)`);
      if (src.info.video) {
        const out = `${outBase}.mp4`;
        return { output: out, kind: "video", files: [], warnings, expectedDurationMs: end - spec.startMs, args: [...common, "-i", src.path, "-ss", sec(spec.startMs), "-to", sec(end),
          "-map", "0:v:0", ...(src.info.audio ? ["-map", "0:a:0", ...AUDIO_OUT] : []), ...videoCodec("h264"), "-pix_fmt", "yuv420p", "-movflags", "+faststart", ...tail(out)] };
      }
      const out = `${outBase}.wav`;
      return { output: out, kind: "audio", files: [], warnings, expectedDurationMs: end - spec.startMs, args: [...common, "-i", src.path, "-ss", sec(spec.startMs), "-to", sec(end), "-map", "0:a:0", "-c:a", "pcm_s16le", "-ar", "48000", ...tail(out)] };
    }
    case "mix_lines": {
      const [video, ...audios] = inputs as [ResolvedInput, ...ResolvedInput[]];
      if (!video.info.video) throw new MediaFailure("invalid_request", "La source n'a pas d'image vidéo");
      const dur = video.info.video.durationMs ?? video.info.durationMs ?? 0;
      if (dur <= 0) throw new MediaFailure("invalid_request", "Durée de la vidéo inconnue");
      const parts: string[] = []; const labels: string[] = [];
      spec.lines.forEach((l, i) => {
        const a = audios[i]!;
        if (!a.info.audio) throw new MediaFailure("invalid_request", `La réplique ${i + 1} n'a pas de son`);
        const end = l.atMs + (a.info.audio.durationMs ?? a.info.durationMs ?? 0);
        if (end > dur) warnings.push(`La réplique ${i + 1} dépasse la fin de la vidéo de ${end - dur} ms : elle sera coupée`);
        parts.push(`[${i + 1}:a:0]${AFMT},volume=${num(l.gainDb)}dB,adelay=${Math.round(l.atMs)}:all=1[l${i}]`);
        labels.push(`[l${i}]`);
      });
      if (spec.keepOriginalAudio && video.info.audio) { parts.push(`[0:a:0]${AFMT},volume=${num(spec.originalGainDb)}dB[orig]`); labels.push("[orig]"); }
      else if (spec.keepOriginalAudio) warnings.push("La vidéo n'a pas de son d'origine à conserver");
      parts.push(`${labels.join("")}amix=inputs=${labels.length}:normalize=0:duration=longest,apad,atrim=end=${sec(dur)}[aout]`);
      const out = `${outBase}.mp4`;
      return { output: out, kind: "video", files: [], warnings, expectedDurationMs: dur, args: [...common, "-i", video.path, ...audios.flatMap((a) => ["-i", a.path]),
        "-filter_complex", parts.join(";"), "-map", "0:v:0", "-map", "[aout]", "-c:v", "copy", ...AUDIO_OUT, "-t", sec(dur), "-movflags", "+faststart", ...tail(out)] };
    }
    case "assemble": {
      const parts: string[] = []; const seq: string[] = []; let total = 0;
      spec.clips.forEach((c, i) => {
        const src = inputs[i]!;
        if (!src.info.video) throw new MediaFailure("invalid_request", `Le clip ${i + 1} n'est pas une vidéo`);
        const len = src.info.video.durationMs ?? src.info.durationMs ?? 0;
        const s = c.startMs ?? 0; const e = Math.min(c.endMs ?? len, len);
        if (e - s < 100) throw new MediaFailure("invalid_request", `Le clip ${i + 1} est trop court après découpe`);
        const D = e - s; total += D;
        const trimmed = c.startMs !== undefined || c.endMs !== undefined;
        parts.push(`[${i}:v:0]${normalizeVideo(`[v${i}]`, spec.format, trimmed ? { s, e } : undefined)}`);
        if (src.info.audio) parts.push(`[${i}:a:0]atrim=start=${sec(s)}:end=${sec(e)},asetpts=PTS-STARTPTS,${AFMT},apad=whole_dur=${sec(D)},atrim=end=${sec(D)}[a${i}]`);
        else { parts.push(`anullsrc=r=48000:cl=stereo,atrim=end=${sec(D)},aformat=sample_fmts=fltp[a${i}]`); warnings.push(`Le clip ${i + 1} n'a pas de son : silence ajouté`); }
        seq.push(`[v${i}][a${i}]`);
      });
      parts.push(`${seq.join("")}concat=n=${spec.clips.length}:v=1:a=1[v][a]`);
      const out = `${outBase}.mp4`;
      return { output: out, kind: "video", files: [], warnings, expectedDurationMs: total, args: [...common, ...inputs.flatMap((x) => ["-i", x.path]),
        "-filter_complex", parts.join(";"), "-map", "[v]", "-map", "[a]", ...videoCodec(spec.format.codec), "-pix_fmt", "yuv420p", "-r", String(spec.format.fps),
        ...AUDIO_OUT, "-movflags", "+faststart", ...tail(out)] };
    }
    case "render_final": {
      const src = inputs[0]!;
      if (!src.info.video) throw new MediaFailure("invalid_request", "La source n'est pas une vidéo");
      const D = src.info.video.durationMs ?? src.info.durationMs ?? 0;
      const files: BuiltCommand["files"] = [];
      const late = spec.subtitles.filter((c) => c.startMs >= D);
      if (late.length) warnings.push(`${late.length} sous-titre(s) après la fin de la vidéo : ignorés`);
      const cues = spec.subtitles.filter((c) => c.startMs < D).map((c) => ({ ...c, endMs: Math.min(c.endMs, D) }));
      const { height: H } = outputSize(spec.format.aspect, spec.format.resolution);
      let vf = normalizeVideo("", spec.format);
      if (cues.length) files.push({ name: "subs.srt", content: toSrt(cues) });
      // Fichier relatif au dossier de travail (aucun chemin ni texte utilisateur dans le filtre).
      if (cues.length && spec.burnSubtitles) vf += `,subtitles=subs.srt:force_style='FontName=DejaVu Sans,FontSize=${H >= 1080 ? 14 : 12},Outline=2,Shadow=0,MarginV=${H >= 1080 ? 40 : 30}'`;
      const af = src.info.audio
        ? `[0:a:0]${AFMT}${spec.loudnessNormalize ? ",loudnorm=I=-16:TP=-1.5:LRA=11" : ""},${AFMT},apad=whole_dur=${sec(D)},atrim=end=${sec(D)}[a]`
        : `anullsrc=r=48000:cl=stereo,atrim=end=${sec(D)},aformat=sample_fmts=fltp[a]`;
      if (!src.info.audio) warnings.push("La vidéo n'a pas de son : piste silencieuse ajoutée");
      const soft = cues.length > 0 && !spec.burnSubtitles;
      const out = `${outBase}.mp4`;
      return { output: out, kind: "video", files, warnings, expectedDurationMs: D, args: [...common, "-i", src.path, ...(soft ? ["-i", "subs.srt"] : []),
        "-filter_complex", `[0:v:0]${vf}[v];${af}`, "-map", "[v]", "-map", "[a]", ...(soft ? ["-map", "1:s:0", "-c:s", "mov_text", "-metadata:s:s:0", "language=fre"] : []),
        ...videoCodec(spec.format.codec), "-pix_fmt", "yuv420p", "-r", String(spec.format.fps), ...AUDIO_OUT, "-movflags", "+faststart", ...tail(out)] };
    }
  }
}

/** Écrit les fichiers auxiliaires (sous-titres) puis lance FFmpeg. */
export async function execute(cmd: BuiltCommand, cwd: string, limits: ProcessLimits): Promise<void> {
  for (const f of cmd.files) {
    if (!/^[a-z0-9_.-]+$/.test(f.name)) throw new MediaFailure("invalid_request", "Nom de fichier auxiliaire refusé");
    await writeFile(path.join(cwd, f.name), f.content, { flag: "wx", mode: 0o600 });
  }
  const r = await runProcess("ffmpeg", cmd.args, { cwd, limits });
  if (r.spawnError) throw new MediaFailure("ffmpeg_missing", "FFmpeg est introuvable sur ce serveur", false);
  if (r.killed) throw new MediaFailure("timeout", "Traitement trop long : arrêté", true);
  if (r.code !== 0) {
    if (/File size limit|-fs/i.test(r.stderrTail)) throw new MediaFailure("output_too_large", "Fichier produit trop grand");
    if (/Cannot allocate memory|out of memory/i.test(r.stderrTail)) throw new MediaFailure("media_failed", "Mémoire insuffisante pour ce traitement", true);
    throw new MediaFailure("media_failed", "FFmpeg a refusé ou échoué ce traitement");
  }
}

/**
 * Image RVB 8 bits 64 × 64 d'un instant d'une vidéo (ou d'une image fixe), pour les mesures de cohérence.
 * Écrite dans le dossier de travail puis relue ; l'image est réduite au carré (même traitement pour tous).
 */
export async function rgbFrame(file: string, tMs: number | null, cwd: string, limits: ProcessLimits, name: string): Promise<Uint8Array> {
  if (!/^[a-z0-9_-]{1,40}$/.test(name)) throw new MediaFailure("invalid_request", "Nom de fichier refusé");
  const out = path.join(cwd, `${name}.rgb`);
  const r = await runProcess("ffmpeg", ["-nostdin", "-hide_banner", "-v", "error", "-n", ...(tMs !== null ? ["-ss", (tMs / 1000).toFixed(3)] : []), "-i", file,
    "-frames:v", "1", "-vf", `scale=${COHERENCE_SIZE}:${COHERENCE_SIZE}:flags=area,format=rgb24`, "-f", "rawvideo", out], { cwd, limits });
  if (r.spawnError) throw new MediaFailure("ffmpeg_missing", "FFmpeg est introuvable sur ce serveur", false);
  if (r.killed) throw new MediaFailure("timeout", "Extraction d'image trop longue", true);
  if (r.code !== 0) throw new MediaFailure("unreadable_input", "Image impossible à extraire");
  const buf = await readFile(out);
  if (buf.length !== COHERENCE_SIZE * COHERENCE_SIZE * 3) throw new MediaFailure("media_failed", "Image extraite incomplète");
  return new Uint8Array(buf);
}
