/**
 * Outils HTTP communs aux VRAIS adaptateurs.
 *  - Un seul point d'appel réseau (`fetch` injecté) : les tests remplacent l'origine par un faux serveur local,
 *    et la garde réseau des tests refuse toute autre destination.
 *  - Délai maximal par appel, taille maximale de réponse.
 *  - Classement des erreurs : code normalisé + ce que l'on sait de l'exécution (not_executed / executed / unknown).
 *    Les messages renvoyés sont les textes fixes du studio : jamais le corps brut du fournisseur.
 */
import { providerError } from "./errors.js";
import type { ProviderError, ProviderErrorCode } from "./types.js";

export interface HttpDeps {
  fetch: typeof fetch;
  /** Hôte réel → origine effective (identique en production ; faux serveur local en test). */
  origin: (realOrigin: string) => string;
  timeoutMs: number;
  maxResponseBytes: number;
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
