/**
 * Phase 4.4 — VRAIS adaptateurs (Cloudflare Workers AI, Hugging Face) exécutés UNIQUEMENT contre de faux serveurs
 * locaux. Garde réseau active (setupFiles) : toute connexion hors boucle locale est refusée au niveau des sockets.
 * Aucune clé réelle (jetons de test inventés), aucun appel réel, aucun crédit.
 */
import { randomUUID } from "node:crypto";
import dns from "node:dns";
import net from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  assertManifest, createCloudflareProvider, createHuggingFaceProvider, createRegistry, type GenerationProvider, type HttpDeps,
} from "@drama/providers";
import { loadConfig } from "../src/config.js";
import { importStats } from "../src/lib/asset-import.js";
import { GenerationEngine, SimulatedCrash, type FaultPoint } from "../src/lib/engine.js";
import {
  CF_ACCOUNT, CF_TOKEN_BAD, CF_TOKEN_OK, HF_TOKEN_BAD, HF_TOKEN_OK, realImage, startFakeCloudflare, startFakeHuggingFace, type FakeServer,
} from "./fake-provider-servers.js";
import { DB_URL, assertNoForeignClients, caller, register, setupTestEnv, type TestEnv } from "./helpers.js";
import pg from "pg";

type Guard = { blocked: Array<{ kind: string; host: string; port?: number }>; proxyPorts: Set<number> };
const guard = () => (globalThis as unknown as { __networkGuard: Guard }).__networkGuard;

let cf: FakeServer; let hf: FakeServer;
let env: TestEnv; let call: ReturnType<typeof caller>;
let A = "";
const ids: Record<string, string> = {};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const deps = (origin: string, over: Partial<HttpDeps> = {}): HttpDeps => ({
  fetch: (i, init) => globalThis.fetch(i, init), origin: () => origin, timeoutMs: 2000, maxResponseBytes: 5 * 1024 * 1024, ...over,
});
const CRED_CF = { apiKey: CF_TOKEN_OK, accountId: CF_ACCOUNT };
const input = (prompt: string, params: Record<string, unknown> = {}) => ({ modelId: "flux-1-schnell", prompt, params });

function engine(opts: Partial<ConstructorParameters<typeof GenerationEngine>[0]> = {}) {
  const ctx = env.app.dramaContext;
  return new GenerationEngine({
    db: ctx.db, providers: ctx.providers, storage: ctx.storage, importer: ctx.importer,
    leaseMs: 1500, pollMs: 10, backoffMs: [20, 40, 60], submitTimeoutMs: 800, attemptTimeoutMs: 3000, ...opts,
  });
}
const row = async (id: string) => (await env.pool.query("select * from generation_requests where id = $1", [id])).rows[0];
async function settle(id: string, e = engine(), ms = 10000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    try { await e.drain(); } catch (err) { if (!(err instanceof SimulatedCrash)) throw err; }
    const r = await row(id);
    if (["succeeded", "failed", "cancelled"].includes(r.status)) return r;
    await sleep(25);
  }
  throw new Error(`génération ${id} non terminée (${(await row(id)).status})`);
}
async function launch(tpl: string, model: string, s: string, extra: Record<string, unknown> = {}) {
  const r = await call(A, "POST", "/api/generations", { templateId: tpl, model, characterId: ids.char, inputs: { s }, idempotencyKey: randomUUID(), ...extra });
  if (![200, 201].includes(r.statusCode)) throw new Error(`${r.statusCode} ${r.body}`);
  return r.json().generation.id as string;
}
const costs = async (id: string) => (await env.pool.query(
  "select c.type, c.nature, c.amount::float as amount, c.currency, c.source, a.attempt_no from cost_records c left join generation_attempts a on a.id = c.attempt_id where c.request_id = $1 order by (c.type = 'actual'), a.attempt_no",
  [id])).rows;

beforeAll(async () => {
  guard().blocked.length = 0;
  cf = await startFakeCloudflare();
  hf = await startFakeHuggingFace();
  env = await setupTestEnv({
    GENERATION_RATE_LIMIT_PER_MIN: "100000", RATE_LIMIT_PER_MIN: "100000", REAL_PROVIDERS: "cloudflare,huggingface",
    PROVIDER_ENDPOINT_OVERRIDES: `cloudflare=${cf.url},huggingface=${hf.url}`, PROVIDER_TIMEOUT_MS: "3000",
  });
  call = caller(env.app);
  A = await register(env.app, "a@example.com");
  ids.char = (await call(A, "POST", "/api/characters", { name: "Yasmine", identityPrompt: "yeux verts" })).json().character.id;
  ids.tpl = (await call(A, "POST", "/api/prompts", {
    name: "Portrait", category: "portrait", body: "Portrait de {{character.name}}, {{character.identity_prompt}}. {{input.s}}",
    compatibleModels: ["cloudflare/flux-1-schnell", "huggingface/flux-1-schnell"],
  })).json().template.id;
});
afterAll(async () => {
  await env?.close(); await cf?.close(); await hf?.close();
});

// =============================================================== garde réseau

describe("garde réseau des tests (au niveau des sockets, pas déclarative)", () => {
  it("fetch vers un vrai hôte : refusé AVANT toute connexion, code ERR_NETWORK_GUARD", async () => {
    const before = guard().blocked.length;
    const err = await fetch("https://api.cloudflare.com/client/v4").then(() => null, (e: { cause?: { code?: string } }) => e);
    expect(err?.cause?.code).toBe("ERR_NETWORK_GUARD");
    expect(guard().blocked.slice(before)).toEqual([expect.objectContaining({ kind: "tcp", host: "api.cloudflare.com", port: 443 })]);
  });
  it("socket TCP brut vers une adresse IP publique, résolution DNS d'un nom externe : refusés", async () => {
    const tcp = await new Promise<string>((resolve) => {
      const s = net.connect(443, "1.1.1.1");
      s.on("connect", () => { s.destroy(); resolve("CONNECTÉ"); });
      s.on("error", (e: NodeJS.ErrnoException) => resolve(e.code ?? "?"));
    });
    expect(tcp).toBe("ERR_NETWORK_GUARD");
    await expect(dns.promises.lookup("router.huggingface.co")).rejects.toMatchObject({ code: "ERR_NETWORK_GUARD" });
  });
  it("le proxy local de l'environnement (qui relaie vers Internet) est bloqué ; les variables *_PROXY sont effacées", async () => {
    expect(process.env.HTTPS_PROXY ?? process.env.https_proxy ?? null).toBeNull();
    for (const port of guard().proxyPorts) {
      const e = await fetch(`http://127.0.0.1:${port}/`).then(() => null, (x: { cause?: { code?: string } }) => x);
      expect(e?.cause?.code).toBe("ERR_NETWORK_GUARD");
    }
  });
  it("un vrai adaptateur SANS faux serveur configuré ne peut joindre personne (vérification et génération refusées sur place)", async () => {
    const reg = createRegistry({ simulated: false, real: ["cloudflare", "huggingface"], timeoutMs: 2000 });
    const before = guard().blocked.length;
    const h = await reg.get("cloudflare")!.checkConnection(CRED_CF);
    expect(h).toMatchObject({ ok: false, error: { code: "network", outcome: "not_executed" } });
    const s = await reg.get("huggingface")!.submit({ apiKey: HF_TOKEN_OK }, input("chat"), "k");
    expect(s).toMatchObject({ state: "failed", error: { code: "network", outcome: "not_executed" } });
    expect(guard().blocked.slice(before).map((b) => b.host).sort()).toEqual(["api.cloudflare.com", "router.huggingface.co"]);
  });
  it("isolement de la base de test : une autre application connectée est détectée (cause des échecs croisés 4.4 bis)", async () => {
    const intrus = new pg.Client({ connectionString: DB_URL.replace("application_name=drama-vitest", "application_name=pile-e2e") });
    await intrus.connect();
    try { await expect(assertNoForeignClients(env.pool)).rejects.toThrow(/autre application/); }
    finally { await intrus.end(); }
    await expect(assertNoForeignClients(env.pool)).resolves.toBeUndefined();
  });
  it("la boucle locale reste permise (faux serveurs, PostgreSQL)", async () => {
    expect((await fetch(`${cf.url}/inconnu`)).status).toBe(404);
  });
});

// =============================================================== configuration

describe("activation des vrais fournisseurs", () => {
  const base = { DATABASE_URL: "x", STORAGE_DIR: "/tmp", WEB_ORIGIN: "http://localhost:5173" };
  it("par défaut, AUCUN vrai fournisseur n'existe (ni en développement ni en production)", () => {
    expect(loadConfig({ ...base }).realProviders).toEqual([]);
    expect(loadConfig({ ...base, NODE_ENV: "production" }).realProviders).toEqual([]);
    expect([...createRegistry({ simulated: false }).keys()]).toEqual([]);
  });
  it("les origines de remplacement sont refusées en production et hors boucle locale", () => {
    expect(() => loadConfig({ ...base, NODE_ENV: "production", PROVIDER_ENDPOINT_OVERRIDES: "cloudflare=http://127.0.0.1:4000" })).toThrow(/interdit en production/);
    expect(() => loadConfig({ ...base, PROVIDER_ENDPOINT_OVERRIDES: "cloudflare=https://evil.example.com:443" })).toThrow(/boucle locale/);
    expect(() => loadConfig({ ...base, REAL_PROVIDERS: "openai" })).toThrow(/REAL_PROVIDERS/);
  });
});

// =============================================================== manifestes : capacités et limites explicites

describe("capacités et limites déclarées explicitement", () => {
  const all = (): GenerationProvider[] => [...createRegistry({ simulated: true, real: ["cloudflare", "huggingface", "pixverse"] }).values()];
  it("chaque adaptateur déclare capacités, limites, hôtes contactés, conditions et notes (contrôle automatique)", () => {
    for (const p of all()) {
      expect(() => assertManifest(p.manifest)).not.toThrow();
      const m = p.manifest;
      expect(Object.keys(m.capabilities).sort()).toEqual(["async", "freeConnectionCheck", "progress", "referenceImages", "reportsActualCost"]);
      expect(Object.keys(m.limits).sort()).toEqual(["freeAllocation", "maxOutputsPerRequest", "maxPromptChars", "maxResultBytes", "minPollIntervalSec", "requestTimeoutSec", "requestsPerMinute"]);
    }
  });
  it("valeurs vérifiées dans la documentation : Cloudflare et Hugging Face", () => {
    const cfm = createCloudflareProvider(deps(cf.url)).manifest;
    expect(cfm).toMatchObject({
      auth: "account_and_key", supportsIdempotency: false, supportsCancel: false, network: { hosts: ["api.cloudflare.com"] },
      capabilities: { async: false, referenceImages: false, reportsActualCost: false, freeConnectionCheck: true },
      limits: { maxPromptChars: 2048, requestsPerMinute: 720, freeAllocation: expect.stringContaining("10 000 neurones") },
    });
    expect(cfm.models[0]!.pricing).toMatchObject({ currency: "USD", unit: "image", amount: 0.0006336 });
    const hfm = createHuggingFaceProvider(deps(hf.url)).manifest;
    expect(hfm).toMatchObject({ supportsIdempotency: false, network: { hosts: ["router.huggingface.co", "huggingface.co"] } });
    // Confirmé / hypothèse : séparés et sourcés pour chaque vrai fournisseur
    for (const m of [cfm, hfm]) {
      expect(m.evidence.confirmed.length).toBeGreaterThan(3);
      for (const c of m.evidence.confirmed) expect(c.source).toMatch(/^https:\/\//);
      expect(m.evidence.assumptions.length).toBeGreaterThan(0);
    }
    expect(cfm.evidence.assumptions.join(" ")).toMatch(/1024×1024/);
    expect(cfm.notes.join(" ")).not.toMatch(/1024×1024/); // une hypothèse n'est jamais présentée comme un fait
    expect(hfm.models[0]!.pricing).toBeNull(); // non publié : jamais inventé
  });
  it("un manifeste incomplet est refusé au démarrage", () => {
    const m = structuredClone(createCloudflareProvider(deps(cf.url)).manifest) as unknown as Record<string, Record<string, unknown>>;
    delete m.limits!.requestsPerMinute;
    expect(() => assertManifest(m as never)).toThrow(/limits.requestsPerMinute/);
  });
  it("l'API expose capacités et limites, jamais une valeur d'identifiant", async () => {
    const r = (await call(A, "GET", "/api/providers")).json();
    const c = r.adapters.find((a: { id: string }) => a.id === "cloudflare");
    expect(c).toMatchObject({ simulated: false, supportsIdempotency: false, credentialFields: [{ name: "accountId", secret: false }, { name: "apiKey", secret: true }] });
    expect(JSON.stringify(r)).not.toContain(CF_TOKEN_OK);
  });
});

// =============================================================== contrats HTTP : Cloudflare

describe("contrat Cloudflare Workers AI (faux serveur local)", () => {
  const p = () => createCloudflareProvider(deps(cf.url));
  it("vérification de la clé sans génération : jeton valide → ok ; jeton refusé → auth_invalid ; Account ID mal formé → refus sans appel", async () => {
    expect(await p().checkConnection(CRED_CF)).toEqual({ ok: true });
    expect(await p().checkConnection({ ...CRED_CF, apiKey: CF_TOKEN_BAD })).toMatchObject({ ok: false, error: { code: "auth_invalid", outcome: "not_executed" } });
    const n = cf.requests.length;
    expect(await p().checkConnection({ ...CRED_CF, accountId: "pas-un-id" })).toMatchObject({ ok: false, error: { code: "auth_invalid" } });
    expect(cf.requests.length).toBe(n);
    expect(cf.totalExecutions()).toBe(0);
  });
  it("génération : requête conforme à la doc (chemin, en-tête, corps) et vrai JPEG en retour", async () => {
    const r = await p().submit(CRED_CF, input("un chat", { steps: 6 }), "cle");
    expect(r.state).toBe("done");
    const f = (r as { files: Array<{ mime: string; bytes: Uint8Array }> }).files[0]!;
    expect(f.mime).toBe("image/jpeg");
    expect(Buffer.from(f.bytes).subarray(0, 3).toString("hex")).toBe("ffd8ff");
    const req = cf.requests.at(-1)!;
    expect(req).toMatchObject({ method: "POST", path: `/client/v4/accounts/${CF_ACCOUNT}/ai/run/@cf/black-forest-labs/flux-1-schnell`, auth: `Bearer ${CF_TOKEN_OK}`, body: { prompt: "un chat", steps: 6 } });
    expect(p().estimate(input("x", { steps: 6 }))).toEqual({ currency: "USD", amount: 0.0008448, unit: "image", quantity: 1 });
  });
  it("Lucid Origin : format vertical demandé = largeur / hauteur envoyées ; PNG reconnu ; estimation par tuiles", async () => {
    const r = await p().submit(CRED_CF, { modelId: "lucid-origin", prompt: "une serveuse", params: { aspect_ratio: "9:16" } }, "k");
    expect(r.state).toBe("done");
    expect((r as { files: Array<{ mime: string }> }).files[0]!.mime).toBe("image/png");
    expect(cf.requests.at(-1)).toMatchObject({ path: `/client/v4/accounts/${CF_ACCOUNT}/ai/run/@cf/leonardo/lucid-origin`, body: { prompt: "une serveuse", width: 576, height: 1024 } });
    // Sans format : vertical par défaut. 576×1024 = 2 × 2 tuiles → 4 × 0,007 + 25 × 0,000132.
    expect(p().estimate({ modelId: "lucid-origin", prompt: "x", params: {} })).toEqual({ currency: "USD", amount: 0.0313, unit: "image", quantity: 1 });
    const n = cf.requests.length;
    expect(await p().submit(CRED_CF, { modelId: "lucid-origin", prompt: "x", params: { aspect_ratio: "21:9" } }, "k")).toMatchObject({ state: "failed", error: { code: "invalid_params", outcome: "not_executed" } });
    expect(cf.requests.length).toBe(n);
  });
  it("FLUX.1 schnell : un format non carré est refusé avant envoi (jamais ignoré en silence)", async () => {
    const n = cf.requests.length;
    expect(await p().submit(CRED_CF, input("x", { aspect_ratio: "9:16" }), "k")).toMatchObject({ state: "failed", error: { code: "invalid_params", outcome: "not_executed" } });
    expect(cf.requests.length).toBe(n);
    expect((await p().submit(CRED_CF, input("carré", { aspect_ratio: "1:1" }), "k")).state).toBe("done");
  });
  it("demande invalide refusée AVANT tout envoi (prompt trop long, étapes hors limites, autre modèle)", async () => {
    const n = cf.requests.length;
    for (const i of [input("x".repeat(2049)), input("ok", { steps: 9 }), { ...input("ok"), modelId: "autre" }]) {
      expect(await p().submit(CRED_CF, i, "k")).toMatchObject({ state: "failed", error: { code: "invalid_params", outcome: "not_executed" } });
    }
    expect(cf.requests.length).toBe(n);
  });
  const table: Array<[string, string, boolean, string]> = [
    // prompt, code attendu, nouvel essai possible, exécution
    ["#quota", "quota_exhausted", false, "not_executed"],
    ["#busy", "rate_limited", true, "not_executed"],
    ["#e400", "invalid_params", false, "not_executed"],
    ["#e500", "provider_5xx", true, "unknown"],
    ["#e408", "timeout", true, "unknown"],
    ["#hangup", "network", true, "unknown"],
    ["#slow:3000", "timeout", true, "unknown"],
    ["#noimage", "incomplete_result", true, "executed"],
    ["#badb64", "invalid_result", true, "executed"],
    ["#huge", "invalid_result", true, "executed"],
    ["#html", "invalid_result", true, "executed"],
  ];
  for (const [prompt, code, retryable, outcome] of table) {
    it(`${prompt} → ${code} (${outcome})`, async () => {
      const r = await createCloudflareProvider(deps(cf.url, { timeoutMs: 1000 })).submit(CRED_CF, input(`contrat ${prompt}`), "k");
      expect(r).toMatchObject({ state: "failed", error: { code, retryable, outcome } });
      // Le message est un texte fixe du studio : jamais le corps du fournisseur, jamais le jeton.
      expect(JSON.stringify(r)).not.toMatch(/erreur simulée|maintenance|cfok_/);
    });
  }
  it("jeton refusé à la génération → auth_invalid, rien d'exécuté", async () => {
    const r = await p().submit({ ...CRED_CF, apiKey: CF_TOKEN_BAD }, input("refus"), "k");
    expect(r).toMatchObject({ state: "failed", error: { code: "auth_invalid", outcome: "not_executed" } });
    expect(cf.executions.get("refus")).toBeUndefined();
  });
});

// =============================================================== contrats HTTP : Hugging Face

describe("contrat Hugging Face (faux serveur local)", () => {
  const p = () => createHuggingFaceProvider(deps(hf.url, { timeoutMs: 1000 }));
  it("vérification (whoami) et génération conformes à la route OFFICIELLE (routeur → Nscale) ; image en base64", async () => {
    expect(await p().checkConnection({ apiKey: HF_TOKEN_OK })).toEqual({ ok: true });
    expect(await p().checkConnection({ apiKey: HF_TOKEN_BAD })).toMatchObject({ ok: false, error: { code: "auth_invalid" } });
    const r = await p().submit({ apiKey: HF_TOKEN_OK }, input("hf chat"), "k");
    expect(r).toMatchObject({ state: "done", files: [{ mime: "image/jpeg" }] });
    expect(hf.requests.at(-1)).toMatchObject({ path: "/nscale/v1/images/generations", auth: `Bearer ${HF_TOKEN_OK}`,
      body: { model: "black-forest-labs/FLUX.1-schnell", prompt: "hf chat", response_format: "b64_json" } });
    // l'ancienne route (hf-inference), invalide pour ce modèle, n'est plus jamais appelée
    expect(hf.requests.some((q) => q.path.includes("hf-inference"))).toBe(false);
    expect(p().estimate()).toBeNull();
  });
  for (const [prompt, code, outcome] of [["#e402", "insufficient_credits", "not_executed"], ["#e500", "provider_5xx", "unknown"], ["#json", "incomplete_result", "executed"],
    ["#empty", "incomplete_result", "executed"], ["#notimage", "done", ""], ["#html", "invalid_result", "executed"], ["#hangup", "network", "unknown"], ["#slow:3000", "timeout", "unknown"]] as const) {
    if (code === "done") {
      it("#notimage → le fichier est rendu tel quel ; c'est le circuit Asset Vault qui le refuse (vrai format vérifié)", async () => {
        expect(await p().submit({ apiKey: HF_TOKEN_OK }, input("hf #notimage"), "k")).toMatchObject({ state: "done" });
      });
      continue;
    }
    it(`${prompt} → ${code} (${outcome})`, async () => {
      expect(await p().submit({ apiKey: HF_TOKEN_OK }, input(`hf ${prompt}`), "k")).toMatchObject({ state: "failed", error: { code, outcome } });
    });
  }
});

// =============================================================== bout en bout : moteur + Asset Vault

describe("moteur + vrais adaptateurs (faux serveurs) : même circuit Asset Vault, coûts réels séparés", () => {
  it("enregistrement des identifiants Cloudflare (2 champs vérifiés, chiffrés ensemble, jamais renvoyés)", async () => {
    const bad = await call(A, "POST", "/api/provider-accounts", { adapterId: "cloudflare", apiKey: CF_TOKEN_OK });
    expect(bad.statusCode).toBe(400);
    expect(bad.json()).toMatchObject({ error: "credential_field_missing" });
    const badFmt = await call(A, "POST", "/api/provider-accounts", { adapterId: "cloudflare", apiKey: CF_TOKEN_OK, accountId: "zzzzzzzz" });
    expect(badFmt.json()).toMatchObject({ error: "credential_field_format" });
    expect(badFmt.body).not.toContain("zzzzzzzz");
    const ok = await call(A, "POST", "/api/provider-accounts", { adapterId: "cloudflare", apiKey: CF_TOKEN_OK, accountId: CF_ACCOUNT });
    expect(ok.statusCode).toBe(201);
    expect(ok.json().account.status).toBe("active");
    expect(ok.body).not.toContain(CF_TOKEN_OK);
    expect(ok.body).not.toContain(CF_ACCOUNT);
    const raw = (await env.pool.query("select ciphertext from provider_credentials where last4 = $1", [CF_TOKEN_OK.slice(-4)])).rows[0];
    expect(raw.ciphertext.toString("latin1")).not.toContain(CF_ACCOUNT);
    expect((await call(A, "POST", "/api/provider-accounts", { adapterId: "huggingface", apiKey: HF_TOKEN_OK })).json().account.status).toBe("active");
  });

  it("critère 12 (simulé) : image Cloudflare → Asset Vault par le MÊME circuit que l'import, coût RÉEL en USD", async () => {
    const before = importStats.byOrigin.get("generation:cloudflare") ?? 0;
    const id = await launch(ids.tpl, "cloudflare/flux-1-schnell", "au marché");
    const g = (await call(A, "GET", `/api/generations/${id}`)).json().generation;
    expect(g).toMatchObject({ simulated: false, estimated: { amount: 0.0006336, currency: "USD", nature: "real" } });
    expect((await settle(id)).status).toBe("succeeded");
    expect(importStats.byOrigin.get("generation:cloudflare")).toBe(before + 1);
    const d = (await call(A, "GET", `/api/generations/${id}`)).json().generation;
    const asset = (await env.pool.query("select a.source_provider, a.validation_status, v.format, v.mime_type, v.width from assets a join asset_versions v on v.asset_id = a.id where a.id = $1", [d.results[0].assetId])).rows[0];
    expect(asset).toEqual({ source_provider: "cloudflare/flux-1-schnell", validation_status: "draft", format: "jpg", mime_type: "image/jpeg", width: 32 });
    expect(await costs(id)).toEqual([
      { type: "estimated", nature: "real", amount: 0.0006336, currency: "USD", source: "published", attempt_no: null },
      { type: "actual", nature: "real", amount: 0.0006336, currency: "USD", source: "published", attempt_no: 1 },
    ]);
    expect(cf.executions.get("Portrait de Yasmine, yeux verts. au marché")).toBe(1);
  });

  it("critère 13 (simulé) : même prompt, même personnage, AUTRE fournisseur → résultat ; prix non communiqué jamais inventé", async () => {
    const id = await launch(ids.tpl, "huggingface/flux-1-schnell", "au marché", { confirmBudgetOverride: true });
    expect((await settle(id)).status).toBe("succeeded");
    const d = (await call(A, "GET", `/api/generations/${id}`)).json().generation;
    expect(d.prompt).toBe("Portrait de Yasmine, yeux verts. au marché");
    expect(d.results[0]).toMatchObject({ mimeType: "image/jpeg" });
    expect((await costs(id)).map((c) => `${c.type}:${c.amount}:${c.source}`)).toEqual(["estimated:null:unknown", "actual:null:unknown"]);
  });

  it("le même fichier importé à la main est reconnu comme doublon du résultat généré (un seul stockage, un seul circuit)", async () => {
    const [res] = (await env.pool.query("select a.id, v.storage_key from generation_results r join assets a on a.id = r.asset_id join asset_versions v on v.id = r.asset_version_id where a.source_provider = 'cloudflare/flux-1-schnell' limit 1")).rows;
    const bytes = await (await import("node:fs/promises")).readFile(`${env.storageDir}/${res.storage_key}`);
    const boundary = "----ds4";
    const payload = Buffer.concat([Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="x.jpg"\r\n\r\n`), bytes, Buffer.from(`\r\n--${boundary}--\r\n`)]);
    const up = await env.app.inject({ method: "POST", url: "/api/assets", payload, headers: { cookie: A, "content-type": `multipart/form-data; boundary=${boundary}` } });
    expect(up.json()).toMatchObject({ duplicate: true, asset: { id: res.id } });
    expect(importStats.byOrigin.get("upload")).toBeGreaterThanOrEqual(1);
  });

  it("coûts : un budget réel en EUR n'additionne jamais des USD (confirmation exigée) ; un budget simulé ignore tout coût réel", async () => {
    await call(A, "POST", "/api/budgets", { scope: "user", period: "month", nature: "simulated", limitAmount: 0.01 });
    const eur = (await call(A, "POST", "/api/budgets", { scope: "user", period: "month", nature: "real", limitAmount: 5 })).json().budget;
    expect(eur).toMatchObject({ currency: "EUR", spent: 0 }); // les dépenses en USD ne sont pas comptées en euros
    const est = (await call(A, "POST", "/api/generations/estimate", { templateId: ids.tpl, model: "cloudflare/flux-1-schnell", characterId: ids.char, inputs: { s: "x" } })).json();
    expect(est.budgets).toEqual([expect.objectContaining({ nature: "real", currency: "EUR", currencyMismatch: true, exceeded: true })]);
    expect(est.message).toContain("aucune conversion");
    await call(A, "POST", `/api/budgets/${eur.id}/archive`, {});
    const usd = (await call(A, "POST", "/api/budgets", { scope: "user", period: "month", nature: "real", currency: "USD", limitAmount: 1 })).json().budget;
    expect(usd).toMatchObject({ currency: "USD", spent: 0.0006336 });
    const sum = (await call(A, "GET", "/api/costs/summary")).json().items as Array<{ nature: string; currency: string; actual: number }>;
    expect(sum.find((s) => s.nature === "real" && s.currency === "USD")!.actual).toBe(0.0006336);
    expect(sum.find((s) => s.nature === "simulated" && s.currency === "EUR")!.actual).toBe(0);
    await call(A, "POST", `/api/budgets/${usd.id}/archive`, {});
  });
});

// =============================================================== résultat inconnu

describe("fournisseur sans idempotence : « résultat inconnu », jamais de renvoi automatique", () => {
  const P = (s: string) => `Portrait de Yasmine, yeux verts. ${s}`;
  it("connexion coupée après réception : 1 exécution chez le fournisseur, statut « résultat inconnu », aucun nouvel essai", async () => {
    const id = await launch(ids.tpl, "cloudflare/flux-1-schnell", "#hangup coupe");
    const r = await settle(id);
    expect(r).toMatchObject({ status: "failed", last_error_code: "unknown_outcome", outcome_unknown: true, unknown_resolution: null });
    for (let i = 0; i < 3; i++) { await engine().drain(); await sleep(30); }
    expect(cf.executions.get(P("#hangup coupe"))).toBe(1);
    expect(r.attempt_count).toBe(1);
    // relance ordinaire interdite tant que ce n'est pas tranché
    expect((await call(A, "POST", `/api/generations/${id}/retry`, {})).json()).toMatchObject({ error: "unknown_outcome_unresolved" });
    // son coût reste engagé dans les budgets (il a peut-être été facturé)
    const sum = (await call(A, "GET", "/api/costs/summary")).json().items.find((s: { nature: string; currency: string }) => s.nature === "real" && s.currency === "USD");
    expect(sum.unresolvedUnknown).toBeGreaterThanOrEqual(1);
    ids.unknown1 = id;
  });
  it("délai de soumission dépassé (réponse trop lente) → résultat inconnu, 1 seule exécution", async () => {
    const id = await launch(ids.tpl, "cloudflare/flux-1-schnell", "#slow:1500 lent");
    const r = await settle(id, engine({ submitTimeoutMs: 400 }));
    expect(r).toMatchObject({ status: "failed", outcome_unknown: true });
    await sleep(1300);
    expect(cf.executions.get(P("#slow:1500 lent"))).toBe(1);
  });
  it("erreur 5xx (issue ambiguë) → résultat inconnu, pas de nouvel essai automatique", async () => {
    const id = await launch(ids.tpl, "huggingface/flux-1-schnell", "#e500 panne", { confirmBudgetOverride: true });
    expect(await settle(id)).toMatchObject({ status: "failed", outcome_unknown: true });
    expect(hf.executions.get(P("#e500 panne"))).toBe(1);
  });
  it("refus certain AVANT exécution (capacité 3040) → nouvel essai automatique sans risque, puis succès", async () => {
    const id = await launch(ids.tpl, "cloudflare/flux-1-schnell", "#busy:2 attente");
    const r = await settle(id);
    expect(r).toMatchObject({ status: "succeeded", attempt_count: 3, outcome_unknown: false });
    expect(cf.executions.get(P("#busy:2 attente"))).toBe(1);
  });
  it("quota gratuit épuisé (3036) → échec définitif, rien exécuté, aucun coût", async () => {
    const id = await launch(ids.tpl, "cloudflare/flux-1-schnell", "#quota fin");
    expect(await settle(id)).toMatchObject({ status: "failed", last_error_code: "quota_exhausted", outcome_unknown: false });
    expect((await costs(id)).filter((c) => c.type === "actual")).toEqual([]);
  });
  it("exécutée mais résultat inutilisable (pas une image) → nouvel essai assumé, coût PRÉSUMÉ pour chaque exécution", async () => {
    const id = await launch(ids.tpl, "cloudflare/flux-1-schnell", "#notimage casse");
    const r = await settle(id);
    expect(r).toMatchObject({ status: "failed", last_error_code: "invalid_result", outcome_unknown: false, attempt_count: 3 });
    expect(cf.executions.get(P("#notimage casse"))).toBe(3);
    expect((await costs(id)).filter((c) => c.type === "actual").map((c) => `${c.attempt_no}:${c.source}:${c.amount}`))
      .toEqual(["1:presumed:0.0006336", "2:presumed:0.0006336", "3:presumed:0.0006336"]);
  });
  it("arrêt brutal APRÈS l'envoi : à la reprise, aucun renvoi → résultat inconnu ; arrêt AVANT l'envoi : envoi normal", async () => {
    const crashAfter = (point: FaultPoint) => engine({ fault: (p, req) => { if (p === point && req.renderedPrompt.includes("crash-")) throw new SimulatedCrash(p); } });
    const id1 = await launch(ids.tpl, "cloudflare/flux-1-schnell", "crash-apres");
    await crashAfter("after_submit").drain().catch(() => undefined);
    expect((await row(id1)).status).toBe("preparing");
    await env.pool.query("update generation_requests set lease_expires_at = now() - interval '1 second' where id = $1", [id1]);
    expect(await settle(id1)).toMatchObject({ status: "failed", outcome_unknown: true });
    expect(cf.executions.get(P("crash-apres"))).toBe(1);

    const id2 = await launch(ids.tpl, "cloudflare/flux-1-schnell", "crash-avant");
    await crashAfter("after_attempt_created").drain().catch(() => undefined);
    expect((await env.pool.query("select submit_tries from generation_attempts where request_id = $1", [id2])).rows[0].submit_tries).toBe(0);
    await env.pool.query("update generation_requests set lease_expires_at = now() - interval '1 second' where id = $1", [id2]);
    expect(await settle(id2)).toMatchObject({ status: "succeeded", outcome_unknown: false });
    expect(cf.executions.get(P("crash-avant"))).toBe(1);
  });

  it("résolution « rien n'a été exécuté » : aucun coût, puis relance ordinaire possible", async () => {
    const id = ids.unknown1!;
    const r = await call(A, "POST", `/api/generations/${id}/resolve-unknown`, { decision: "not_executed" });
    expect(r.json().generation).toMatchObject({ status: "failed", outcomeUnknown: true, unknownResolution: "not_executed" });
    expect((await costs(id)).filter((c) => c.type === "actual")).toEqual([]);
    expect((await call(A, "POST", `/api/generations/${id}/resolve-unknown`, { decision: "executed" })).json()).toMatchObject({ error: "already_resolved" });
    expect((await call(A, "POST", `/api/generations/${id}/retry`, {})).statusCode).toBe(200);
    const ev = (await env.pool.query("select reason from generation_events where request_id = $1", [id])).rows.map((e) => e.reason);
    expect(ev).toContain("résultat inconnu tranché : rien n'a été exécuté (déclaré par l'utilisateur)");
  });
  it("résolution « exécutée » : coût CONFIRMÉ pour la tentative en cause, aucune relance", async () => {
    const id = await launch(ids.tpl, "cloudflare/flux-1-schnell", "#hangup confirme");
    await settle(id);
    await call(A, "POST", `/api/generations/${id}/resolve-unknown`, { decision: "executed" });
    expect((await costs(id)).filter((c) => c.type === "actual").map((c) => `${c.attempt_no}:${c.source}`)).toEqual(["1:confirmed"]);
    expect((await row(id)).status).toBe("failed");
  });
  it("résolution « relancer » : acceptation explicite du risque exigée ; coût présumé compté ; nouvelle tentative, nouvelle clé", async () => {
    const id2 = await launch(ids.tpl, "cloudflare/flux-1-schnell", "#hangup relance");
    await settle(id2);
    expect((await call(A, "POST", `/api/generations/${id2}/resolve-unknown`, { decision: "resubmit" })).statusCode).toBe(400);
    const r = await call(A, "POST", `/api/generations/${id2}/resolve-unknown`, { decision: "resubmit", acknowledgeDuplicateRisk: true });
    expect(r.json().generation).toMatchObject({ status: "queued", unknownResolution: "resubmitted" });
    await settle(id2);
    expect(cf.executions.get(P("#hangup relance"))).toBe(2); // le doublon possible est assumé et tracé
    expect((await costs(id2)).filter((c) => c.type === "actual").map((c) => `${c.attempt_no}:${c.source}`)).toEqual(["1:presumed"]);
    const keys = (await env.pool.query("select submit_key from generation_attempts where request_id = $1 order by attempt_no", [id2])).rows.map((x) => x.submit_key);
    expect(new Set(keys).size).toBe(keys.length);
  });
});

// =============================================================== intégrité des fiches

describe("les générations ne modifient JAMAIS personnages, références validées ni versions approuvées", () => {
  it("instantané complet avant / après une série de générations (réussies, échouées, inconnues)", async () => {
    // Fiche avec une référence VALIDÉE (image importée à la main), et une version de prompt validée.
    const img = realImage("ref-validee", "png");
    const boundary = "----ds5";
    const payload = Buffer.concat([Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="ref.png"\r\n\r\n`), img, Buffer.from(`\r\n--${boundary}--\r\n`)]);
    const asset = (await env.app.inject({ method: "POST", url: "/api/assets", payload, headers: { cookie: A, "content-type": `multipart/form-data; boundary=${boundary}` } })).json().asset.id;
    const ref = (await call(A, "POST", `/api/characters/${ids.char}/references`, { kind: "front", assetId: asset })).json();
    const v = await call(A, "POST", `/api/references/${ref.reference.id}/versions/${ref.version.id}/validate`);
    expect(v.json().version.status).toBe("validated");
    const snap = async () => {
      const q = async (sql: string) => JSON.stringify((await env.pool.query(sql)).rows);
      return [
        await q("select * from characters order by id"),
        await q("select * from character_revisions order by id"),
        await q("select * from character_references order by id"),
        await q("select * from character_reference_versions order by id"),
        await q("select * from environment_references order by id"),
        await q("select * from prompt_template_versions order by id"),
        await q("select id, version, sha256, storage_key from asset_versions where asset_id not in (select asset_id from generation_results) order by id"),
        await q("select id, name, validation_status, archived_at from assets where id not in (select asset_id from generation_results) order by id"),
      ];
    };
    const before = await snap();
    for (const s of ["fiche-1", "#hangup fiche-2", "#notimage fiche-3"]) await settle(await launch(ids.tpl, "cloudflare/flux-1-schnell", s));
    await settle(await launch(ids.tpl, "huggingface/flux-1-schnell", "fiche-4", { confirmBudgetOverride: true }));
    expect(await snap()).toEqual(before);
    const fresh = (await env.pool.query("select distinct a.validation_status from generation_results r join assets a on a.id = r.asset_id")).rows;
    expect(fresh).toEqual([{ validation_status: "draft" }]); // un résultat n'est jamais une référence validée d'office
  });
});

// =============================================================== séparation stricte des coûts (4.4 bis)

describe("coûts présumés, simulés et réels strictement séparés (y compris fichier invalide)", () => {
  type Line = { nature: string; currency: string; actual: number; presumed: number };
  const summary = async () => (await call(A, "GET", "/api/costs/summary")).json().items as Line[];
  const line = (l: Line[], nature: string, currency: string) => l.find((x) => x.nature === nature && x.currency === currency) ?? { actual: 0, presumed: 0 };
  const round = (n: number) => Math.round(n * 1e9) / 1e9;

  it("fichier invalide réel (Cloudflare) et simulé (simulateur) : coûts présumés chacun dans SA nature, jamais dans « constaté », aucun asset", async () => {
    const acc = await call(A, "POST", "/api/provider-accounts", { adapterId: "simulated-image", apiKey: "fake_ok_separation-123456" });
    expect(acc.json().account?.status, acc.body).toBe("active");
    const simTpl = (await call(A, "POST", "/api/prompts", { name: "Sim", category: "portrait", body: "Sim {{input.s}}", compatibleModels: ["simulated-image/image-free"] })).json().template.id;
    const real = await call(A, "POST", "/api/budgets", { scope: "user", period: "total", nature: "real", currency: "USD", limitAmount: 10 });
    const sim = await call(A, "POST", "/api/budgets", { scope: "user", period: "total", nature: "simulated", limitAmount: 10 });
    const before = await summary();

    const r1 = await launch(ids.tpl, "cloudflare/flux-1-schnell", "#notimage separation");
    expect(await settle(r1)).toMatchObject({ status: "failed", last_error_code: "invalid_result" });
    const r2 = await launch(simTpl, "simulated-image/image-free", "[[corrupt]] separation", { confirmBudgetOverride: true });
    expect(await settle(r2)).toMatchObject({ status: "failed", last_error_code: "invalid_result" });

    const after = await summary();
    // Réel USD : constaté INCHANGÉ ; présumé +3 exécutions × 0,0006336 $
    expect(round(line(after, "real", "USD").actual)).toBe(round(line(before, "real", "USD").actual));
    expect(round(line(after, "real", "USD").presumed - line(before, "real", "USD").presumed)).toBe(round(3 * 0.0006336));
    // Simulé EUR : constaté INCHANGÉ ; présumé +3 × 0,04 € simulés
    expect(round(line(after, "simulated", "EUR").actual)).toBe(round(line(before, "simulated", "EUR").actual));
    expect(round(line(after, "simulated", "EUR").presumed - line(before, "simulated", "EUR").presumed)).toBe(round(3 * 0.04));
    // Aucune fuite croisée : rien de réel dans une ligne simulée et inversement, aucun euro réel créé
    expect(round(line(after, "real", "EUR").presumed)).toBe(round(line(before, "real", "EUR").presumed));
    // Lignes de coût : nature de la demande, source « présumé », aucun asset, aucun résultat
    const rows = (await env.pool.query(`select request_id = $1 as is_real, nature, currency, source, count(*)::int as n from cost_records
      where request_id in ($1, $2) and type = 'actual' group by 1, 2, 3, 4 order by 1`, [r1, r2])).rows;
    expect(rows).toEqual([
      { is_real: false, nature: "simulated", currency: "EUR", source: "presumed", n: 3 },
      { is_real: true, nature: "real", currency: "USD", source: "presumed", n: 3 },
    ]);
    expect((await env.pool.query("select count(*)::int as n from generation_results where request_id in ($1, $2)", [r1, r2])).rows[0].n).toBe(0);
    expect((await env.pool.query("select count(*)::int as n from assets where generation_params->>'generationId' in ($1, $2)", [r1, r2])).rows[0].n).toBe(0);

    // Budgets : présumé affiché À PART du dépensé, dans le budget de SA nature seulement
    const bs = (await call(A, "GET", "/api/budgets")).json().items as Array<{ id: string; nature: string; spent: number; presumed: number }>;
    const rb = bs.find((b) => b.id === real.json().budget.id)!;
    const sb = bs.find((b) => b.id === sim.json().budget.id)!;
    expect(round(rb.presumed)).toBe(round(line(after, "real", "USD").presumed));
    expect(round(rb.spent)).toBe(round(line(after, "real", "USD").actual));
    expect(round(sb.presumed)).toBe(round(line(after, "simulated", "EUR").presumed));
    expect(round(sb.spent)).toBe(round(line(after, "simulated", "EUR").actual));
    await call(A, "POST", `/api/budgets/${rb.id}/archive`, {});
    await call(A, "POST", `/api/budgets/${sb.id}/archive`, {});
  });

  it("la base refuse un coût présumé SIMULÉ rattaché à une demande RÉELLE (et inversement)", async () => {
    const [r] = (await env.pool.query(`select r.id, r.owner_id, a.id as attempt from generation_requests r join generation_attempts a on a.request_id = r.id
      where r.cost_nature = 'real' and not exists (select 1 from cost_records c where c.attempt_id = a.id) limit 1`)).rows;
    await expect(env.pool.query(
      "insert into cost_records (owner_id, request_id, attempt_id, adapter_id, model_id, type, nature, amount, source) values ($1, $2, $3, 'x', 'y', 'actual', 'simulated', 1, 'presumed')",
      [r.owner_id, r.id, r.attempt])).rejects.toMatchObject({ code: "23503", constraint: "cost_records_same_nature_fk" });
  });
});

describe("bilan réseau de ce fichier", () => {
  it("la base refuse un coût dont la nature diffère de celle de sa demande", async () => {
    const [r] = (await env.pool.query(`select r.id, r.owner_id, a.id as attempt from generation_requests r join generation_attempts a on a.request_id = r.id
      where r.cost_nature = 'real' and not exists (select 1 from cost_records c where c.attempt_id = a.id) limit 1`)).rows;
    await expect(env.pool.query(
      "insert into cost_records (owner_id, request_id, attempt_id, adapter_id, model_id, type, nature, amount, source) values ($1, $2, $3, 'x', 'y', 'actual', 'simulated', 1, 'published')",
      [r.owner_id, r.id, r.attempt])).rejects.toMatchObject({ code: "23503", constraint: "cost_records_same_nature_fk" });
  });

  it("seules les tentatives VOLONTAIRES des tests de la garde ont été bloquées (aucune autre sortie tentée)", () => {
    const hosts = guard().blocked.map((b) => b.host);
    expect(new Set(hosts)).toEqual(new Set(["api.cloudflare.com", "1.1.1.1", "router.huggingface.co", ...[...guard().proxyPorts].map(() => "127.0.0.1")]));
  });
});
