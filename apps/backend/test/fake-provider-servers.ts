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
    const lucid = url === `/client/v4/accounts/${CF_ACCOUNT}/ai/run/@cf/leonardo/lucid-origin`;
    if (req.method !== "POST" || (!lucid && url !== `/client/v4/accounts/${CF_ACCOUNT}/ai/run/@cf/black-forest-labs/flux-1-schnell`)) return cfError(res, 404, 3042);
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
    // Lucid Origin renvoie ici du PNG : l'adaptateur doit reconnaître le type réel.
    return json(res, 200, { success: true, result: { image: realImage(`${p}#${n}`, lucid ? "png" : "jpg").toString("base64") }, errors: [], messages: [] });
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

// =============================================================== PixVerse (vidéo, asynchrone)

export const PV_KEY_OK = "pvok_test_key_abcdefghijklmnop";
export const PV_KEY_BAD = "pvbad_test_key_abcdefghijklmno";

/** Vraie vidéo MP4 (H.264) de la durée demandée, au FORMAT demandé (dimensions réduites, même rapport). */
export function realVideo(seed: string, aspect: string, durationSec: number): Buffer {
  const [w, h] = aspect.split(":").map(Number) as [number, number];
  const k = Math.max(1, Math.round(96 / Math.max(w, h)));
  const W = Math.round((w * k) / 2) * 2; const H = Math.round((h * k) / 2) * 2;
  const hex = createHash("sha256").update(seed).digest("hex").slice(0, 6);
  return execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", `color=c=0x${hex}:s=${W}x${H}:r=4:d=${durationSec}`,
    "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-movflags", "+frag_keyframe+empty_moov", "-f", "mp4", "pipe:1"]);
}

export interface PixverseTask {
  id: number; kind: "text" | "image"; prompt: string; duration: number; quality: string; aspect: string;
  imgId: number | null; polls: number; pollsNeeded: number; outcome: "ok" | "moderation" | "fail8" | "nourl" | "badhost" | "notvideo" | "hang";
}
export interface FakePixverse extends FakeServer {
  tasks: Map<number, PixverseTask>;
  /** Phase 4.5 bis : chaque requête de téléchargement (en-tête Range reçu, statut, octets envoyés, coupée ou non). */
  downloads: Array<{ id: number; range: string | null; ifRange: string | null; status: number; sent: number; cut: boolean }>;
  videoOf: (id: number) => Buffer | undefined;
  uploads: Array<{ imgId: number; bytes: Buffer; mime: string }>;
  traceIds: string[];
}

const PV_CREDITS: Record<string, number> = { "360p": 5, "540p": 7, "720p": 9, "1080p": 18 };

export async function startFakePixverse(): Promise<FakePixverse> {
  const tasks = new Map<number, PixverseTask>();
  const uploads: FakePixverse["uploads"] = [];
  const traceIds: string[] = [];
  let nextVideo = 380000000; let nextImg = 9100;
  const downloads: FakePixverse["downloads"] = [];
  const videos = new Map<number, Buffer>();
  const cutsDone = new Map<number, number>();
  const pv = (res: http.ServerResponse, errCode: number, resp: unknown, status = 200) => json(res, status, { ErrCode: errCode, ErrMsg: errCode ? "erreur simulée" : "Success", Resp: resp });
  const s = await start(async (req, res, raw, srv) => {
    const url = (req.url ?? "").split("?")[0]!;
    // Téléchargement du résultat (hôte « media.pixverse.ai » remplacé par ce serveur dans les tests)
    const media = /^\/video\/(\d+)\.mp4$/.exec(url);
    if (req.method === "GET" && media) {
      const t = tasks.get(Number(media[1]));
      if (!t) return json(res, 404, {});
      if (t.outcome === "notvideo") { res.writeHead(200, { "content-type": "video/mp4" }); res.end("pas une vidéo"); return; }
      // Vidéo énorme envoyée en flux SANS Content-Length (contrôle de taille pendant la lecture).
      if (/#bigvideo/.test(t.prompt)) {
        res.writeHead(200, { "content-type": "video/mp4" });
        const chunk = Buffer.alloc(256 * 1024, 7);
        let sent = 0;
        const pump = () => { while (sent < 64 * 1024 * 1024) { sent += chunk.length; if (!res.write(chunk)) { res.once("drain", pump); return; } } res.end(); };
        res.on("close", () => downloads.push({ id: t.id, range: null, ifRange: null, status: 200, sent, cut: false }));
        pump();
        return;
      }
      if (!videos.has(t.id)) videos.set(t.id, realVideo(`${t.id}`, t.kind === "image" ? "1:1" : t.aspect, t.duration));
      let body = videos.get(t.id)!;
      const cuts = cutsDone.get(t.id) ?? 0;
      // #changed : le contenu change après la 1re coupure (la reprise doit repartir de zéro, jamais mélanger).
      if (/#changed/.test(t.prompt) && cuts > 0) body = Buffer.concat([realVideo(`${t.id}-v2`, t.kind === "image" ? "1:1" : t.aspect, t.duration)]);
      const etag = /#noetag/.test(t.prompt) ? null : `"${createHash("sha256").update(body).digest("hex").slice(0, 16)}"`;
      const range = typeof req.headers.range === "string" ? req.headers.range : null;
      const ifRange = typeof req.headers["if-range"] === "string" ? req.headers["if-range"] : null;
      let start = 0;
      const m = range ? /^bytes=(\d+)-$/.exec(range) : null;
      const honour = m && !/#norange/.test(t.prompt) && etag !== null && ifRange === etag;
      if (honour) start = Number(m![1]);
      if (start >= body.length && honour) { res.writeHead(416, { "content-range": `bytes */${body.length}` }); res.end(); downloads.push({ id: t.id, range, ifRange, status: 416, sent: 0, cut: false }); return; }
      const status = honour ? 206 : 200;
      const part = body.subarray(start);
      res.writeHead(status, { "content-type": "video/mp4", "content-length": String(part.length), "accept-ranges": "bytes",
        ...(etag ? { etag } : {}), ...(honour ? { "content-range": `bytes ${start}-${body.length - 1}/${body.length}` } : {}) });
      // #cut:N (#cuts:K, défaut 1) : la connexion est coupée après N octets, les K premières fois.
      const cutAt = /#cut:(\d+)/.exec(t.prompt);
      const maxCuts = Number(/#cuts:(\d+)/.exec(t.prompt)?.[1] ?? 1);
      if (cutAt && cuts < maxCuts) {
        cutsDone.set(t.id, cuts + 1);
        const n = Math.min(Number(cutAt[1]), part.length - 1);
        res.write(part.subarray(0, n), () => { downloads.push({ id: t.id, range, ifRange, status, sent: n, cut: true }); setTimeout(() => res.socket?.destroy(), 20); });
        return;
      }
      downloads.push({ id: t.id, range, ifRange, status, sent: part.length, cut: false });
      res.end(part);
      return;
    }
    const trace = req.headers["ai-trace-id"];
    if (typeof trace !== "string" || !/^[0-9a-f-]{36}$/.test(trace)) return pv(res, 400017, null);
    traceIds.push(trace);
    if (req.headers["api-key"] !== PV_KEY_OK) return pv(res, 10005, null);
    if (req.method === "GET" && url === "/openapi/v2/account/balance") return pv(res, 0, { account_id: 1, credit_monthly: 0, credit_package: 1000 });
    if (req.method === "POST" && url === "/openapi/v2/image/upload") {
      const ct = String(req.headers["content-type"] ?? "");
      if (!ct.startsWith("multipart/form-data")) return pv(res, 400017, null);
      const isImg = raw.includes(Buffer.from([0x89, 0x50, 0x4e, 0x47])) || raw.includes(Buffer.from([0xff, 0xd8, 0xff]));
      if (!isImg) return pv(res, 500032, null);
      const imgId = ++nextImg;
      uploads.push({ imgId, bytes: raw, mime: ct });
      return pv(res, 0, { img_id: imgId, img_url: `https://media.pixverse.ai/img/${imgId}.png` });
    }
    const gen = /^\/openapi\/v2\/video\/(text|img)\/generate$/.exec(url);
    if (req.method === "POST" && gen) {
      const b = srv.requests.at(-1)!.body as { model?: string; prompt?: string; duration?: number; quality?: string; aspect_ratio?: string; img_id?: number };
      const p = b?.prompt ?? "";
      const err = /#err:(\d+)/.exec(p);
      if (err) return pv(res, Number(err[1]), null);
      if (/#http500/.test(p)) { srv.executions.set(p, (srv.executions.get(p) ?? 0) + 1); return json(res, 500, { ErrCode: 500100 }); }
      if (b?.model !== "v6" || !Number.isInteger(b.duration) || b.duration! < 1 || b.duration! > 15 || !PV_CREDITS[b.quality ?? ""]) return pv(res, 400017, null);
      if (gen[1] === "img") { if (!uploads.some((u) => u.imgId === b.img_id)) return pv(res, 400032, null); if (b.aspect_ratio !== undefined) return pv(res, 400017, null); }
      else if (!b.aspect_ratio) return pv(res, 400017, null);
      srv.executions.set(p, (srv.executions.get(p) ?? 0) + 1);
      const slow = /#slow:(\d+)/.exec(p);
      if (slow) await sleep(Number(slow[1]));
      const id = ++nextVideo;
      const outcome = (["moderation", "fail8", "nourl", "badhost", "notvideo", "hang"] as const).find((o) => p.includes(`#${o}`)) ?? "ok";
      tasks.set(id, { id, kind: gen[1] === "img" ? "image" : "text", prompt: p, duration: b.duration!, quality: b.quality!, aspect: b.aspect_ratio ?? "", imgId: b.img_id ?? null,
        polls: 0, pollsNeeded: Number(/#polls:(\d+)/.exec(p)?.[1] ?? 2), outcome });
      if (/#hangup/.test(p)) { req.socket.destroy(); return; }
      if (/#noid/.test(p)) return pv(res, 0, { credits: 1 });
      return pv(res, 0, { video_id: id, credits: PV_CREDITS[b.quality!]! * b.duration! });
    }
    const result = /^\/openapi\/v2\/video\/result\/(\d+)$/.exec(url);
    if (req.method === "GET" && result) {
      const t = tasks.get(Number(result[1]));
      if (!t) return pv(res, 500085, null);
      if (/#pollerr:(\d+)/.test(t.prompt)) return pv(res, Number(/#pollerr:(\d+)/.exec(t.prompt)![1]), null);
      t.polls += 1;
      if (t.outcome === "hang" || t.polls < t.pollsNeeded) return pv(res, 0, { id: t.id, status: 5, url: "", outputWidth: 0, outputHeight: 0 });
      if (t.outcome === "moderation") return pv(res, 0, { id: t.id, status: 7 });
      if (t.outcome === "fail8") return pv(res, 0, { id: t.id, status: 8 });
      if (t.outcome === "nourl") return pv(res, 0, { id: t.id, status: 1, url: "" });
      const host = t.outcome === "badhost" ? "https://evil.example.com" : "https://media.pixverse.ai";
      return pv(res, 0, { id: t.id, status: 1, url: `${host}/video/${t.id}.mp4` });
    }
    return json(res, 404, { ErrCode: 404 });
  });
  return Object.assign(s, { tasks, uploads, traceIds, downloads, videoOf: (id: number) => videos.get(id) });
}
