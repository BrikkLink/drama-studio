/**
 * Phase 7 — Final Cut et Sound Lab. Vrai FFmpeg local, aucun fournisseur, aucun réseau.
 * Couvre : placement des clips (pur), timeline (création, révisions conservées, conflit, restauration),
 * rendu multipiste (coupe, fondu enchaîné, fondu au noir, dialogues, musique baissée sous la voix, bruitages,
 * sous-titres), aperçu 720p, export 1080 × 1920, timeline depuis une production, nettoyage audio,
 * métadonnées de l'Asset Vault, originaux intacts, isolation, garde-fous.
 */
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { probe } from "@drama/media-engine";
import { layoutTimeline, timelineDataSchema } from "@drama/shared";
import { MediaEngine } from "../src/lib/media-engine.js";
import { caller, register, setupTestEnv, upload, type TestEnv } from "./helpers.js";

type Guard = { blocked: Array<{ kind: string; host: string }> };
const guard = () => (globalThis as unknown as { __networkGuard: Guard }).__networkGuard;
let env: TestEnv; let call: ReturnType<typeof caller>;
let A = ""; let B = "";
const ids: Record<string, string> = {};
const ok = async (method: string, url: string, body?: unknown, cookie = A) => {
  const r = await call(cookie, method, url, body);
  if (r.statusCode >= 300) throw new Error(`${method} ${url} → ${r.statusCode} ${r.body}`);
  return r.json();
};
const err = async (method: string, url: string, body?: unknown, cookie = A) => { const r = await call(cookie, method, url, body); return { status: r.statusCode, error: r.json().error as string }; };
const sqlErr = async (q: string, p: unknown[] = []) => { try { await env.pool.query(q, p); return null; } catch (e) { return (e as { constraint?: string }).constraint ?? String(e); } };
const LIMITS = { timeoutMs: 120_000, maxMemoryMb: 3072, threads: 2, maxOutputBytes: 200e6 };
let media: MediaEngine;
const fileOf = async (assetId: string) => env.app.dramaContext.storage.pathOf((await env.pool.query("select storage_key from asset_versions where asset_id = $1 order by version desc limit 1", [assetId])).rows[0].storage_key);
const sha = async (assetId: string) => createHash("sha256").update(await readFile(await fileOf(assetId))).digest("hex");
const timeline = (o: Record<string, unknown> = {}) => ({
  format: { aspect: "9:16", resolution: 1080, fps: 25, codec: "h264" },
  video: [
    { id: "a", source: { assetId: ids["clip-a.mp4"] } },
    { id: "b", source: { assetId: ids["clip-b.mp4"] }, transition: { type: "crossfade", durationMs: 500 } },
    { id: "c", source: { assetId: ids["clip-a.mp4"] }, inMs: 1000, outMs: 2500, transition: { type: "dip_black", durationMs: 400 } },
    { id: "d", source: { assetId: ids["clip-b.mp4"] }, transition: { type: "cut", durationMs: 0 } },
  ],
  audio: [
    { id: "m", track: "music", source: { assetId: ids["music.wav"] }, startMs: 0, gainDb: -6, fadeInMs: 500, fadeOutMs: 800 },
    { id: "l", track: "dialogue", source: { assetId: ids["a.wav"] }, startMs: 1200 },
    { id: "s", track: "sfx", source: { assetId: ids["sfx.wav"] }, startMs: 3000, gainDb: -3 },
  ],
  subtitles: [{ startMs: 1200, endMs: 2200, text: "Tu es encore en retard." }],
  ...o,
});

beforeAll(async () => {
  guard().blocked.length = 0;
  env = await setupTestEnv({ GENERATION_RATE_LIMIT_PER_MIN: "100000", RATE_LIMIT_PER_MIN: "100000" });
  call = caller(env.app);
  const ctx = env.app.dramaContext;
  media = new MediaEngine({ db: ctx.db, storage: ctx.storage, importer: ctx.importer, workDir: path.join(ctx.config.STORAGE_DIR, "media-work"), leaseMs: 400_000, backoffMs: [0], limits: LIMITS });
  A = await register(env.app, "a@example.com");
  B = await register(env.app, "b@example.com");
  for (const f of ["clip-a.mp4", "clip-b.mp4", "a.wav", "music.wav", "sfx.wav", "noisy.wav", "img.png"]) ids[f] = await upload(env.app, A, f);
  ids.clipB_ofB = await upload(env.app, B, "clip-b.mp4");
  ids.p = (await ok("POST", "/api/projects", { name: "Série" })).project.id;
  ids.pB = (await ok("POST", "/api/projects", { name: "B" }, B)).project.id;
});
afterAll(async () => { await env?.close(); });

describe("Placement des clips (fonction partagée)", () => {
  it("coupe, fondu enchaîné (chevauchement), fondu au noir, découpe ; transition trop longue ramenée à une coupe", () => {
    const t = timelineDataSchema.parse({ video: [
      { id: "a", source: { assetId: "11111111-1111-4111-8111-111111111111", version: 1 } },
      { id: "b", source: { assetId: "22222222-2222-4222-8222-222222222222", version: 1 }, transition: { type: "crossfade", durationMs: 500 } },
      { id: "c", source: { assetId: "11111111-1111-4111-8111-111111111111", version: 1 }, inMs: 1000, outMs: 2500, transition: { type: "dip_black", durationMs: 2900 } },
    ], audio: [{ id: "x", track: "music", source: { assetId: "33333333-3333-4333-8333-333333333333", version: 1 }, startMs: 4000 }] });
    const L = layoutTimeline(t, { "11111111-1111-4111-8111-111111111111:1": 3000, "22222222-2222-4222-8222-222222222222:1": 2000, "33333333-3333-4333-8333-333333333333:1": 6000 });
    expect(L.video.map((c) => [c.startMs, c.endMs])).toEqual([[0, 3000], [2500, 4500], [4500, 6000]]);
    expect(L.video[2]!.problems[0]).toContain("ramenée à une coupe");
    expect(L.totalMs).toBe(6000);
    expect(L.audio[0]!.problems[0]).toContain("Dépasse la fin");
  });
});

describe("Timeline : enregistrement, révisions, restauration", () => {
  it("création : versions figées, type de média contrôlé, fichiers d'un autre compte refusés", async () => {
    expect((await err("POST", "/api/timelines", { projectId: ids.p, title: "T", data: { video: [{ id: "x", source: { assetId: ids["a.wav"] } }] } })).error).toBe("wrong_media_kind");
    expect((await err("POST", "/api/timelines", { projectId: ids.p, title: "T", data: { video: [{ id: "x", source: { assetId: ids.clipB_ofB } }] } })).status).toBe(404);
    expect((await err("POST", "/api/timelines", { projectId: ids.pB, title: "T" })).status).toBe(404);
    const d = await ok("POST", "/api/timelines", { projectId: ids.p, title: "Épisode 1 — montage", data: timeline() });
    ids.tl = d.timeline.id;
    expect(d.timeline).toMatchObject({ revision: 1 });
    expect(d.timeline.data.video[0].source.version).toBe(1);
    expect(Math.abs(d.layout.totalMs - (3000 + 2000 - 500 + 1500 - 400 + 2000))).toBeLessThan(100);
  });
  it("enregistrer : révision +1, ancienne conservée ; conflit si un autre onglet a enregistré ; restauration = nouvelle révision", async () => {
    const d1 = await ok("GET", `/api/timelines/${ids.tl}`);
    const data = d1.timeline.data; data.burnSubtitles = false;
    const d2 = await ok("PUT", `/api/timelines/${ids.tl}`, { data, baseRevision: 1 });
    expect(d2.timeline.revision).toBe(2);
    expect(await err("PUT", `/api/timelines/${ids.tl}`, { data, baseRevision: 1 })).toEqual({ status: 409, error: "revision_conflict" });
    const d3 = await ok("POST", `/api/timelines/${ids.tl}/restore`, { revision: 1 });
    expect(d3.timeline).toMatchObject({ revision: 3, data: { burnSubtitles: true } });
    expect((await ok("GET", `/api/timelines/${ids.tl}/revisions`)).items.map((r: { revision: number }) => r.revision)).toEqual([3, 2, 1]);
    expect(await sqlErr("update timeline_revisions set title = 'x' where timeline_id = $1", [ids.tl])).toMatch(/append|ajout/i);
    expect(await sqlErr("delete from timelines where id = $1", [ids.tl])).toBe("timelines_frozen");
  });
});

describe("Rendu multipiste (vrai FFmpeg)", () => {
  it("aperçu 720p rapide puis export 1080 × 1920 : durée exacte, son présent, sous-titres, originaux intacts", async () => {
    const before = { a: await sha(ids["clip-a.mp4"]), m: await sha(ids["music.wav"]) };
    let d = await ok("POST", `/api/timelines/${ids.tl}/render`, { preview: true });
    await media.drain();
    d = await ok("GET", `/api/timelines/${ids.tl}`);
    const prev = d.exports[0];
    expect(prev).toMatchObject({ preview: true, revision: 3, job: { status: "completed" } });
    const pi = await probe(await fileOf(prev.job.output.id), "/tmp", LIMITS);
    expect(pi.video).toMatchObject({ width: 720, height: 1280 });
    await ok("POST", `/api/timelines/${ids.tl}/render`, { preview: false });
    await media.drain();
    d = await ok("GET", `/api/timelines/${ids.tl}`);
    const fin = d.exports[0];
    expect(fin.job.status).toBe("completed");
    expect(fin.job.result.qc.ok).toBe(true);
    const fi = await probe(await fileOf(fin.job.output.id), "/tmp", LIMITS);
    expect(fi.video).toMatchObject({ width: 1080, height: 1920, codec: "h264" });
    expect(fi.audio).not.toBeNull();
    expect(Math.abs((fi.durationMs ?? 0) - d.layout.totalMs)).toBeLessThan(250);
    const args = (await env.pool.query("select spec from media_jobs where id = $1", [fin.job.id])).rows[0].spec;
    expect(args.timeline.audio).toHaveLength(3);
    expect({ a: await sha(ids["clip-a.mp4"]), m: await sha(ids["music.wav"]) }).toEqual(before);
  });
  it("musique baissée sous la voix (ducking) : le niveau de la musique pendant la réplique est plus bas qu'avec le ducking coupé", async () => {
    const level = async (ducking: boolean) => {
      const t = timeline({ video: [{ id: "a", source: { assetId: ids["clip-b.mp4"] } }], audio: [
        { id: "m", track: "music", source: { assetId: ids["music.wav"] }, startMs: 0 },
        { id: "l", track: "dialogue", source: { assetId: ids["a.wav"] }, startMs: 500, gainDb: 0 },
      ], subtitles: [], ducking: { enabled: ducking, amountDb: 20 }, loudnessNormalize: false });
      const d = await ok("POST", "/api/timelines", { projectId: ids.p, title: `duck ${ducking}`, data: t });
      await ok("POST", `/api/timelines/${d.timeline.id}/render`, { preview: true });
      await media.drain();
      const e = (await ok("GET", `/api/timelines/${d.timeline.id}`)).exports[0];
      expect(e.job.status).toBe("completed");
      const { execFile } = await import("node:child_process");
      const file = await fileOf(e.job.output.id);
      const stderr: string = await new Promise((res) => execFile("ffmpeg", ["-hide_banner", "-ss", "0.7", "-t", "0.6", "-i", file, "-af", "bandpass=f=220:width_type=h:w=40,volumedetect", "-f", "null", "-"], (_e, _o, se) => res(se)));
      return Number(/mean_volume: (-?[\d.]+) dB/.exec(stderr)![1]);
    };
    const off = await level(false); const on = await level(true);
    expect(on).toBeLessThan(off - 3);
  });
  it("timeline vide ou incohérente : refusée proprement", async () => {
    const d = await ok("POST", "/api/timelines", { projectId: ids.p, title: "vide" });
    expect(await err("POST", `/api/timelines/${d.timeline.id}/render`, {})).toEqual({ status: 409, error: "empty_timeline" });
    expect((await err("POST", "/api/timelines", { projectId: ids.p, title: "x", data: { video: [{ id: "bad id!", source: { assetId: ids["clip-a.mp4"] } }] } })).status).toBe(400);
  });
});

describe("Depuis une production, Sound Lab, Asset Vault", () => {
  it("timeline pré-remplie depuis une production : un clip par plan validé, sous-titres des dialogues", async () => {
    const se = (await ok("POST", `/api/projects/${ids.p}/seasons`, { number: 1 })).season.id;
    const ep = (await ok("POST", `/api/seasons/${se}/episodes`, { number: 1, title: "E" })).episode.id;
    const seq = (await ok("POST", `/api/episodes/${ep}/sequences`, { title: "S" })).sequence.id;
    const scene = (await ok("POST", `/api/sequences/${seq}/scenes`, { title: "Sc" })).scene.id;
    const c = (await ok("POST", "/api/characters", { name: "Lina" })).character.id;
    await ok("POST", `/api/characters/${c}/projects`, { projectId: ids.p });
    await ok("POST", `/api/scenes/${scene}/characters`, { characterId: c });
    const s1 = (await ok("POST", `/api/scenes/${scene}/shots`, { title: "P1" })).shot.id;
    await ok("POST", `/api/shots/${s1}/characters`, { characterId: c, screenPosition: "center" });
    await ok("POST", `/api/shots/${s1}/beats`, { kind: "line", characterId: c, line: { text: "Bonsoir.", lipSync: "voice_over", audio: { assetId: ids["a.wav"] } } });
    await ok("POST", `/api/scenes/${scene}/shots`, { title: "P2" });
    let p = await ok("POST", `/api/scenes/${scene}/productions`, {});
    await ok("POST", `/api/productions/${p.production.id}/confirm`);
    expect(await err("POST", `/api/productions/${p.production.id}/timeline`)).toEqual({ status: 409, error: "nothing_to_edit" });
    const { ProductionEngine } = await import("../src/lib/production.js");
    const prod = new ProductionEngine({ db: env.app.dramaContext.db });
    await prod.drain();
    p = await ok("GET", `/api/productions/${p.production.id}`);
    for (const t of p.tasks.filter((x: { kind: string }) => x.kind === "video")) {
      await ok("POST", `/api/production-tasks/${t.id}/provide`, { asset: { assetId: ids["clip-a.mp4"] } });
      await ok("POST", `/api/production-tasks/${t.id}/validate`);
    }
    for (let i = 0; i < 4; i++) { await prod.drain(); await media.drain(); }
    p = await ok("GET", `/api/productions/${p.production.id}`);
    const mix = p.tasks.find((x: { kind: string }) => x.kind === "mix");
    await ok("POST", `/api/production-tasks/${mix.id}/validate`);
    const d = await ok("POST", `/api/productions/${p.production.id}/timeline`);
    expect(d.timeline.data.video).toHaveLength(2);
    expect(d.timeline.data.video[0].source.assetId).toBe(mix.active?.asset?.id ?? mix.candidate.asset.id);
    expect(d.timeline.data.subtitles.map((s: { text: string }) => s.text)).toEqual(["Bonsoir."]);
    expect(d.timeline.productionId).toBe(p.production.id);
  });
  it("Sound Lab : nettoyage d'un audio bruité (débruitage, graves, volume) → nouveau fichier, original intact", async () => {
    const before = await sha(ids["noisy.wav"]);
    const j = (await ok("POST", "/api/media-jobs", { idempotencyKey: "fc-clean-000001", spec: { op: "clean_audio", source: { assetId: ids["noisy.wav"] }, options: { denoise: true, highpassHz: 80, trimSilence: true, normalize: true } } })).job;
    await media.drain();
    const done = (await ok("GET", `/api/media-jobs/${j.id}`)).job;
    expect(done.status).toBe("completed");
    const i = await probe(await fileOf(done.output.id), "/tmp", LIMITS);
    expect(i.audio).toMatchObject({ codec: "pcm_s16le", sampleRate: 48000 });
    expect(i.durationMs!).toBeLessThan(2500); // silence de fin retiré
    expect(await sha(ids["noisy.wav"])).toBe(before);
  });
  it("métadonnées : catégorie, licence, favori ; filtres de la bibliothèque ; isolation", async () => {
    await ok("PATCH", `/api/assets/${ids["music.wav"]}`, { category: "music", license: "Créée dans le studio", isFavorite: true, description: "Thème du café" });
    await ok("PATCH", `/api/assets/${ids["sfx.wav"]}`, { category: "sfx" });
    expect((await ok("GET", "/api/assets?kind=audio&category=music")).items.map((a: { id: string }) => a.id)).toEqual([ids["music.wav"]]);
    expect((await ok("GET", "/api/assets?favorite=true")).items.map((a: { id: string }) => a.id)).toEqual([ids["music.wav"]]);
    expect((await err("PATCH", `/api/assets/${ids["music.wav"]}`, { category: "virus" })).status).toBe(400);
    expect((await err("PATCH", `/api/assets/${ids["music.wav"]}`, {})).status).toBe(400);
    expect((await err("PATCH", `/api/assets/${ids["music.wav"]}`, { name: "pris" }, B)).status).toBe(404);
    expect((await err("GET", `/api/timelines/${ids.tl}`, undefined, B)).status).toBe(404);
    expect((await err("PUT", `/api/timelines/${ids.tl}`, { data: timeline(), baseRevision: 3 }, B)).status).toBe(404);
    expect((await err("POST", `/api/timelines/${ids.tl}/render`, {}, B)).status).toBe(404);
    expect((await ok("GET", "/api/timelines", undefined, B)).items).toEqual([]);
  });
  it("aucune connexion réseau", () => { expect(guard().blocked).toEqual([]); });
});
