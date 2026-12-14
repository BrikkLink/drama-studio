/**
 * Phase 4.6 — voix : architecture indépendante du moteur, fiche vocale versionnée et protégée, génération.
 * Moteurs Kokoro et Piper DÉCLARÉS mais servis par un FAUX exécutable (aucun modèle téléchargé, installé ni exécuté,
 * aucun réseau, aucun clonage). Mêmes moteur de production et circuit Asset Vault que l'image et la vidéo.
 */
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { readdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { assertManifest, kokoroManifest, piperManifest, SIM_VOICE } from "@drama/providers";
import { loadConfig } from "../src/config.js";
import { GenerationEngine } from "../src/lib/engine.js";
import { caller, register, setupTestEnv, type TestEnv } from "./helpers.js";

type Guard = { blocked: Array<{ kind: string; host: string }> };
const guard = () => (globalThis as unknown as { __networkGuard: Guard }).__networkGuard;
const RUNNER = resolve(__dirname, "fake-voice-runner.mjs");
const LOG = "/tmp/drama-fake-voice/requests.jsonl";
const sent = () => existsSync(LOG) ? readFileSync(LOG, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)) : [];

let env: TestEnv; let call: ReturnType<typeof caller>;
let A = ""; let B = "";
const ids: Record<string, string> = {};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const dl = () => join(env.app.dramaContext.config.STORAGE_DIR, "downloads");

function engine(opts: Partial<ConstructorParameters<typeof GenerationEngine>[0]> = {}) {
  const ctx = env.app.dramaContext;
  return new GenerationEngine({
    db: ctx.db, providers: ctx.providers, storage: ctx.storage, importer: ctx.importer, downloadDir: dl(),
    leaseMs: 8000, pollMs: 10, backoffMs: [20, 40, 60], submitTimeoutMs: 5000, attemptTimeoutMs: 8000, ...opts,
  });
}
const row = async (id: string) => (await env.pool.query("select * from generation_requests where id = $1", [id])).rows[0];
async function settle(id: string, ms = 20000) {
  const e = engine(); const end = Date.now() + ms;
  while (Date.now() < end) {
    await e.drain();
    const r = await row(id);
    if (["succeeded", "failed", "cancelled"].includes(r.status)) return r;
    await sleep(20);
  }
  throw new Error("non terminée");
}
const base = (cookie: string, voiceId: string) => `/api/characters/${cookie === A ? ids.char : ids.charB}/voices/${voiceId}`;
async function newVoice(cookie = A, name = "Voix principale", extra: Record<string, unknown> = {}) {
  const r = await call(cookie, "POST", `/api/characters/${cookie === A ? ids.char : ids.charB}/voices`, { name, ...extra });
  if (r.statusCode !== 201) throw new Error(r.body);
  return r.json().item.id as string;
}
async function newVersion(voiceId: string, body: Record<string, unknown>, cookie = A) {
  return call(cookie, "POST", `${base(cookie, voiceId)}/versions`, body);
}
async function gen(text: string, voice: Record<string, unknown>, model = "kokoro/kokoro-82m-v1.0", extra: Record<string, unknown> = {}) {
  return call(A, "POST", "/api/generations", {
    templateId: model.startsWith("piper") ? ids.tplPiper : model.startsWith("simulated") ? ids.tplSim : ids.tpl, model, characterId: ids.char,
    inputs: { s: text }, voice, idempotencyKey: randomUUID(), ...extra,
  });
}

beforeAll(async () => {
  rmSync("/tmp/drama-fake-voice", { recursive: true, force: true });
  guard().blocked.length = 0;
  env = await setupTestEnv({
    GENERATION_RATE_LIMIT_PER_MIN: "100000", RATE_LIMIT_PER_MIN: "100000",
    VOICE_RUNNERS: `kokoro=${RUNNER},piper=${RUNNER}`, VOICE_TIMEOUT_SEC: "2", GENERATION_SUBMIT_TIMEOUT_MS: "5000", GENERATION_LEASE_MS: "8000",
  });
  call = caller(env.app);
  A = await register(env.app, "a@example.com");
  B = await register(env.app, "b@example.com");
  ids.char = (await call(A, "POST", "/api/characters", { name: "Yasmine" })).json().character.id;
  ids.char2 = (await call(A, "POST", "/api/characters", { name: "Karim" })).json().character.id;
  ids.charB = (await call(B, "POST", "/api/characters", { name: "Bob" })).json().character.id;
  const tpl = async (models: string[]) => (await call(A, "POST", "/api/prompts", { name: "Réplique", category: "dialogue", body: "{{input.s}}", compatibleModels: models })).json().template.id;
  ids.tpl = await tpl(["kokoro/kokoro-82m-v1.0"]);
  ids.tplPiper = await tpl(["piper/piper-1"]);
  ids.tplSim = await tpl(["simulated-media/voice-free"]);
  for (const n of [1, 2]) {
    const p = (await call(A, "POST", "/api/projects", { name: `Série ${n}` })).json().project.id;
    const s = (await call(A, "POST", `/api/projects/${p}/seasons`, { number: 1 })).json();
    const seasonId = s.season?.id ?? s.item?.id;
    const e = (await call(A, "POST", `/api/seasons/${seasonId}/episodes`, { number: 1, title: `Épisode ${n}` })).json();
    ids[`ep${n}`] = e.episode?.id ?? e.item?.id;
  }
});
afterAll(async () => { await env?.close(); });

// =============================================================== déclarations et licences

describe("moteurs vocaux déclarés : licences voix par voix, capacités réelles seulement", () => {
  const all = [kokoroManifest(1000, 1e6), piperManifest(1000, 1e6)];
  it("manifestes valides, locaux (aucun hôte réseau), sans clé, sans idempotence de facturation à gérer", () => {
    for (const m of all) {
      expect(() => assertManifest(m)).not.toThrow();
      expect(m).toMatchObject({ auth: "none", simulated: false, network: { hosts: [] }, billing: { chargedAtSubmit: false } });
    }
  });
  it("chaque voix a SA licence (fiche de la voix, pas du moteur), avec source et date ; jamais celle du moteur par défaut", () => {
    for (const m of all) for (const model of m.models) for (const v of model.voice!.voices) {
      expect(v.license).not.toBeNull();
      expect(v.license!.source).not.toBe(m.docsUrl);
      expect(["Apache-2.0", "GPL-3.0", "GPL-3.0-or-later"]).not.toContain(v.license!.id);
      expect(v.license!.checkedAt).toBe("2026-12-14");
    }
    const k = all[0]!.models[0]!.voice!.voices;
    expect(k.map((v) => [v.id, v.language, v.license!.id, v.license!.status])).toEqual([["ff_siwis", "fr-FR", "CC-BY-4.0", "partial"]]);
    const p = all[1]!.models[0]!.voice!.voices;
    expect(p.map((v) => [v.id, v.license!.id])).toEqual([["fr_FR-siwis-medium", "CC-BY-4.0"], ["fr_FR-gilles-low", "CC0-1.0"], ["fr_FR-tom-medium", "AGPL-3.0"]]);
    expect(p.find((v) => v.id === "fr_FR-tom-medium")!.license!.warnings[0]).toMatch(/AGPL/);
  });
  it("réglages : seulement ceux documentés (Kokoro : débit ; Piper : débit + variation) ; ni timbre ni émotions ; accent jamais inventé", () => {
    expect(Object.keys(all[0]!.models[0]!.voice!.params)).toEqual(["speed"]);
    expect(Object.keys(all[1]!.models[0]!.voice!.params)).toEqual(["speed", "variation"]);
    for (const m of all) {
      expect(m.models[0]!.voice!.params.timbre).toBeUndefined();
      expect(m.models[0]!.voice!.params.emotions).toBeUndefined();
      for (const v of m.models[0]!.voice!.voices) expect(v.accent).toBeNull();
    }
    expect(all[1]!.models[0]!.voice!.voices.some((v) => /upmc|mls/.test(v.id))).toBe(false); // plusieurs locuteurs : non vérifié
    expect(all[0]!.usageTerms).toMatch(/espeak-ng.*GPL/);
  });
  it("configuration : chemin absolu exigé, aucun argument injectable, délai vocal < délai d'envoi du moteur ; vide par défaut", () => {
    const base = { NODE_ENV: "test", DATABASE_URL: "postgres://x@localhost/x", STORAGE_DIR: "/tmp/x", WEB_ORIGIN: "http://localhost:5173" };
    expect(loadConfig(base).VOICE_RUNNERS).toBe("");
    expect(() => loadConfig({ ...base, VOICE_RUNNERS: "kokoro=runner.py" })).toThrow();
    expect(() => loadConfig({ ...base, VOICE_RUNNERS: "kokoro=/bin/sh -c id" })).toThrow();
    expect(() => loadConfig({ ...base, VOICE_RUNNERS: "espeak=/usr/bin/espeak" })).toThrow();
    expect(() => loadConfig({ ...base, VOICE_RUNNERS: "kokoro=/opt/r", VOICE_TIMEOUT_SEC: "100", GENERATION_SUBMIT_TIMEOUT_MS: "90000" })).toThrow(/VOICE_TIMEOUT_SEC/);
    expect(loadConfig({ ...base, VOICE_RUNNERS: "kokoro=/opt/r,piper=/opt/p" }).VOICE_RUNNERS).toBe("kokoro=/opt/r,piper=/opt/p");
  });
  it("catalogue servi par l'API : voix, langues, licences ; le moteur n'existe QUE parce qu'un exécutant est configuré", async () => {
    const models = (await call(A, "GET", "/api/providers/models")).json().items as Array<{ adapterId: string; capabilities: { voice?: { voices: unknown[] } } }>;
    const k = models.find((m) => m.adapterId === "kokoro")!;
    expect(k.capabilities.voice!.voices).toHaveLength(1);
    expect(SIM_VOICE.voices.find((v) => v.id === "sim-fr-b")!.accent).toBe("belge");
  });
});

// =============================================================== fiche vocale versionnée

describe("fiche vocale versionnée et protégée", () => {
  let voice = ""; let v1 = ""; let v2 = "";
  it("version créée depuis la DÉCLARATION : langue, accent et licence recopiés ; réglages non pris en charge refusés", async () => {
    voice = await newVoice();
    const bad = async (body: Record<string, unknown>) => (await newVersion(voice, body)).json();
    expect(await bad({ model: "kokoro/kokoro-82m-v1.0", voiceKey: "ff_siwis", params: { variation: 0.5 } })).toMatchObject({ error: "voice_param_unsupported" });
    expect(await bad({ model: "kokoro/kokoro-82m-v1.0", voiceKey: "ff_siwis", params: { speed: 5 } })).toMatchObject({ error: "voice_param_range" });
    expect(await bad({ model: "kokoro/kokoro-82m-v1.0", voiceKey: "af_heart" })).toMatchObject({ error: "voice_unknown" });
    expect(await bad({ model: "kokoro/kokoro-82m-v1.0", voiceKey: "ff_siwis", params: { emotion: "joie" } })).toMatchObject({ error: "validation" });
    expect(await bad({ model: "simulated-media/voice-free", voiceKey: "sim-nolicense" })).toMatchObject({ error: "voice_license_unknown" });
    expect(await bad({ model: "kokoro/kokoro-82m-v1.0", voiceKey: "ff_siwis", language: "en-US" })).toMatchObject({ error: "validation" });
    const r = await newVersion(voice, { model: "kokoro/kokoro-82m-v1.0", voiceKey: "ff_siwis", params: { speed: 1.1 } });
    expect(r.statusCode).toBe(201);
    const v = r.json().voice.versions[0];
    expect(v).toMatchObject({ version: 1, status: "draft", language: "fr-FR", accent: null, params: { speed: 1.1 }, license: { id: "CC-BY-4.0" }, isCurrent: false });
    v1 = v.id;
  });
  it("valider exige un choix EXPLICITE ; la 1re validation met la voix en service ; une 2e validation ne la remplace pas sans demande", async () => {
    expect((await call(A, "POST", `${base(A, voice)}/versions/${v1}/validate`, {})).statusCode).toBe(400);
    const r1 = (await call(A, "POST", `${base(A, voice)}/versions/${v1}/validate`, { makeCurrent: false })).json().voice;
    expect(r1.currentVersionId).toBe(v1); // aucune voix en service avant : la 1re devient la voix en service
    v2 = (await newVersion(voice, { model: "kokoro/kokoro-82m-v1.0", voiceKey: "ff_siwis", params: { speed: 0.9 }, basedOnVersionId: v1 })).json().voice.versions[1].id;
    const r2 = (await call(A, "POST", `${base(A, voice)}/versions/${v2}/validate`, { makeCurrent: false })).json().voice;
    expect(r2.currentVersionId).toBe(v1);
    expect((await call(A, "POST", `${base(A, voice)}/versions/${v2}/validate`, { makeCurrent: true })).json()).toMatchObject({ error: "voice_version_frozen" });
    expect((await call(A, "POST", `${base(A, voice)}/versions/${v1}/reject`, {})).json()).toMatchObject({ error: "voice_version_frozen" });
  });
  it("garde-fous de la BASE : version validée ni modifiable ni supprimable ; brouillon : contenu figé ; voix en service = version validée", async () => {
    await expect(env.pool.query("update character_voice_versions set params = '{\"speed\":2}' where id = $1", [v1])).rejects.toThrow(/figée/);
    await expect(env.pool.query("delete from character_voice_versions where id = $1", [v1])).rejects.toThrow(/ne se supprime jamais/);
    const d = (await newVersion(voice, { model: "kokoro/kokoro-82m-v1.0", voiceKey: "ff_siwis" })).json().voice.versions[2].id;
    await expect(env.pool.query("update character_voice_versions set voice_key = 'autre' where id = $1", [d])).rejects.toThrow(/ne se modifie pas/);
    await expect(env.pool.query("update character_voices set current_version_id = $1 where id = $2", [d, voice])).rejects.toThrow(/version validée/);
    await expect(env.pool.query("update character_voices set current_version_id = null where id = $1", [voice])).rejects.toThrow(/perdre sa version courante/);
    await expect(env.pool.query("update character_voices set speed = 3 where id = $1", [voice])).rejects.toThrow(/voix validée/);
    await expect(env.pool.query("truncate character_voice_versions")).rejects.toThrow();
    expect((await call(A, "PATCH", `/api/characters/${ids.char}/voices/${voice}`, { speed: 2 })).json()).toMatchObject({ error: "voice_locked" });
    expect((await call(A, "PATCH", `/api/characters/${ids.char}/voices/${voice}`, { name: "Voix de Yasmine" })).statusCode).toBe(200);
    expect((await call(A, "POST", `${base(A, voice)}/versions/${d}/reject`, {})).json().voice.versions[2].status).toBe("rejected");
  });
  it("changement EXPLICITE de la voix en service, vers une version validée seulement ; tracé dans le journal", async () => {
    expect((await call(A, "POST", `${base(A, voice)}/current`, { versionId: v2 })).json().voice.currentVersionId).toBe(v2);
    const rejected = (await call(A, "GET", `/api/characters/${ids.char}`)).json().voices[0].versions.find((x: { status: string }) => x.status === "rejected").id;
    expect((await call(A, "POST", `${base(A, voice)}/current`, { versionId: rejected })).json()).toMatchObject({ error: "voice_version_not_validated" });
    const log = (await env.pool.query("select action from activity_logs where action like 'character.voice%' order by created_at")).rows.map((r) => r.action);
    expect(log).toEqual(expect.arrayContaining(["character.voice_version_create", "character.voice_version_validate", "character.voice_current", "character.voice_version_reject"]));
    await call(A, "POST", `${base(A, voice)}/current`, { versionId: v1 });
    ids.voice = voice; ids.v1 = v1; ids.v2 = v2;
  });
  it("aucun clonage : une voix marquée clonée ne reçoit aucune version", async () => {
    const c = await newVoice(A, "Clone", { isCloned: true, consentConfirmed: true });
    expect((await newVersion(c, { model: "kokoro/kokoro-82m-v1.0", voiceKey: "ff_siwis" })).json()).toMatchObject({ error: "voice_clone_not_supported" });
  });
  it("isolation : un autre compte ne voit, ne versionne, ne valide ni ne change rien (404)", async () => {
    const urls = [
      ["POST", `/api/characters/${ids.char}/voices/${voice}/versions`, { model: "kokoro/kokoro-82m-v1.0", voiceKey: "ff_siwis" }],
      ["POST", `/api/characters/${ids.char}/voices/${voice}/versions/${v1}/validate`, { makeCurrent: true }],
      ["POST", `/api/characters/${ids.char}/voices/${voice}/versions/${v1}/reject`, {}],
      ["POST", `/api/characters/${ids.char}/voices/${voice}/current`, { versionId: v2 }],
      ["POST", `/api/characters/${ids.char}/voices/${voice}/versions/${v1}/sample`, { assetId: randomUUID() }],
    ] as const;
    for (const [m, u, b] of urls) expect((await call(B, m, u, b)).statusCode).toBe(404);
    // B ne peut pas viser la voix de A depuis SON personnage non plus
    expect((await call(B, "POST", `/api/characters/${ids.charB}/voices/${voice}/versions`, { model: "kokoro/kokoro-82m-v1.0", voiceKey: "ff_siwis" })).statusCode).toBe(404);
  });
});

// =============================================================== génération

describe("génération de voix : même moteur de production, même Asset Vault, faux exécutable", () => {
  it("Kokoro : requête transmise par l'entrée standard (protocole fixe, aucun argument, environnement réduit), WAV importé, fichier temporaire supprimé, coût 0", async () => {
    const r = await gen("Bonjour, je suis Yasmine.", { voiceId: ids.voice });
    expect(r.statusCode).toBe(201);
    const g = r.json().generation;
    expect(g.voice).toMatchObject({ voiceId: ids.voice, versionId: ids.v1, version: 1, voiceKey: "ff_siwis", language: "fr-FR", draft: false });
    expect((await settle(g.id)).status).toBe("succeeded");
    const req = sent().at(-1);
    expect(req).toMatchObject({ protocol: "drama-voice/1", model: "kokoro-82m-v1.0", text: "Bonjour, je suis Yasmine.", voice: "ff_siwis", lang_code: "f", speed: 1.1, argv: [] });
    expect(req.envKeys).toEqual(["LANG", "PATH"]);
    expect(req.output.startsWith(dl())).toBe(true);
    const d = (await call(A, "GET", `/api/generations/${g.id}`)).json().generation;
    expect(d.results[0]).toMatchObject({ mimeType: "audio/wav", kind: "audio" });
    expect(d.costs.find((c: { type: string }) => c.type === "actual")).toMatchObject({ amount: 0, currency: "EUR", nature: "real" });
    expect((await readdir(dl())).filter((f) => f.startsWith("voice-"))).toEqual([]);
    const a = (await env.pool.query("select a.validation_status, a.generation_params from generation_results r join assets a on a.id = r.asset_id where r.request_id = $1", [g.id])).rows[0];
    expect(a.validation_status).toBe("draft");
  });
  it("cohérence : la MÊME version sur deux épisodes de deux séries ; une nouvelle version validée sans « mise en service » ne change rien", async () => {
    const e1 = (await gen("Épisode un.", { voiceId: ids.voice }, undefined, { episodeId: ids.ep1 })).json().generation;
    const e2 = (await gen("Épisode deux.", { voiceId: ids.voice }, undefined, { episodeId: ids.ep2 })).json().generation;
    expect([e1.voice.versionId, e2.voice.versionId]).toEqual([ids.v1, ids.v1]);
    await settle(e1.id); await settle(e2.id);
    const s = sent().slice(-2);
    expect(s.map((x) => [x.voice, x.speed])).toEqual([["ff_siwis", 1.1], ["ff_siwis", 1.1]]);
    // passage EXPLICITE en v2 : les nouvelles demandes l'utilisent, les anciennes restent en v1
    await call(A, "POST", `${base(A, ids.voice)}/current`, { versionId: ids.v2 });
    const e3 = (await gen("Après changement.", { voiceId: ids.voice }, undefined, { episodeId: ids.ep1 })).json().generation;
    expect(e3.voice.versionId).toBe(ids.v2);
    expect((await call(A, "GET", `/api/generations/${e1.id}`)).json().generation.voice.versionId).toBe(ids.v1);
    await call(A, "POST", `${base(A, ids.voice)}/current`, { versionId: ids.v1 });
  });
  it("Piper : débit traduit en length_scale (1 / débit) et variation en noise_scale ; voix sous AGPL utilisable mais signalée", async () => {
    const pv = await newVoice(A, "Voix Piper");
    const v = (await newVersion(pv, { model: "piper/piper-1", voiceKey: "fr_FR-tom-medium", params: { speed: 2, variation: 0.4 } })).json().voice.versions[0];
    expect(v.license).toMatchObject({ id: "AGPL-3.0" });
    expect(v.license.warnings[0]).toMatch(/AGPL/);
    const g = (await gen("Salut.", { voiceId: pv, versionId: v.id }, "piper/piper-1")).json().generation;
    expect(g.voice.draft).toBe(true); // écoute d'essai d'un brouillon, signalée comme telle
    await settle(g.id);
    expect(sent().at(-1)).toMatchObject({ voice: "fr_FR-tom-medium", length_scale: 0.5, noise_scale: 0.4 });
  });
  it("refus AVANT toute exécution : pas de voix, voix d'un autre personnage, mauvais moteur, version rejetée, voix sans version validée", async () => {
    const n = sent().length;
    expect((await gen("x", undefined as never)).json()).toMatchObject({ error: "voice_required" });
    expect((await call(A, "POST", "/api/generations", { templateId: ids.tpl, model: "kokoro/kokoro-82m-v1.0", characterId: ids.char, inputs: { s: "x" }, idempotencyKey: randomUUID() })).json()).toMatchObject({ error: "voice_required" });
    const other = (await call(A, "POST", `/api/characters/${ids.char2}/voices`, { name: "Karim" })).json().item.id;
    expect((await gen("x", { voiceId: other })).statusCode).toBe(404);
    expect((await gen("x", { voiceId: ids.voice }, "piper/piper-1")).json()).toMatchObject({ error: "voice_model_mismatch" });
    const rejected = (await call(A, "GET", `/api/characters/${ids.char}`)).json().voices.find((x: { id: string }) => x.id === ids.voice).versions.find((x: { status: string }) => x.status === "rejected").id;
    expect((await gen("x", { voiceId: ids.voice, versionId: rejected })).json()).toMatchObject({ error: "voice_version_rejected" });
    const fresh = await newVoice(A, "Sans version");
    expect((await gen("x", { voiceId: fresh })).json()).toMatchObject({ error: "voice_not_validated" });
    expect((await call(A, "POST", "/api/generations", { templateId: ids.tpl, model: "kokoro/kokoro-82m-v1.0", characterId: ids.char, inputs: { s: "x" }, voice: { voiceId: ids.voice }, video: { duration_sec: 5 }, idempotencyKey: randomUUID() })).json()).toMatchObject({ error: "video_options_not_applicable" });
    expect(sent().length).toBe(n);
  });
  const errors: Array<[string, string, string]> = [
    ["#slow", "failed", "timeout"],
    ["#crash", "failed", "provider_5xx"],
    ["#garbage", "failed", "invalid_result"],
    ["#empty", "failed", "incomplete_result"],
    ["#refuse", "failed", "content_refused"],
    ["#noreply", "failed", "provider_5xx"],
  ];
  for (const [marker, status, code] of errors) {
    it(`exécutant ${marker} → ${code}, aucun fichier temporaire laissé`, async () => {
      const g = (await gen(`essai ${marker}`, { voiceId: ids.voice })).json().generation;
      const r = await settle(g.id, 30000);
      expect(r).toMatchObject({ status, last_error_code: code });
      expect((await readdir(dl())).filter((f) => f.startsWith("voice-"))).toEqual([]);
    }, 40000);
  }
  it("aucune injection : le texte arrive tel quel par l'entrée standard, jamais interprété par un shell", async () => {
    rmSync("/tmp/pwned-voice", { force: true });
    const text = "$(touch /tmp/pwned-voice) ; rm -rf / `id` \" ' && echo";
    const g = (await gen(text, { voiceId: ids.voice })).json().generation;
    expect((await settle(g.id)).status).toBe("succeeded");
    expect(sent().at(-1).text).toBe(text);
    expect(existsSync("/tmp/pwned-voice")).toBe(false);
  });
  it("une génération ne modifie JAMAIS la fiche vocale (versions, voix en service)", async () => {
    const before = (await env.pool.query("select * from character_voice_versions where voice_id = $1 order by version", [ids.voice])).rows;
    const cur = (await env.pool.query("select current_version_id from character_voices where id = $1", [ids.voice])).rows[0];
    const g = (await gen("Encore une réplique.", { voiceId: ids.voice })).json().generation;
    await settle(g.id);
    expect((await env.pool.query("select * from character_voice_versions where voice_id = $1 order by version", [ids.voice])).rows).toEqual(before);
    expect((await env.pool.query("select current_version_id from character_voices where id = $1", [ids.voice])).rows[0]).toEqual(cur);
  });
  it("échantillon d'une version en brouillon : un fichier audio du même compte (Asset Vault), figé à la validation", async () => {
    const v = (await newVersion(ids.voice, { model: "kokoro/kokoro-82m-v1.0", voiceKey: "ff_siwis", params: { speed: 1.2 } })).json().voice.versions.at(-1);
    const g = (await gen("Échantillon.", { voiceId: ids.voice, versionId: v.id })).json().generation;
    await settle(g.id);
    const asset = (await call(A, "GET", `/api/generations/${g.id}`)).json().generation.results[0].assetId;
    const s = (await call(A, "POST", `${base(A, ids.voice)}/versions/${v.id}/sample`, { assetId: asset })).json().voice.versions.at(-1);
    expect(s.sample).toMatchObject({ assetId: asset, version: 1 });
    await call(A, "POST", `${base(A, ids.voice)}/versions/${v.id}/validate`, { makeCurrent: false });
    expect((await call(A, "POST", `${base(A, ids.voice)}/versions/${v.id}/sample`, { assetId: asset })).json()).toMatchObject({ error: "voice_version_frozen" });
  });
  it("simulateur : mêmes règles (langue et accent DÉCLARÉS)", async () => {
    const sv = await newVoice(A, "Voix simulée");
    const v = (await newVersion(sv, { model: "simulated-media/voice-free", voiceKey: "sim-fr-b" })).json().voice.versions[0];
    expect(v).toMatchObject({ language: "fr-BE", accent: "belge" });
  });
  it("bilan réseau : aucune connexion tentée", () => {
    expect(guard().blocked).toEqual([]);
  });
});
