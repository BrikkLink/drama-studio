export class ApiError extends Error {
  constructor(public status: number, public code: string, message: string) { super(message); }
}

async function handle<T>(res: Response): Promise<T> {
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(res.status, body.error ?? "error", body.message ?? "Erreur inattendue");
  return body as T;
}

const send = <T>(method: "POST" | "PATCH" | "PUT", url: string, data?: unknown) =>
  fetch(url, {
    method,
    credentials: "same-origin",
    headers: data === undefined ? {} : { "Content-Type": "application/json" },
    body: data === undefined ? undefined : JSON.stringify(data),
  }).then((r) => handle<T>(r));

export const api = {
  get: <T>(url: string) => fetch(url, { credentials: "same-origin" }).then((r) => handle<T>(r)),
  post: <T>(url: string, data?: unknown) => send<T>("POST", url, data),
  patch: <T>(url: string, data: unknown) => send<T>("PATCH", url, data),
  put: <T>(url: string, data: unknown) => send<T>("PUT", url, data),
};

export const fileUrl = (assetId: string, version: number) => `/api/assets/${assetId}/versions/${version}/file`;
export const errorMessage = (e: unknown) => (e instanceof ApiError ? e.message : "Erreur inattendue");

export interface UploadResult {
  duplicate: boolean;
  asset: { id: string; name: string };
}

/** Upload avec VRAIE progression (octets envoyés), via XHR. */
export function uploadFile(file: File, onProgress: (pct: number) => void, fields: Record<string, string> = {}) {
  return new Promise<UploadResult>((resolve, reject) => {
    const form = new FormData();
    for (const [k, v] of Object.entries(fields)) form.append(k, v);
    form.append("file", file);
    const xhr = new XMLHttpRequest();
    xhr.open("POST", "/api/assets");
    xhr.upload.onprogress = (e) => e.lengthComputable && onProgress(Math.round((e.loaded / e.total) * 100));
    xhr.onload = () => {
      let body: { error?: string; message?: string } & Partial<UploadResult> = {};
      try { body = JSON.parse(xhr.responseText); } catch { /* réponse vide */ }
      if (xhr.status >= 200 && xhr.status < 300) resolve(body as UploadResult);
      else reject(new ApiError(xhr.status, body.error ?? "error", body.message ?? "Échec de l'import"));
    };
    xhr.onerror = () => reject(new ApiError(0, "network", "Connexion perdue"));
    xhr.send(form);
  });
}

export function formatBytes(n: number) {
  if (n < 1024) return `${n} o`;
  const u = ["Ko", "Mo", "Go", "To"];
  let i = -1;
  do { n /= 1024; i++; } while (n >= 1024 && i < u.length - 1);
  return `${n.toFixed(n < 10 ? 1 : 0)} ${u[i]}`;
}
