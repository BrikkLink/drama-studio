import { execFile } from "node:child_process";
import { open } from "node:fs/promises";
import { promisify } from "node:util";
import { fileTypeFromFile } from "file-type";
import { MEDIA_FORMATS, type MediaFormat, type MediaKind } from "@drama/shared";

const run = promisify(execFile);

export interface DetectedMedia {
  format: MediaFormat;
  mime: string;
  kind: MediaKind;
}

// file-type donne parfois une extension voisine pour le même conteneur.
const ALIASES: Record<string, MediaFormat> = { m4v: "mp4", qt: "mov" };

/**
 * Détecte le format RÉEL du fichier à partir de son contenu (magic bytes),
 * jamais à partir de l'extension ou du type annoncé par le navigateur.
 */
export async function detectMedia(filePath: string): Promise<DetectedMedia | null> {
  const ft = await fileTypeFromFile(filePath);
  // Un SVG est du XML : file-type peut le classer « xml » ou ne rien reconnaître.
  if (ft && ft.ext !== "xml") {
    const ext = (ALIASES[ft.ext] ?? ft.ext) as MediaFormat;
    const def = MEDIA_FORMATS[ext];
    if (!def) return null;
    return { format: ext, mime: def.mime, kind: def.kind };
  }
  if (await looksLikeSvg(filePath)) {
    return { format: "svg", mime: MEDIA_FORMATS.svg.mime, kind: "image" };
  }
  return null;
}

async function looksLikeSvg(filePath: string): Promise<boolean> {
  const fh = await open(filePath, "r");
  try {
    const buf = Buffer.alloc(4096);
    const { bytesRead } = await fh.read(buf, 0, buf.length, 0);
    const head = buf.subarray(0, bytesRead).toString("utf8").replace(/^﻿/, "").trimStart();
    if (!/^(<\?xml[^>]*>\s*)?(<!--[\s\S]*?-->\s*)*(<!DOCTYPE svg[^>]*>\s*)?<svg[\s>]/i.test(head)) return false;
    return true;
  } finally {
    await fh.close();
  }
}

export interface ProbeResult { width?: number; height?: number; durationMs?: number; raw?: unknown }

/** Lit résolution/durée via ffprobe. Arguments fixes, aucun contenu utilisateur interprété par un shell. */
export async function probeMedia(filePath: string): Promise<ProbeResult> {
  try {
    const { stdout } = await run(
      "ffprobe",
      ["-v", "error", "-print_format", "json", "-show_format", "-show_streams", "--", filePath],
      { timeout: 30_000, maxBuffer: 4 * 1024 * 1024 },
    );
    const data = JSON.parse(stdout) as {
      streams?: Array<{ codec_type?: string; width?: number; height?: number }>;
      format?: { duration?: string; format_name?: string };
    };
    const video = data.streams?.find((s) => s.codec_type === "video");
    const dur = data.format?.duration ? Math.round(Number(data.format.duration) * 1000) : undefined;
    return {
      width: video?.width,
      height: video?.height,
      durationMs: Number.isFinite(dur) ? dur : undefined,
      raw: { format: data.format?.format_name, streams: data.streams?.map((s) => s.codec_type) },
    };
  } catch {
    return {};
  }
}
