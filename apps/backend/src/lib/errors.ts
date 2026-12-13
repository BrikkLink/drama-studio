export class HttpError extends Error {
  constructor(public statusCode: number, public code: string, message: string) {
    super(message);
  }
}

export const badRequest = (code: string, msg: string) => new HttpError(400, code, msg);
export const unauthorized = () => new HttpError(401, "unauthorized", "Connexion requise");
export const forbidden = (msg = "Accès refusé") => new HttpError(403, "forbidden", msg);
export const notFound = (msg = "Introuvable") => new HttpError(404, "not_found", msg);

/**
 * Erreur prête à être journalisée : la couche base de données (Drizzle) ajoute « params: … » au message,
 * c'est-à-dire les VALEURS de la requête (emails, empreintes, chiffrés…). On les retire du message, de la pile
 * et des causes. On garde le texte SQL (sans valeurs), le code PostgreSQL et le nom de la contrainte.
 */
export function loggableError(err: unknown, depth = 0): Record<string, unknown> {
  const strip = (s: unknown) => typeof s === "string" ? s.replace(/\nparams: [\s\S]*?(?=\n {4}at |$)/g, "\nparams: [masqués]") : s;
  if (!(err instanceof Error)) return { type: typeof err };
  const e = err as Error & { code?: string; constraint?: string; table?: string; cause?: unknown };
  return {
    type: e.name, message: strip(e.message), stack: strip(e.stack),
    ...(e.code ? { code: e.code } : {}), ...(e.constraint ? { constraint: e.constraint } : {}), ...(e.table ? { table: e.table } : {}),
    ...(e.cause && depth < 3 ? { cause: loggableError(e.cause, depth + 1) } : {}),
  };
}
