export class HttpError extends Error {
  constructor(public statusCode: number, public code: string, message: string) {
    super(message);
  }
}

export const badRequest = (code: string, msg: string) => new HttpError(400, code, msg);
export const unauthorized = () => new HttpError(401, "unauthorized", "Connexion requise");
export const forbidden = (msg = "Accès refusé") => new HttpError(403, "forbidden", msg);
export const notFound = (msg = "Introuvable") => new HttpError(404, "not_found", msg);
