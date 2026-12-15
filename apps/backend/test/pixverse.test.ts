/**
 * Phase 4.5 — adaptateur PixVerse (vidéo) exécuté UNIQUEMENT contre un faux serveur local (garde réseau active).
 * Aucune clé réelle, aucun appel réel, aucun crédit. Couvre : texte → vidéo et image → vidéo, formats 9:16 / 16:9 / 1:1,
 * durées, résolutions, statuts, erreurs, tâches longues et reprises, circuit Asset Vault, préservation des références.
 */
import { createHash, randomUUID } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { readFile, readdir, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { assertManifest, createPixverseProvider, type HttpDeps } from "@drama/providers";
import { GenerationEngine, SimulatedCrash, type FaultPoint } from "../src/lib/engine.js";
import { PV_KEY_BAD, PV_KEY_OK, realImage, startFakePixverse, type FakePixverse } from "./fake-provider-servers.js";
import { caller, register, setupTestEnv, type TestEnv } from "./helpers.js";

type Guard = { blocked: Array<{ kind: string; host: string }> };
const guard = () => (globalThis as unknown as { __networkGuard: Guard }).__networkGuard;

let pv: FakePixverse; let env: TestEnv; let call: ReturnType<typeof caller>;
let A = "";
const ids: Record<string, string> = {};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const MODEL = "pixverse/v6";
const DL = mkdtempSync(join(tmpdir(), "pv-dl-"));
const deps = (over: Partial<HttpDeps> = {}): HttpDeps & { minPollIntervalSec: number } => ({
  fetch: (i, init) => globalThis.fetch(i, init), origin: () => pv.url, timeoutMs: 2000, maxResponseBytes: 50 * 1024 * 1024, minPollIntervalSec: 0, downloadDir: DL, ...over,
});
const CRED = { apiKey: PV_KEY_OK };
const vin = (prompt: string, params: Record<string, unknown> = {}, refs?: Array<{ mime: string; bytes: Uint8Array }>) =>
  ({ modelId: "v6", prompt, params, ...(refs ? { referenceImages: refs } : {}) });

function engine(opts: Partial<ConstructorParameters<typeof GenerationEngine>[0]> = {}) {
  const ctx = env.app.dramaContext;
  return new GenerationEngine({
    db: ctx.db, providers: ctx.providers, storage: ctx.storage, importer: ctx.importer,
    leaseMs: 3000, pollMs: 10, backoffMs: [20, 40, 60], submitTimeoutMs: 2500, attemptTimeoutMs: 8000, ...opts,
  });
}
const row = async (id: string) => (await env.pool.query("select * from generation_requests where id = $1", [id])).rows[0];
async function settle(id: string, e = engine(), ms = 20000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    try { await e.drain(); } catch (err) { if (!(err instanceof SimulatedCrash)) throw err; }
    const r = await row(id);
    if (["succeeded", "failed", "cancelled"].includes(r.status)) return r;
    await sleep(20);
  }
  throw new Error(`génération ${id} non terminée (${(await row(id)).status})`);
}
async function launch(s: string, video: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) {
  const r = await call(A, "POST", "/api/generations", { templateId: ids.tpl, model: MODEL, characterId: ids.char, inputs: { s }, video, idempotencyKey: randomUUID(), ...extra });
  if (![200, 201].includes(r.statusCode)) throw new Error(`${r.statusCode} ${r.body}`);
  return r.json().generation.id as string;
}
const P = (s: string) => `Plan de Yasmine, yeux verts. ${s}`;
const resultVersion = async (id: string) => (await env.pool.query(`select v.width, v.height, v.duration_ms, v.format, v.mime_type, a.validation_status, a.source_provider
  from generation_results r join asset_versions v on v.id = r.asset_version_id join assets a on a.id = r.asset_id where r.request_id = $1`, [id])).rows[0];
const costs = async (id: string) => (await env.pool.query(
  "select c.type, c.nature, c.amount::float as amount, c.currency, c.source from cost_records c where c.request_id = $1 order by (c.type = 'actual'), c.created_at", [id])).rows;
const refunds = async (id: string) => (await env.pool.query(
  "select f.status, f.amount::float as amount, f.source, f.currency from refund_records f where f.request_id = $1 order by f.seq", [id])).rows;

beforeAll(async () => {
  guard().blocked.length = 0;
  pv = await startFakePixverse();
  env = await setupTestEnv({
    GENERATION_RATE_LIMIT_PER_MIN: "100000", RATE_LIMIT_PER_MIN: "100000", REAL_PROVIDERS: "pixverse",
    PROVIDER_ENDPOINT_OVERRIDES: `pixverse=${pv.url}`, PROVIDER_TIMEOUT_MS: "2000", PROVIDER_MIN_POLL_SEC: "0",
  });
  call = caller(env.app);
  A = await register(env.app, "a@example.com");
  ids.char = (await call(A, "POST", "/api/characters", { name: "Yasmine", identityPrompt: "yeux verts" })).json().character.id;
  ids.tpl = (await call(A, "POST", "/api/prompts", {
    name: "Plan vidéo", category: "walk", body: "Plan de {{character.name}}, {{character.identity_prompt}}. {{input.s}}", compatibleModels: [MODEL, "simulated-media/video-free"],
  })).json().template.id;
});
afterAll(async () => { await env?.close(); await pv?.close(); });

// =============================================================== contrat HTTP (adaptateur seul)

describe("contrat PixVerse (faux serveur local)", () => {
  const p = () => createPixverseProvider(deps());
  it("manifeste : vidéo asynchrone, sans idempotence, options normalisées, faits sourcés et hypothèses séparés", () => {
    const m = createPixverseProvider(deps({ minPollIntervalSec: undefined } as never)).manifest;
    expect(() => assertManifest(m)).not.toThrow();
    expect(m).toMatchObject({ id: "pixverse", kinds: ["video"], supportsIdempotency: false, supportsCancel: false, capabilities: { async: true, referenceImages: true, reportsActualCost: true } });
    expect(m.limits.minPollIntervalSec).toBe(3); // « interroger toutes les 3–5 s » (doc)
    expect(m.models[0]!.video).toMatchObject({ textToVideo: true, imageToVideo: true, defaultAspectRatio: "9:16", resolutions: ["360p", "540p", "720p", "1080p"] });
    expect(m.models[0]!.video!.aspectRatios).toEqual(expect.arrayContaining(["9:16", "16:9", "1:1"]));
    expect(m.models[0]!.video!.durationsSec).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15]);
    expect(m.evidence.confirmed.some((c) => /PAS une clé d'idempotence/.test(c.fact))).toBe(true);
    expect(m.evidence.assumptions.some((a) => /pixverse\.ai/.test(a))).toBe(true);
  });
  it("vérification de la clé par le solde (lecture seule) ; un Ai-trace-id NEUF par requête", async () => {
    const before = pv.traceIds.length;
    expect(await p().checkConnection(CRED)).toEqual({ ok: true });
    expect(await p().checkConnection({ apiKey: PV_KEY_BAD })).toMatchObject({ ok: false, error: { code: "auth_invalid", outcome: "not_executed" } });
    expect(pv.requests.at(-1)!.path).toBe("/openapi/v2/account/balance");
    const t = pv.traceIds.slice(before);
    expect(new Set(t).size).toBe(t.length);
    expect(pv.tasks.size).toBe(0);
  });
  it("texte → vidéo : corps conforme (modèle, durée, qualité, format) ; coût annoncé = crédits ÷ 200", async () => {
    const r = await p().submit(CRED, vin("une rue la nuit", { duration_sec: 5, resolution: "720p", aspect_ratio: "9:16" }), "k");
    expect(r).toMatchObject({ state: "queued", cost: { currency: "USD", amount: 0.225 } }); // 9 cr/s × 5 s = 45 cr ÷ 200
    expect(pv.requests.at(-1)).toMatchObject({ method: "POST", path: "/openapi/v2/video/text/generate",
      body: { model: "v6", prompt: "une rue la nuit", duration: 5, quality: "720p", aspect_ratio: "9:16" } });
  });
  it("image → vidéo : envoi de l'image de référence (copie exacte) puis génération avec img_id, SANS format (il suit l'image)", async () => {
    const img = realImage("ref", "png");
    const n = pv.uploads.length;
    const r = await p().submit(CRED, vin("elle se retourne", { duration_sec: 8, resolution: "540p" }, [{ mime: "image/png", bytes: Uint8Array.from(img) }]), "k");
    expect(r.state).toBe("queued");
    expect(pv.uploads.length).toBe(n + 1);
    expect(pv.uploads.at(-1)!.bytes.includes(img)).toBe(true);
    const gen = pv.requests.at(-1)!;
    expect(gen).toMatchObject({ path: "/openapi/v2/video/img/generate", body: { model: "v6", prompt: "elle se retourne", duration: 8, quality: "540p", img_id: pv.uploads.at(-1)!.imgId } });
    expect((gen.body as Record<string, unknown>).aspect_ratio).toBeUndefined();
    // mode « texte » imposé : l'image n'est PAS envoyée
    const n2 = pv.uploads.length;
    await p().submit(CRED, vin("sans image", { video_mode: "text", aspect_ratio: "16:9" }, [{ mime: "image/png", bytes: Uint8Array.from(img) }]), "k");
    expect(pv.uploads.length).toBe(n2);
  });
  it("estimation : tarif V6 publié (crédits/s × durée ÷ 200), selon la résolution", () => {
    const e = (res: string, d: number) => p().estimate(vin("x", { resolution: res, duration_sec: d }))!.amount;
    expect(e("360p", 5)).toBe(0.125);
    expect(e("540p", 10)).toBe(0.35);
    expect(e("720p", 5)).toBe(0.225);
    expect(e("1080p", 15)).toBe(1.35);
    expect(p().estimate(vin("x", { duration_sec: 20 }))).toBeNull();
  });
  it("options hors limites documentées : refus AVANT tout envoi", async () => {
    const n = pv.requests.length;
    for (const params of [{ duration_sec: 16 }, { duration_sec: 0 }, { resolution: "480p" }, { aspect_ratio: "5:4" }]) {
      expect(await p().submit(CRED, vin("x", params), "k")).toMatchObject({ state: "failed", error: { code: "invalid_params", outcome: "not_executed" } });
    }
    expect(await p().submit(CRED, vin("x".repeat(5001)), "k")).toMatchObject({ state: "failed", error: { code: "invalid_params" } });
    const img = [{ mime: "image/png", bytes: Uint8Array.from(realImage("r", "png")) }];
    expect(await p().submit(CRED, vin("x".repeat(2049), {}, img), "k")).toMatchObject({ state: "failed", error: { code: "invalid_params" } });
    expect(await p().submit(CRED, vin("x", {}, [{ mime: "image/gif", bytes: new Uint8Array([1]) }]), "k")).toMatchObject({ state: "failed", error: { code: "invalid_params", outcome: "not_executed" } });
    expect(pv.requests.length).toBe(n);
  });
  const create: Array<[string, string, boolean, string]> = [
    ["#err:10005", "auth_invalid", false, "not_executed"],
    ["#err:500090", "insufficient_credits", false, "not_executed"],
    ["#err:500044", "rate_limited", true, "not_executed"],
    ["#err:712008", "rate_limited", true, "not_executed"],
    ["#err:500063", "content_refused", false, "not_executed"],
    ["#err:400017", "invalid_params", false, "not_executed"],
    ["#err:500100", "provider_5xx", true, "unknown"],
    ["#http500", "provider_5xx", true, "unknown"],
    ["#hangup", "network", true, "unknown"],
    ["#slow:3000", "timeout", true, "unknown"],
    ["#noid", "incomplete_result", true, "unknown"],
  ];
  for (const [prompt, code, retryable, outcome] of create) {
    it(`création ${prompt} → ${code} (${outcome})`, async () => {
      const r = await p().submit(CRED, vin(`creation ${prompt}`), "k");
      expect(r).toMatchObject({ state: "failed", error: { code, retryable, outcome } });
      expect(JSON.stringify(r)).not.toMatch(/erreur simulée|pvok_/);
    });
  }
  const job = async (s: string) => {
    const r = await p().submit(CRED, vin(s, { duration_sec: 1 }), "k");
    return (r as { remoteJobId: string }).remoteJobId;
  };
  it("suivi : 5 = en cours ; 1 = vidéo téléchargée (vrai MP4) ; 7 = refus de modération ; 8 = échec", async () => {
    const id = await job("suivi #polls:3");
    expect(await p().poll(CRED, id)).toEqual({ state: "running" });
    expect(await p().poll(CRED, id)).toEqual({ state: "running" });
    const done = await p().poll(CRED, id);
    expect(done).toMatchObject({ state: "done", files: [{ mime: "video/mp4" }] });
    // Phase 4.5 bis : la vidéo est sur DISQUE (fichier temporaire), pas en mémoire.
    const f = (done as { files: Array<{ path?: string; bytes?: Uint8Array; size: number }> }).files[0]!;
    expect(f.bytes).toBeUndefined();
    expect((await readFile(f.path!)).subarray(4, 8).toString()).toBe("ftyp");
    expect((await stat(f.path!)).size).toBe(f.size);
    expect(await p().poll(CRED, await job("modération #moderation #polls:1"))).toMatchObject({ state: "failed", error: { code: "content_refused", retryable: false } });
    expect(await p().poll(CRED, await job("échec #fail8 #polls:1"))).toMatchObject({ state: "failed", error: { code: "provider_5xx", retryable: true } });
    expect(await p().poll(CRED, await job("sans url #nourl #polls:1"))).toMatchObject({ state: "failed", error: { code: "incomplete_result" } });
    expect(await p().poll(CRED, await job("x #pollerr:10005 #polls:1"))).toMatchObject({ state: "failed", error: { code: "auth_invalid" } });
    expect(await p().poll(CRED, "pas-un-id")).toMatchObject({ state: "failed", error: { code: "invalid_params" } });
  });
  it("adresse de résultat hors des hôtes PixVerse : refusée SANS connexion (sécurité), échec définitif", async () => {
    const before = guard().blocked.length;
    const n = pv.requests.length;
    const r = await p().poll(CRED, await job("hôte #badhost #polls:1"));
    expect(r).toMatchObject({ state: "failed", error: { code: "invalid_result", retryable: false, outcome: "executed" } });
    expect(pv.requests.slice(n + 1).some((q) => q.path.startsWith("/video/"))).toBe(false); // aucun téléchargement tenté
    expect(guard().blocked.length).toBe(before);
  });
});

// =============================================================== bout en bout (moteur + Asset Vault)

describe("PixVerse + moteur : tâches longues, formats, Asset Vault, coûts, reprises", () => {
  it("compte PixVerse : clé vérifiée par le solde, jamais renvoyée", async () => {
    const r = await call(A, "POST", "/api/provider-accounts", { adapterId: "pixverse", apiKey: PV_KEY_OK });
    expect(r.json().account.status).toBe("active");
    expect(r.body).not.toContain(PV_KEY_OK);
    expect((await call(A, "POST", "/api/provider-accounts", { adapterId: "simulated-media", apiKey: "fake_ok_video-123456" })).statusCode).toBe(201);
  });

  it("estimation selon les options choisies ; options refusées si hors de ce que déclare le modèle", async () => {
    const est = async (video: Record<string, unknown>) => call(A, "POST", "/api/generations/estimate", { templateId: ids.tpl, model: MODEL, characterId: ids.char, inputs: { s: "x" }, video });
    expect((await est({ duration_sec: 15, resolution: "1080p", aspect_ratio: "16:9" })).json().estimate).toMatchObject({ amount: 1.35, currency: "USD", unit: "second", quantity: 15 });
    expect((await est({ duration_sec: 20 })).json()).toMatchObject({ error: "video_duration" });
    expect((await est({ aspect_ratio: "5:4" })).json()).toMatchObject({ error: "video_aspect" });
    expect((await est({ resolution: "4k" })).statusCode).toBe(400);
    expect((await est({ video_mode: "image" })).json()).toMatchObject({ error: "no_start_image" }); // aucune référence validée
    const voice = await call(A, "POST", "/api/prompts", { name: "Voix", category: "narration", body: "x", compatibleModels: ["simulated-media/voice-free"] });
    const onImage = await call(A, "POST", "/api/generations/estimate", { templateId: voice.json().template.id, model: "simulated-media/voice-free", inputs: {}, video: { duration_sec: 5 } });
    expect(onImage.json()).toMatchObject({ error: "video_options_not_applicable" });
  });

  it("VERTICAL 9:16, 720p, 5 s, tâche longue (6 interrogations) → MP4 9:16 de 5 s dans l'Asset Vault ; coût RÉEL annoncé par PixVerse", async () => {
    const id = await launch("#polls:6 marché vertical", { duration_sec: 5, resolution: "720p", aspect_ratio: "9:16" });
    expect((await call(A, "GET", `/api/generations/${id}`)).json().generation).toMatchObject({ simulated: false, estimated: { amount: 0.225, currency: "USD", nature: "real" } });
    const r = await settle(id);
    expect(r).toMatchObject({ status: "succeeded", attempt_count: 1 });
    const v = await resultVersion(id);
    expect(v).toMatchObject({ format: "mp4", mime_type: "video/mp4", validation_status: "draft", source_provider: "pixverse/v6", duration_ms: 5000 });
    expect(v.width / v.height).toBeCloseTo(9 / 16, 1);
    expect(await costs(id)).toEqual([
      { type: "estimated", nature: "real", amount: 0.225, currency: "USD", source: "published" },
      { type: "actual", nature: "real", amount: 0.225, currency: "USD", source: "reported" },
    ]);
    expect(pv.executions.get(P("#polls:6 marché vertical"))).toBe(1);
    const events = (await env.pool.query("select to_status from generation_events where request_id = $1 order by created_at", [id])).rows.map((e) => e.to_status);
    expect(events).toEqual(["queued", "preparing", "running", "succeeded"]);
  });

  it("HORIZONTAL 16:9, 1080p, 3 s → MP4 16:9 de 3 s ; carré 1:1 → 1:1", async () => {
    const h = await launch("plan large", { duration_sec: 3, resolution: "1080p", aspect_ratio: "16:9" });
    expect((await settle(h)).status).toBe("succeeded");
    const vh = await resultVersion(h);
    expect(vh.width / vh.height).toBeCloseTo(16 / 9, 1);
    expect(vh.duration_ms).toBe(3000);
    expect((await costs(h)).at(-1)).toMatchObject({ amount: 0.27, source: "reported" }); // 18 cr/s × 3 s = 54 cr ÷ 200
    const c = await launch("plan carré", { duration_sec: 1, resolution: "360p", aspect_ratio: "1:1" });
    expect((await settle(c)).status).toBe("succeeded");
    expect((await resultVersion(c)).width).toBe((await resultVersion(c)).height);
  });

  it("IMAGE → VIDÉO depuis la référence VALIDÉE du personnage : copie exacte envoyée, référence et fiche intactes", async () => {
    const png = realImage("yasmine-face", "png");
    const boundary = "----pv";
    const payload = Buffer.concat([Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="face.png"\r\n\r\n`), png, Buffer.from(`\r\n--${boundary}--\r\n`)]);
    const asset = (await env.app.inject({ method: "POST", url: "/api/assets", payload, headers: { cookie: A, "content-type": `multipart/form-data; boundary=${boundary}` } })).json().asset.id;
    const ref = (await call(A, "POST", `/api/characters/${ids.char}/references`, { kind: "front", assetId: asset, isPriority: true })).json();
    expect((await call(A, "POST", `/api/references/${ref.reference.id}/versions/${ref.version.id}/validate`)).json().version.status).toBe("validated");
    const snap = async () => JSON.stringify((await env.pool.query(`select
      (select json_agg(c order by c.id) from characters c) as c, (select json_agg(r order by r.id) from character_references r) as r,
      (select json_agg(v order by v.id) from character_reference_versions v) as v,
      (select json_agg(x order by x.id) from (select id, sha256, storage_key from asset_versions where asset_id = '${asset}') x) as f`)).rows[0]);
    const before = await snap();

    const est = (await call(A, "POST", "/api/generations/estimate", { templateId: ids.tpl, model: MODEL, characterId: ids.char, inputs: { s: "x" }, video: { video_mode: "image" } })).json();
    expect(est.startImage).toMatchObject({ assetId: asset, assetVersion: 1 });
    const n = pv.uploads.length;
    const id = await launch("elle sourit", { video_mode: "image", duration_sec: 2, resolution: "540p" });
    expect((await settle(id)).status).toBe("succeeded");
    expect(pv.uploads.length).toBe(n + 1);
    const stored = await readFile(`${env.storageDir}/${(await env.pool.query("select storage_key from asset_versions where asset_id = $1", [asset])).rows[0].storage_key}`);
    expect(pv.uploads.at(-1)!.bytes.includes(stored)).toBe(true); // la référence validée, octet pour octet
    expect(pv.requests.filter((q) => q.path === "/openapi/v2/video/img/generate").at(-1)!.body).toMatchObject({ img_id: pv.uploads.at(-1)!.imgId, prompt: P("elle sourit") });
    expect(await snap()).toEqual(before); // personnage, références, versions validées, fichier : inchangés
    const v = await resultVersion(id);
    expect(v).toMatchObject({ validation_status: "draft", duration_ms: 2000 });
    // mode « texte » imposé malgré la référence : aucune image envoyée
    const n2 = pv.uploads.length;
    expect((await settle(await launch("sans image", { video_mode: "text", aspect_ratio: "9:16", duration_sec: 1 }))).status).toBe("succeeded");
    expect(pv.uploads.length).toBe(n2);
  });

  it("réponse perdue à la création (coupure) → « résultat inconnu », 1 seule tâche créée, aucun renvoi", async () => {
    const id = await launch("#hangup coupure", { duration_sec: 1, video_mode: "text" });
    expect(await settle(id)).toMatchObject({ status: "failed", outcome_unknown: true, last_error_code: "unknown_outcome" });
    for (let i = 0; i < 3; i++) { await engine().drain(); await sleep(20); }
    expect(pv.executions.get(P("#hangup coupure"))).toBe(1);
  });

  it("arrêt brutal APRÈS création (identifiant noté) → reprise du SUIVI de la même tâche, aucune nouvelle génération", async () => {
    const crash = (point: FaultPoint) => engine({ fault: (p, req) => { if (p === point && req.renderedPrompt.includes("reprise-")) throw new SimulatedCrash(p); } });
    const id = await launch("reprise-longue #polls:5", { duration_sec: 1, video_mode: "text" });
    await crash("after_submit_recorded").drain().catch(() => undefined);
    expect((await row(id)).status).toBe("running");
    expect(await settle(id)).toMatchObject({ status: "succeeded", attempt_count: 1 });
    expect(pv.executions.get(P("reprise-longue #polls:5"))).toBe(1);
    // arrêt AVANT que l'identifiant soit noté → impossible de savoir si la tâche existe : résultat inconnu
    const id2 = await launch("reprise-perdue", { duration_sec: 1, video_mode: "text" });
    await crash("after_submit").drain().catch(() => undefined);
    await env.pool.query("update generation_requests set lease_expires_at = now() - interval '1 second' where id = $1", [id2]);
    expect(await settle(id2)).toMatchObject({ status: "failed", outcome_unknown: true });
    expect(pv.executions.get(P("reprise-perdue"))).toBe(1);
  });

  it("refus de modération (7) : échec définitif ; le débit annoncé RESTE compté, remboursement « inconnu » (jamais déduit) ; aucun asset", async () => {
    const id = await launch("#moderation refus", { duration_sec: 1, video_mode: "text" });
    expect(await settle(id)).toMatchObject({ status: "failed", last_error_code: "content_refused", attempt_count: 1 });
    // 9 crédits (720p × 1 s) annoncés à la création = 0,045 $ débités.
    expect((await costs(id)).filter((c) => c.type === "actual")).toEqual([{ type: "actual", nature: "real", amount: 0.045, currency: "USD", source: "reported" }]);
    expect(await refunds(id)).toEqual([{ status: "unknown", amount: null, source: "provider_policy", currency: "USD" }]);
    expect((await env.pool.query("select count(*)::int as n from generation_results where request_id = $1", [id])).rows[0].n).toBe(0);
  });

  it("échec de génération (8) : nouveaux essais (nouvelle tâche à chaque fois), puis échec ; 3 débits comptés, 3 remboursements « inconnus »", async () => {
    const id = await launch("#fail8 echec", { duration_sec: 1, video_mode: "text" });
    expect(await settle(id)).toMatchObject({ status: "failed", last_error_code: "provider_5xx", attempt_count: 3 });
    expect(pv.executions.get(P("#fail8 echec"))).toBe(3);
    expect((await costs(id)).filter((c) => c.type === "actual").map((c) => [c.source, c.amount])).toEqual([["reported", 0.045], ["reported", 0.045], ["reported", 0.045]]);
    expect((await refunds(id)).map((f) => f.status)).toEqual(["unknown", "unknown", "unknown"]);
    // Résumé : rien n'est déduit tant que les remboursements ne sont pas confirmés.
    const sum = (await call(A, "GET", "/api/costs/summary")).json().items.find((x: { nature: string; currency: string }) => x.nature === "real" && x.currency === "USD");
    expect(sum.refunded).toBe(0);
    expect(sum.refundPending).toBeGreaterThanOrEqual(0.12);
    expect(sum.net).toBe(sum.actual);
  });

  it("adresse de résultat non autorisée : échec définitif, débit annoncé compté (la vidéo a été générée), hôte nommé, aucun remboursement attendu", async () => {
    const id = await launch("#badhost hote", { duration_sec: 1, video_mode: "text" });
    const r = await settle(id);
    expect(r).toMatchObject({ status: "failed", last_error_code: "invalid_result", attempt_count: 1 });
    expect(r.last_error_message).toContain("evil.example.com");
    expect(r.last_error_message).not.toContain("/video/");
    expect((await costs(id)).filter((c) => c.type === "actual").map((c) => c.source)).toEqual(["reported"]);
    expect(await refunds(id)).toEqual([]);
  });

  it("fichier reçu qui n'est pas une vidéo : refusé par le circuit Asset Vault, nouvel essai assumé, débits annoncés comptés", async () => {
    const id = await launch("#notvideo pasvideo", { duration_sec: 1, video_mode: "text" });
    expect(await settle(id)).toMatchObject({ status: "failed", last_error_code: "invalid_result", attempt_count: 3 });
    expect((await costs(id)).filter((c) => c.type === "actual").map((c) => c.source)).toEqual(["reported", "reported", "reported"]);
    expect(await refunds(id)).toEqual([]);
    expect((await env.pool.query("select count(*)::int as n from generation_results where request_id = $1", [id])).rows[0].n).toBe(0);
  });

  it("tâche bloquée : sans annulation possible chez PixVerse, « résultat inconnu » au délai, AUCUNE nouvelle génération automatique", async () => {
    const id = await launch("#hang bloque", { duration_sec: 1, video_mode: "text" });
    const r = await settle(id, engine({ attemptTimeoutMs: 300 }), 15000);
    expect(r).toMatchObject({ status: "failed", last_error_code: "unknown_outcome", outcome_unknown: true, attempt_count: 1 });
    expect(pv.executions.get(P("#hang bloque"))).toBe(1);
  });

  it("le simulateur vidéo accepte les MÊMES options normalisées (changer de fournisseur vidéo sans rien d'autre)", async () => {
    const r = await call(A, "POST", "/api/generations", { templateId: ids.tpl, model: "simulated-media/video-free", characterId: ids.char, inputs: { s: "sim" },
      video: { duration_sec: 4, resolution: "720p", aspect_ratio: "9:16", video_mode: "text" }, idempotencyKey: randomUUID(), confirmBudgetOverride: true });
    expect(r.statusCode).toBe(201);
    expect(r.json().generation).toMatchObject({ simulated: true, estimated: { amount: 0.2, nature: "simulated", currency: "EUR" } }); // 4 s × 0,05 € simulés
    expect((await settle(r.json().generation.id)).status).toBe("succeeded");
  });

  it("bilan réseau : aucune connexion tentée hors de la boucle locale", () => {
    expect(guard().blocked).toEqual([]);
  });
});

// =============================================================== phase 4.5 bis : téléchargement en flux, reprise

describe("téléchargement des vidéos : en flux sur disque, reprise après coupure (phase 4.5 bis)", () => {
  const p = (over: Partial<HttpDeps> = {}) => createPixverseProvider(deps(over));
  const job = async (prompt: string) => {
    const r = await p().submit(CRED, vin(prompt, { duration_sec: 2, resolution: "540p", aspect_ratio: "9:16", video_mode: "text" }), "k");
    if (r.state !== "queued") throw new Error(JSON.stringify(r));
    return r.remoteJobId;
  };
  const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");

  it("coupure en plein téléchargement : la partie reçue est gardée, la reprise demande la suite (Range + If-Range) et le fichier final est IDENTIQUE", async () => {
    const id = await job("coupure #cut:700 #polls:1");
    const first = await p().poll(CRED, id);
    expect(first).toMatchObject({ state: "failed", error: { code: "result_download_failed", outcome: "executed" } });
    expect((await stat(join(DL, `pixverse-${id}.part`))).size).toBe(700);
    const second = await p().poll(CRED, id);
    expect(second).toMatchObject({ state: "done" });
    const d = pv.downloads.filter((x) => x.id === Number(id));
    expect(d.map((x) => [x.status, x.range, x.cut])).toEqual([[200, null, true], [206, "bytes=700-", false]]);
    expect(d[1]!.ifRange).toMatch(/^"[0-9a-f]{16}"$/);
    const file = (second as { files: Array<{ path: string }> }).files[0]!.path;
    expect(sha(await readFile(file))).toBe(sha(pv.videoOf(Number(id))!));
    expect(d[1]!.sent).toBe(pv.videoOf(Number(id))!.length - 700); // seule la suite a été renvoyée
  });

  it("contenu changé entre deux essais (ETag différent) : la reprise est REFUSÉE, téléchargement complet depuis zéro, jamais de mélange", async () => {
    const id = await job("changé #cut:600 #changed #polls:1");
    expect(await p().poll(CRED, id)).toMatchObject({ state: "failed", error: { code: "result_download_failed" } });
    const done = await p().poll(CRED, id);
    const d = pv.downloads.filter((x) => x.id === Number(id));
    expect(d.map((x) => x.status)).toEqual([200, 200]); // le serveur a ignoré la plage : contenu différent
    const file = await readFile((done as { files: Array<{ path: string }> }).files[0]!.path);
    expect(file.subarray(4, 8).toString()).toBe("ftyp");
    expect(file.length).toBe(d[1]!.sent); // uniquement le nouveau contenu
  });

  it("serveur sans ETag : impossible de vérifier une reprise → on repart de zéro (jamais de reprise non vérifiée)", async () => {
    const id = await job("sansetag #cut:600 #noetag #polls:1");
    await p().poll(CRED, id);
    const done = await p().poll(CRED, id);
    expect(done).toMatchObject({ state: "done" });
    expect(pv.downloads.filter((x) => x.id === Number(id)).map((x) => x.range)).toEqual([null, null]);
  });

  it("vidéo plus grande que la limite, envoyée sans Content-Length : arrêtée en cours de lecture (refus définitif), fichiers temporaires supprimés", async () => {
    const id = await job("énorme #bigvideo #polls:1");
    const r = await p({ maxResponseBytes: 8 * 1024 * 1024 }).poll(CRED, id);
    expect(r).toMatchObject({ state: "failed", error: { code: "invalid_result", retryable: false } });
    expect((await readdir(DL)).filter((f) => f.startsWith(`pixverse-${id}`))).toEqual([]);
    await sleep(100);
    const d = pv.downloads.filter((x) => x.id === Number(id));
    expect(d[0]!.sent).toBeLessThan(64 * 1024 * 1024); // la connexion a été coupée : le serveur n'a pas pu tout envoyer
  });

  it("vidéo de 64 Mo acceptée : écrite en flux sur disque, pic mémoire (faux serveur compris) bien inférieur à sa taille", async () => {
    const id = await job("grande #bigvideo #polls:1");
    const base = process.memoryUsage();
    let peak = 0;
    const t = setInterval(() => { const m = process.memoryUsage(); peak = Math.max(peak, m.arrayBuffers - base.arrayBuffers + m.heapUsed - base.heapUsed); }, 2);
    const r = await p({ maxResponseBytes: 100 * 1024 * 1024, timeoutMs: 20000 }).poll(CRED, id);
    clearInterval(t);
    const f = (r as { files: Array<{ path: string; size: number }> }).files[0]!;
    expect(f.size).toBe(64 * 1024 * 1024);
    // Le faux serveur tourne dans le MÊME processus : sa mémoire d'envoi est comptée aussi. Tout garder en mémoire coûterait ≥ 64 Mo.
    expect(peak).toBeLessThan(40 * 1024 * 1024);
    await p().discardDownload!(id);
    expect((await readdir(DL)).filter((x) => x.startsWith(`pixverse-${id}`))).toEqual([]);
  });

  it("moteur : deux coupures puis reprise → génération réussie, fichier importé identique à l'original, dossier temporaire vidé", async () => {
    const id = await launch("#cut:500 #cuts:2 reprise", { duration_sec: 2, video_mode: "text" });
    const r = await settle(id);
    expect(r.status).toBe("succeeded");
    const res = (await env.pool.query("select v.sha256 from generation_results g join asset_versions v on v.id = g.asset_version_id where g.request_id = $1", [id])).rows[0];
    const task = [...pv.tasks.values()].find((t) => t.prompt === P("#cut:500 #cuts:2 reprise"))!;
    expect(res.sha256).toBe(sha(pv.videoOf(task.id)!));
    expect(pv.downloads.filter((x) => x.id === task.id).map((x) => x.status)).toEqual([200, 206, 206]);
    expect(pv.executions.get(P("#cut:500 #cuts:2 reprise"))).toBe(1); // jamais une nouvelle génération pour un téléchargement
    const dir = join(env.app.dramaContext.config.STORAGE_DIR, "downloads");
    expect((await readdir(dir).catch(() => [])).filter((f) => f.startsWith(`pixverse-${task.id}`))).toEqual([]);
  });

  it("nettoyage : les téléchargements abandonnés anciens sont supprimés, les récents gardés (reprise possible)", async () => {
    const dir = join(env.app.dramaContext.config.STORAGE_DIR, "downloads");
    const { mkdir, writeFile, utimes } = await import("node:fs/promises");
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, "pixverse-111.part"), "x"); await writeFile(join(dir, "pixverse-222.part"), "y");
    const old = new Date(Date.now() - 48 * 3600_000);
    await utimes(join(dir, "pixverse-111.part"), old, old);
    await writeFile(join(dir, "ne-pas-toucher.txt"), "z"); await utimes(join(dir, "ne-pas-toucher.txt"), old, old);
    expect(await engine({ downloadDir: dir }).sweepDownloads()).toBe(1);
    const left = await readdir(dir);
    expect(left).toContain("pixverse-222.part");
    expect(left).toContain("ne-pas-toucher.txt");
    expect(left).not.toContain("pixverse-111.part");
  });
});

// =============================================================== phase 4.5 bis : annulation précise (PixVerse ne sait pas annuler)

describe("annulation chez un fournisseur SANS annulation (PixVerse) : états précis (phase 4.5 bis)", () => {
  const until = async (id: string, cond: (r: Record<string, unknown>) => boolean, e = engine(), ms = 15000) => {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      await e.step();
      const r = await row(id);
      if (cond(r)) return r;
      await sleep(15);
    }
    throw new Error(`état attendu non atteint (${JSON.stringify(await row(id))})`);
  };
  const cancel = (id: string) => call(A, "POST", `/api/generations/${id}/cancel`);

  it("annulée avant tout envoi : « before_submit », rien n'est parti chez PixVerse, aucun coût", async () => {
    const id = await launch("avant envoi annulé", { duration_sec: 1, video_mode: "text" });
    expect((await cancel(id)).json().generation).toMatchObject({ status: "cancelled", cancelState: "before_submit" });
    expect(pv.executions.get(P("avant envoi annulé"))).toBeUndefined();
    expect((await costs(id)).filter((c) => c.type === "actual")).toEqual([]);
  });

  it("annulée pendant la génération puis TERMINÉE chez PixVerse : suivi arrêté → observation → « completed_after_cancel », coût dû, vidéo gardée en brouillon", async () => {
    const id = await launch("#polls:5 fini malgré tout", { duration_sec: 1, video_mode: "text" });
    await until(id, (r) => r.status === "running");
    const c = (await cancel(id)).json().generation;
    expect(c.status).toBe("running"); // le moteur tranche à sa prochaine étape
    const w = await until(id, (r) => r.status === "cancelled");
    expect(w.cancel_state).toBe("watching");
    expect(w.watch_until).not.toBeNull();
    const d0 = (await call(A, "GET", `/api/generations/${id}`)).json().generation;
    expect(d0).toMatchObject({ status: "cancelled", cancelState: "watching" });
    const done = await until(id, (r) => r.cancel_state !== "watching");
    expect(done).toMatchObject({ status: "cancelled", cancel_state: "completed_after_cancel", watch_until: null });
    expect(pv.executions.get(P("#polls:5 fini malgré tout"))).toBe(1);
    expect((await costs(id)).filter((x) => x.type === "actual").map((x) => [x.source, x.amount])).toEqual([["reported", 0.045]]);
    const a = (await env.pool.query("select a.validation_status, a.generation_params from generation_results g join assets a on a.id = g.asset_id where g.request_id = $1", [id])).rows[0];
    expect(a.validation_status).toBe("draft");
    expect(a.generation_params.completedAfterCancel).toBe(true);
    const ev = (await env.pool.query("select from_status, to_status, reason from generation_events where request_id = $1 order by created_at", [id])).rows;
    expect(ev.at(-1)).toMatchObject({ from_status: "cancelled", to_status: "cancelled" });
    expect(ev.at(-1).reason).toContain("malgré l'annulation");
    // Budget / résumé : la demande n'est plus engagée, son coût est constaté.
    expect((await call(A, "GET", `/api/generations/${id}`)).json().generation.cancelState).toBe("completed_after_cancel");
  });

  it("annulée puis ÉCHOUÉE chez PixVerse : « failed_after_cancel », débit compté, remboursement « inconnu »", async () => {
    const id = await launch("#polls:3 #fail8 annule echec", { duration_sec: 1, video_mode: "text" });
    await until(id, (r) => r.status === "running");
    await cancel(id);
    const r = await until(id, (x) => x.status === "cancelled" && x.cancel_state !== "watching");
    expect(r.cancel_state).toBe("failed_after_cancel");
    expect((await costs(id)).filter((x) => x.type === "actual").map((x) => x.source)).toEqual(["reported"]);
    expect((await refunds(id)).map((f) => f.status)).toEqual(["unknown"]);
    expect(pv.executions.get(P("#polls:3 #fail8 annule echec"))).toBe(1); // jamais relancée après annulation
  });

  it("annulée, tâche distante sans issue à la fin de l'observation : « remote_unknown », coût engagé, tranchable mais JAMAIS relançable", async () => {
    const id = await launch("#hang annule bloque", { duration_sec: 1, video_mode: "text" });
    const e = engine({ attemptTimeoutMs: 400 });
    await until(id, (r) => r.status === "running", e);
    await cancel(id);
    const r = await until(id, (x) => x.status === "cancelled" && x.cancel_state !== "watching", e);
    expect(r).toMatchObject({ cancel_state: "remote_unknown", outcome_unknown: true });
    const sum = (await call(A, "GET", "/api/costs/summary")).json().items.find((x: { nature: string; currency: string }) => x.nature === "real" && x.currency === "USD");
    expect(sum.unresolvedUnknown).toBeGreaterThanOrEqual(1);
    const no = await call(A, "POST", `/api/generations/${id}/resolve-unknown`, { decision: "resubmit", acknowledgeDuplicateRisk: true });
    expect(no.statusCode).toBe(409);
    expect(no.json().error).toBe("cancelled_no_resubmit");
    const ok = await call(A, "POST", `/api/generations/${id}/resolve-unknown`, { decision: "executed" });
    expect(ok.statusCode).toBe(200);
    expect(ok.json().generation).toMatchObject({ status: "cancelled", cancelState: "remote_unknown", unknownResolution: "executed" });
    expect((await costs(id)).filter((x) => x.type === "actual").map((x) => x.source)).toEqual(["confirmed"]);
    expect(pv.executions.get(P("#hang annule bloque"))).toBe(1);
  });

  it("un autre compte ne voit ni n'annule la génération (isolation)", async () => {
    const id = await launch("isolation annulation", { duration_sec: 1, video_mode: "text" });
    const B = await register(env.app, `b-${randomUUID().slice(0, 6)}@example.com`);
    expect((await call(B, "POST", `/api/generations/${id}/cancel`)).statusCode).toBe(404);
    expect((await call(B, "GET", `/api/generations/${id}`)).statusCode).toBe(404);
    expect((await row(id)).status).toBe("queued");
  });

  it("bilan réseau final : aucune connexion tentée hors de la boucle locale", () => {
    expect(guard().blocked).toEqual([]);
  });
});
