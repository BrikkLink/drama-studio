/**
 * Outils HTTP communs aux VRAIS adaptateurs.
 *  - Un seul point d'appel réseau (`fetch` injecté) : les tests remplacent l'origine par un faux serveur local,
 *    et la garde réseau des tests refuse toute autre destination.
 *  - Délai maximal par appel, taille maximale de réponse.
 *  - Classement des erreurs : code normalisé + ce que l'on sait de l'exécution (not_executed / executed / unknown).
 *    Les messages renvoyés sont les textes fixes du studio : jamais le corps brut du fournisseur.
 */
import { createWriteStream } from "node:fs";
import { mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { providerError } from "./errors.js";
import type { ProviderError, ProviderErrorCode } from "./types.js";

export interface HttpDeps {
  fetch: typeof fetch;
  /** Hôte réel → origine effective (identique en production ; faux serveur local en test). */
  origin: (realOrigin: string) => string;
  timeoutMs: number;
  maxResponseBytes: number;
  /** Phase 4.5 bis : dossier des téléchargements en cours (vidéos), sur le même disque que le stockage. */
  downloadDir?: string;
}

/** Erreur déjà classée par l'adaptateur. */
export class ProviderFailure extends Error {
  constructor(public error: ProviderError) { super(error.code); }
}
export const fail = (code: ProviderErrorCode, outcome: ProviderError["outcome"], retryAfterSec?: number) =>
  new ProviderFailure(providerError(code, retryAfterSec, outcome));

/** Erreurs de connexion survenues AVANT l'envoi de la requête : rien n'a pu être exécuté. */
const BEFORE_SEND = new Set(["ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN", "EHOSTUNREACH", "ENETUNREACH", "UND_ERR_CONNECT_TIMEOUT", "ERR_NETWORK_GUARD", "ERR_INVALID_URL"]);

export function classifyNetworkError(err: unknown): ProviderError {
  if (err instanceof ProviderFailure) return err.error;
  const e = err as { name?: string; code?: string; cause?: { code?: string; name?: string } };
  if (e?.name === "TimeoutError" || e?.name === "AbortError" || e?.cause?.name === "TimeoutError") return providerError("timeout", undefined, "unknown");
  const code = e?.cause?.code ?? e?.code;
  if (code && BEFORE_SEND.has(code)) return providerError("network", undefined, "not_executed");
  return providerError("network", undefined, "unknown");
}

/** Classement générique d'un statut HTTP en erreur (hors règles propres à un fournisseur). */
export function classifyStatus(status: number, retryAfter: string | null): ProviderError {
  const ra = retryAfter && /^\d{1,5}$/.test(retryAfter) ? Number(retryAfter) : undefined;
  if (status === 401 || status === 403) return providerError("auth_invalid", undefined, "not_executed");
  if (status === 402) return providerError("insufficient_credits", undefined, "not_executed");
  if (status === 429) return providerError("rate_limited", ra ?? 5, "not_executed");
  if (status === 408 || status === 504) return providerError("timeout", ra, "unknown");
  if (status >= 500) return providerError("provider_5xx", ra, "unknown");
  if (status === 400 || status === 404 || status === 405 || status === 410 || status === 413 || status === 415 || status === 422) {
    return providerError("invalid_params", undefined, "not_executed");
  }
  return providerError("unknown", undefined, "unknown");
}

export async function call(deps: HttpDeps, realUrl: string, init: RequestInit): Promise<Response> {
  const u = new URL(realUrl);
  const url = deps.origin(u.origin) + u.pathname + u.search;
  try {
    return await deps.fetch(url, { ...init, redirect: "error", signal: AbortSignal.timeout(deps.timeoutMs) });
  } catch (e) {
    throw new ProviderFailure(classifyNetworkError(e));
  }
}

/** Lit un corps de réponse en refusant tout dépassement de taille (fichier énorme ou réponse anormale). */
export async function readLimited(res: Response, maxBytes: number): Promise<Uint8Array> {
  const declared = Number(res.headers.get("content-length") ?? NaN);
  if (Number.isFinite(declared) && declared > maxBytes) throw fail("invalid_result", "executed");
  if (!res.body) return new Uint8Array();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
      total += chunk.byteLength;
      if (total > maxBytes) throw fail("invalid_result", "executed");
      chunks.push(chunk);
    }
  } catch (e) {
    if (e instanceof ProviderFailure) throw e;
    // Coupure pendant la lecture du résultat : la génération a eu lieu mais le fichier est perdu.
    const c = classifyNetworkError(e);
    throw new ProviderFailure({ ...c, outcome: c.code === "timeout" ? "unknown" : "executed" });
  }
  const out = new Uint8Array(total);
  let o = 0;
  for (const c of chunks) { out.set(c, o); o += c.byteLength; }
  return out;
}

export function safeJson(bytes: Uint8Array): unknown {
  try { return JSON.parse(Buffer.from(bytes).toString("utf8")); } catch { return undefined; }
}

/**
 * Phase 4.5 bis — téléchargement EN FLUX vers un fichier temporaire, avec reprise.
 *  - Les octets vont directement sur disque (`<clé>.part`) : la mémoire utilisée ne dépend pas de la taille de la vidéo.
 *  - Taille maximale contrôlée pendant la lecture (en-tête Content-Length ET octets reçus).
 *  - Coupure (réseau, délai) : la partie déjà reçue est GARDÉE ; l'appel suivant reprend avec `Range: bytes=N-`.
 *    La reprise n'est acceptée que si le serveur répond 206 avec un Content-Range qui commence exactement à N et, quand il
 *    a donné un ETag, avec `If-Range` (contenu inchangé). Sinon (200, ETag différent, Content-Range incohérent) :
 *    on repart de zéro. Un fichier mélangeant deux contenus est donc impossible.
 *  - Fichier complet : renommé `<clé>.done` (une reprise après arrêt du processus le retrouve sans retélécharger).
 * Erreurs : réseau/délai → result_download_failed (issue « exécutée », nouvel essai plus tard sans nouvelle génération) ;
 * dépassement de taille → invalid_result définitif.
 */
export async function downloadToFile(deps: HttpDeps, url: string, key: string): Promise<{ path: string; size: number; resumed: boolean }> {
  if (!deps.downloadDir) throw fail("result_download_failed", "executed");
  if (!/^[A-Za-z0-9_-]{1,120}$/.test(key)) throw fail("invalid_params", "executed");
  await mkdir(deps.downloadDir, { recursive: true, mode: 0o700 });
  const part = join(deps.downloadDir, `${key}.part`);
  const meta = join(deps.downloadDir, `${key}.meta.json`);
  const done = join(deps.downloadDir, `${key}.done`);
  const existingDone = await stat(done).catch(() => null);
  if (existingDone) return { path: done, size: existingDone.size, resumed: true };

  let have = (await stat(part).catch(() => null))?.size ?? 0;
  const savedEtag = have > 0 ? ((JSON.parse(await readFile(meta, "utf8").catch(() => "{}")) as { etag?: string }).etag ?? null) : null;
  if (have > 0 && !savedEtag) { await rm(part, { force: true }); have = 0; } // sans validateur, reprise impossible à vérifier
  const headers: Record<string, string> = have > 0 ? { range: `bytes=${have}-`, "if-range": savedEtag! } : {};
  const res = await call(deps, url, { method: "GET", headers });

  let append = false;
  if (have > 0 && res.status === 206) {
    const m = /^bytes (\d+)-(\d+)\/(\d+|\*)$/.exec(res.headers.get("content-range") ?? "");
    if (m && Number(m[1]) === have && res.headers.get("etag") === savedEtag) append = true;
  }
  if (res.status === 416 && have > 0) { await res.body?.cancel(); await rm(part, { force: true }); throw fail("result_download_failed", "executed"); }
  if (!res.ok) { await res.body?.cancel(); throw fail("result_download_failed", "executed"); }
  if (!append) {
    if (res.status === 206) { await res.body?.cancel(); await rm(part, { force: true }); throw fail("result_download_failed", "executed"); }
    have = 0;
    await writeFile(meta, JSON.stringify({ etag: res.headers.get("etag") }), { mode: 0o600 });
  }
  const declared = Number(res.headers.get("content-length") ?? NaN);
  if (Number.isFinite(declared) && have + declared > deps.maxResponseBytes) {
    await res.body?.cancel(); await rm(part, { force: true }); await rm(meta, { force: true });
    throw new ProviderFailure({ ...providerError("invalid_result", undefined, "executed"), retryable: false, message: "Vidéo plus grande que la taille maximale autorisée" });
  }
  if (!res.body) throw fail("incomplete_result", "executed");

  const out = createWriteStream(part, { flags: append ? "a" : "w", mode: 0o600 });
  let total = have;
  try {
    for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
      total += chunk.byteLength;
      if (total > deps.maxResponseBytes) throw new ProviderFailure({ ...providerError("invalid_result", undefined, "executed"), retryable: false, message: "Vidéo plus grande que la taille maximale autorisée" });
      if (!out.write(chunk)) await new Promise<void>((r) => out.once("drain", () => r()));
    }
    await new Promise<void>((resolve, reject) => out.end((e?: Error | null) => (e ? reject(e) : resolve())));
  } catch (e) {
    await res.body?.cancel().catch(() => undefined); // coupe la connexion : plus rien n'est reçu
    await new Promise<void>((r) => out.end(() => r()));
    if (e instanceof ProviderFailure && e.error.code === "invalid_result") { await rm(part, { force: true }); await rm(meta, { force: true }); throw e; }
    // Coupure en cours de lecture : la partie reçue reste sur disque pour une reprise.
    throw new ProviderFailure({ ...providerError("result_download_failed", undefined, "executed"), message: "Téléchargement interrompu : il reprendra où il s'est arrêté" });
  }
  if (Number.isFinite(declared) && total !== have + declared) throw new ProviderFailure({ ...providerError("result_download_failed", undefined, "executed"), message: "Téléchargement incomplet : il reprendra où il s'est arrêté" });
  if (total === 0) { await rm(part, { force: true }); throw fail("incomplete_result", "executed"); }
  await rename(part, done);
  await rm(meta, { force: true });
  return { path: done, size: total, resumed: append };
}

/** Supprime les fichiers d'un téléchargement (partiel ou complet). */
export async function discardDownloadFiles(dir: string | undefined, key: string) {
  if (!dir || !/^[A-Za-z0-9_-]{1,120}$/.test(key)) return;
  await Promise.all([".part", ".meta.json", ".done"].map((x) => rm(join(dir, `${key}${x}`), { force: true })));
}
