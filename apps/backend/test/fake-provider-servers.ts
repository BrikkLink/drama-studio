/**
 * Faux serveurs HTTP LOCAUX (127.0.0.1) imitant les API de Cloudflare Workers AI et de Hugging Face, d'après leur
 * documentation. Ils servent aux tests de contrat des vrais adaptateurs : aucun appel ne sort de la machine.
 * Chaque requête de génération reçue est comptée comme une EXÉCUTION côté « fournisseur » (sauf refus avant traitement),
 * ce qui permet de prouver qu'une issue inconnue n'est jamais renvoyée automatiquement.
 *
 * Scénarios pilotés par le prompt :
 *   #quota        429 code 3036 (allocation gratuite épuisée, refus avant traitement)
 *   #busy[:N]     429 code 3040 (capacité), les N premières fois (défaut : toujours)
 *   #e500         500 (exécution inconnue)        #e408   408 code 3007 (délai côté fournisseur)
 *   #e400         400 code 5007                    #hangup connexion coupée après réception (exécutée, réponse perdue)
 *   #slow:MS      réponse retardée                 #noimage 200 sans image   #badb64 200 base64 invalide
 *   #notimage     200 avec un fichier qui n'est pas une image   #huge  200 annonçant 100 Mo   #html 200 en HTML
 *   (Hugging Face) #e402 crédits épuisés   #json 200 en JSON au lieu d'une image   #empty 200 image vide
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import http from "node:http";
import type { AddressInfo } from "node:net";

export const CF_ACCOUNT = "0123456789abcdef0123456789abcdef";
export const CF_TOKEN_OK = "cfok_test_token_abcdefghijklmnopqrstuvwxyz";
export const CF_TOKEN_BAD = "cfbad_test_token_abcdefghijklmnopqrstuvwxyz";
export const HF_TOKEN_OK = "hf_testtokenabcdefghijklmnopqrstuv";
export const HF_TOKEN_BAD = "hf_badtokenabcdefghijklmnopqrstuvw";

/** Vraie petite image (JPEG ou PNG) dont la couleur dépend du texte : contenus distincts, formats réels. */
export function realImage(seed: string, fmt: "jpg" | "png"): Buffer {
  const hex = createHash("sha256").update(seed).digest("hex").slice(0, 6);
  return execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", `color=c=0x${hex}:s=32x32`, "-frames:v", "1",
    ...(fmt === "jpg" ? ["-f", "mjpeg"] : ["-c:v", "png", "-f", "image2pipe"]), "pipe:1"]);
}

export interface FakeServer {
  url: string;
  /** Requêtes de génération reçues (exécutions vues par le « fournisseur »), par prompt. */
  executions: Map<string, number>;
  requests: Array<{ method: string; path: string; auth: string | undefined; body: unknown }>;
  totalExecutions(match?: string): number;
  close(): Promise<void>;
}

const mark = (p: string, name: string) => new RegExp(`#${name}(?::(\\d+))?`).exec(p);

async function readBody(req: http.IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  return Buffer.concat(chunks);
}

function start(handler: (req: http.IncomingMessage, res: http.ServerResponse, body: Buffer, s: FakeServer) => Promise<void>): Promise<FakeServer> {
  const s = {
    url: "", executions: new Map<string, number>(), requests: [] as FakeServer["requests"],
    totalExecutions(match?: string) { let n = 0; for (const [k, v] of this.executions) if (!match || k.includes(match)) n += v; return n; },
    close: async () => {},
  } as FakeServer;
  const server = http.createServer((req, res) => {
    void readBody(req).then(async (body) => {
      let parsed: unknown; try { parsed = JSON.parse(body.toString("utf8")); } catch { parsed = undefined; }
      s.requests.push({ method: req.method ?? "", path: req.url ?? "", auth: req.headers.authorization, body: parsed });
      await handler(req, res, body, s);
    }).catch(() => { res.destroy(); });
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => {
    s.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    s.close = () => new Promise((r) => { server.closeAllConnections(); server.close(() => r()); });
    resolve(s);
  }));
}

const json = (res: http.ServerResponse, status: number, obj: unknown, headers: Record<string, string> = {}) => {
  res.writeHead(status, { "content-type": "application/json", ...headers });
  res.end(JSON.stringify(obj));
};
const cfError = (res: http.ServerResponse, status: number, code: number, headers: Record<string, string> = {}) =>
  json(res, status, { success: false, result: null, errors: [{ code, message: "erreur simulée" }], messages: [] }, headers);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const counters = new Map<string, number>();

export function startFakeCloudflare(): Promise<FakeServer> {
  return start(async (req, res, _body, s) => {
    const url = req.url ?? "";
    const okAuth = req.headers.authorization === `Bearer ${CF_TOKEN_OK}`;
    if (req.method === "GET" && url.startsWith(`/client/v4/accounts/${CF_ACCOUNT}/ai/models/search`)) {
      return okAuth ? json(res, 200, { success: true, result: [{ name: "@cf/black-forest-labs/flux-1-schnell" }], errors: [], messages: [] })
        : cfError(res, 401, 10000);
    }
    if (req.method !== "POST" || url !== `/client/v4/accounts/${CF_ACCOUNT}/ai/run/@cf/black-forest-labs/flux-1-schnell`) return cfError(res, 404, 3042);
    if (!okAuth) return cfError(res, 401, 10000);
    const body = s.requests.at(-1)!.body as { prompt?: string; steps?: number };
    const p = body?.prompt ?? "";
    // Refus AVANT traitement : pas une exécution.
    if (mark(p, "quota")) return cfError(res, 429, 3036);
    const busy = mark(p, "busy");
    if (busy) {
      const used = counters.get(`busy|${p}`) ?? 0;
      if (!busy[1] || used < Number(busy[1])) { counters.set(`busy|${p}`, used + 1); return cfError(res, 429, 3040, { "retry-after": "0" }); }
    }
    if (mark(p, "e400")) return cfError(res, 400, 5007);
    // À partir d'ici, le « fournisseur » a reçu et exécute la demande.
    s.executions.set(p, (s.executions.get(p) ?? 0) + 1);
    const slow = mark(p, "slow");
    if (slow) await sleep(Number(slow[1]));
    if (mark(p, "hangup")) { req.socket.destroy(); return; }
    if (mark(p, "e500")) return cfError(res, 500, 3043);
    if (mark(p, "e408")) return cfError(res, 408, 3007);
    if (mark(p, "noimage")) return json(res, 200, { success: true, result: {}, errors: [], messages: [] });
    if (mark(p, "badb64")) return json(res, 200, { success: true, result: { image: "!!pas du base64!!" }, errors: [], messages: [] });
    if (mark(p, "notimage")) return json(res, 200, { success: true, result: { image: Buffer.from("ceci n'est pas une image").toString("base64") }, errors: [], messages: [] });
    if (mark(p, "huge")) {
      res.writeHead(200, { "content-type": "application/json", "content-length": String(100 * 1024 * 1024) });
      res.flushHeaders(); res.write("{");
      setTimeout(() => res.destroy(), 300); return;
    }
    if (mark(p, "html")) { res.writeHead(200, { "content-type": "text/html" }); res.end("<html>maintenance</html>"); return; }
    const n = s.executions.get(p)!;
    return json(res, 200, { success: true, result: { image: realImage(`${p}#${n}`, "jpg").toString("base64") }, errors: [], messages: [] });
  });
}

export function startFakeHuggingFace(): Promise<FakeServer> {
  // Imite le routeur Hugging Face vers Nscale : POST /nscale/v1/images/generations → { data: [{ b64_json }] }
  return start(async (req, res, _body, s) => {
    const url = req.url ?? "";
    const okAuth = req.headers.authorization === `Bearer ${HF_TOKEN_OK}`;
    if (req.method === "GET" && url === "/api/whoami-v2") return okAuth ? json(res, 200, { name: "kuros-test", type: "user" }) : json(res, 401, { error: "Invalid credentials" });
    if (req.method !== "POST" || url !== "/nscale/v1/images/generations") return json(res, 404, { error: "Not Found" });
    if (!okAuth) return json(res, 401, { error: "Invalid credentials" });
    const body = s.requests.at(-1)!.body as { prompt?: string; model?: string; response_format?: string };
    if (body?.model !== "black-forest-labs/FLUX.1-schnell" || body?.response_format !== "b64_json") return json(res, 400, { error: "bad request" });
    const p = body?.prompt ?? "";
    if (mark(p, "e402")) return json(res, 402, { error: "You have exceeded your monthly included credits" });
    s.executions.set(p, (s.executions.get(p) ?? 0) + 1);
    const slow = mark(p, "slow");
    if (slow) await sleep(Number(slow[1]));
    if (mark(p, "hangup")) { req.socket.destroy(); return; }
    if (mark(p, "e500")) return json(res, 503, { error: "Model is overloaded" });
    if (mark(p, "json")) return json(res, 200, { error: "unexpected" });
    if (mark(p, "empty")) return json(res, 200, { data: [{ b64_json: "" }] });
    if (mark(p, "notimage")) return json(res, 200, { data: [{ b64_json: Buffer.from("pas une image").toString("base64") }] });
    if (mark(p, "html")) { res.writeHead(200, { "content-type": "text/html" }); res.end("<html>maintenance</html>"); return; }
    return json(res, 200, { created: 0, data: [{ b64_json: realImage(`${p}#${s.executions.get(p)}`, "jpg").toString("base64") }] });
  });
}
