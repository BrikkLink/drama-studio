import type { ProviderError, ProviderErrorCode } from "./types.js";

/** Messages fixes (français) : on n'expose jamais le texte brut d'un fournisseur, qui peut contenir une clé ou une URL signée. */
const MESSAGES: Record<ProviderErrorCode, string> = {
  timeout: "Le fournisseur n'a pas répondu à temps",
  network: "Fournisseur injoignable",
  provider_5xx: "Le fournisseur est en panne ou surchargé",
  rate_limited: "Trop de demandes envoyées au fournisseur",
  quota_exhausted: "Quota gratuit épuisé pour le moment",
  insufficient_credits: "Crédits insuffisants chez le fournisseur",
  auth_invalid: "Clé API refusée par le fournisseur (incorrecte, expirée ou révoquée)",
  content_refused: "Demande refusée par le fournisseur",
  invalid_params: "Paramètres non acceptés par ce modèle",
  result_download_failed: "Téléchargement du résultat impossible",
  incomplete_result: "Réponse du fournisseur incomplète (aucun fichier)",
  invalid_result: "Fichier reçu illisible ou d'un autre type que prévu",
  unknown: "Erreur inconnue du fournisseur",
};

const RETRYABLE: ReadonlySet<ProviderErrorCode> = new Set(["timeout", "network", "provider_5xx", "rate_limited", "result_download_failed", "incomplete_result", "invalid_result"]);

export function providerError(code: ProviderErrorCode, retryAfterSec?: number, outcome?: ProviderError["outcome"]): ProviderError {
  return { code, retryable: RETRYABLE.has(code), message: MESSAGES[code], ...(retryAfterSec ? { retryAfterSec } : {}), ...(outcome ? { outcome } : {}) };
}

/** Remplace toute occurrence d'un secret dans un texte (défense en profondeur avant journalisation). */
export function redactSecret(text: string, ...secrets: Array<string | undefined>): string {
  let out = text;
  for (const s of secrets) if (s && s.length >= 4) out = out.split(s).join("[masqué]");
  return out;
}
