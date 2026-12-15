/**
 * Phase 4.9 — worker média. VRAI FFmpeg local sur de petits fichiers de test ; aucun réseau, aucun fournisseur.
 * Couvre : opérations fermées (contrôle, découpe, pose des répliques, assemblage, rendu final + sous-titres),
 * contrôles techniques (format, durée, audio, corruption, décalage), originaux jamais modifiés, Asset Vault,
 * isolation, idempotence, garde-fous SQL, reprise après panne, annulation, relance, limites (temps, mémoire, taille),
 * injection impossible.
 */
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mediaStats, probe } from "@drama/media-engine";
import { evaluateQc, outputSize, toSrt } from "@drama/shared";
import { MediaCrash, MediaEngine } from "../src/lib/media-engine.js";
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
const LIMITS = { timeoutMs: 60_000, maxMemoryMb: 3072, threads: 2, maxOutputBytes: 200 * 1024 * 1024 };
const engine = (extra: Partial<ConstructorParameters<typeof MediaEngine>[0]> = {}) => {
  const ctx = env.app.dramaContext;
  return new MediaEngine({ db: ctx.db, storage: ctx.storage, importer: ctx.importer, workDir: path.join(ctx.config.STORAGE_DIR, "media-work"),
    leaseMs: 120_000, backoffMs: [0, 0], limits: LIMITS, ...extra });
};
let n = 0;
const key = () => `media-test-${(++n).toString().padStart(6, "0")}`;
const create = async (spec: unknown, extra: Record<string, unknown> = {}, cookie = A) => (await ok("POST", "/api/media-jobs", { idempotencyKey: key(), spec, ...extra }, cookie)).job;
const runJob = async (spec: unknown, extra: Record<string, unknown> = {}) => {
  const j = await create(spec, extra);
  await engine().drain();
  return (await ok("GET", `/api/media-jobs/${j.id}`)).job;
};
const versionRow = async (assetId: string) => (await env.pool.query("select v.*, a.source_provider from asset_versions v join assets a on a.id = v.asset_id where a.id = $1 order by version", [assetId])).rows;
const fileOf = async (assetId: string) => env.app.dramaContext.storage.pathOf((await versionRow(assetId))[0].storage_key);
const probeAsset = async (assetId: string) => probe(await fileOf(assetId), "/tmp", LIMITS);

beforeAll(async () => {
  guard().blocked.length = 0;
  env = await setupTestEnv({ GENERATION_RATE_LIMIT_PER_MIN: "100000", RATE_LIMIT_PER_MIN: "100000" });
  call = caller(env.app);
  A = await register(env.app, "a@example.com");
  B = await register(env.app, "b@example.com");
  for (const f of ["clip-a.mp4", "clip-b.mp4", "a.wav", "img.png", "corrupt.mp4", "broken.mp4"]) ids[f] = await upload(env.app, A, f);
  ids.clipB_ofB = await upload(env.app, B, "clip-b.mp4");
  ids.p = (await ok("POST", "/api/projects", { name: "Série" })).project.id;
  ids.pB = (await ok("POST", "/api/projects", { name: "Série B" }, B)).project.id;
});
afterAll(async () => { await env?.close(); });

describe("Fonctions pures : contrôle technique et sous-titres", () => {
  const info = (o: Partial<{ w: number; h: number; dur: number; audio: boolean; aStart: number }> = {}) => ({
    container: "mp4", durationMs: o.dur ?? 3000, sizeBytes: 1, bitRate: 1,
    video: { codec: "h264", width: o.w ?? 1080, height: o.h ?? 1920, fps: 25, pixFmt: "yuv420p", startMs: 0, durationMs: o.dur ?? 3000 },
    audio: o.audio === false ? null : { codec: "aac", sampleRate: 48000, channels: 2, startMs: o.aStart ?? 0, durationMs: o.dur ?? 3000 },
  });
  it("1080 × 1920 en 9:16 ; format, durée, audio manquant, corruption, décalage audio/vidéo", () => {
    expect(outputSize("9:16", 1080)).toEqual({ width: 1080, height: 1920 });
    expect(outputSize("16:9", 720)).toEqual({ width: 1280, height: 720 });
    expect(outputSize("1:1", 1080)).toEqual({ width: 1080, height: 1080 });
    expect(evaluateQc(info(), 0, { width: 1080, height: 1920, aspect: "9:16", audio: "required" }).ok).toBe(true);
    const bad = evaluateQc(info({ w: 1920, h: 1080, audio: false, dur: 900 }), 3, { aspect: "9:16", audio: "required", minDurationMs: 1000 });
    expect(bad.ok).toBe(false);
    expect(bad.checks.filter((c) => c.level === "error").map((c) => c.code).sort()).toEqual(["aspect", "audio_missing", "corrupted", "too_short"]);
    expect(evaluateQc(info({ aStart: 120 }), 0).checks.find((c) => c.code === "av_offset")?.level).toBe("error");
    expect(evaluateQc(info({ aStart: 30 }), 0).checks.find((c) => c.code === "av_offset")?.level).toBe("ok");
  });
  it("SRT : ordre, horodatage, aucun balisage ni caractère dangereux transmis", () => {
    const s = toSrt([{ startMs: 3_723_004, endMs: 3_724_000, text: "B" }, { startMs: 0, endMs: 1500, text: "A {\\an8}<b>x</b>" }]);
    expect(s).toBe("1\n00:00:00,000 --> 00:00:01,500\nA an8b>x/b>\n\n2\n01:02:03,004 --> 01:02:04,000\nB\n");
  });
});

describe("Opérations réelles (FFmpeg local)", () => {
  it("capacités : FFmpeg présent, liste fermée d'opérations, limites", async () => {
    const c = await ok("GET", "/api/media/capabilities");
    expect(c.ffmpeg).toMatch(/^ffmpeg version/);
    expect(c.operations.map((o: { id: string }) => o.id)).toEqual(["check", "analyze", "render_timeline", "clean_audio", "trim", "mix_lines", "assemble", "render_final"]);
    expect(c.limits).toMatchObject({ threads: 2, maxMemoryMb: 3072 });
  });

  it("contrôle technique : fichier sain, format non respecté, fichier corrompu, fichier illisible", async () => {
    const good = await runJob({ op: "check", source: { assetId: ids["clip-a.mp4"] } });
    expect(good.status).toBe("completed");
    expect(good.result.qc).toMatchObject({ ok: true, info: { video: { width: 320, height: 180 }, audio: { codec: "aac" } } });
    expect(good.output).toBeNull();
    const vertical = await runJob({ op: "check", source: { assetId: ids["clip-a.mp4"] }, expect: { aspect: "9:16", audio: "required" } });
    expect(vertical.status).toBe("completed");
    expect(vertical.result.qc.ok).toBe(false);
    expect(vertical.result.qc.checks.find((c: { code: string }) => c.code === "aspect").level).toBe("error");
    const corrupt = await runJob({ op: "check", source: { assetId: ids["corrupt.mp4"] } });
    expect(corrupt.result.qc.ok).toBe(false);
    expect(corrupt.result.qc.decodeErrors).toBeGreaterThan(0);
    const broken = await runJob({ op: "check", source: { assetId: ids["broken.mp4"] } });
    // Fichier tronqué : en-tête lisible, décodage en erreur → contrôle terminé, verdict « défectueux ».
    expect(broken.status).toBe("completed");
    expect(broken.result.qc.ok).toBe(false);
    expect(broken.result.qc.checks.find((c: { code: string }) => c.code === "corrupted").level).toBe("error");
  });

  it("découpe : nouvelle ressource dans l'Asset Vault, original intact octet pour octet", async () => {
    const before = await versionRow(ids["clip-a.mp4"]);
    const shaBefore = createHash("sha256").update(await readFile(await fileOf(ids["clip-a.mp4"]))).digest("hex");
    const j = await runJob({ op: "trim", source: { assetId: ids["clip-a.mp4"] }, startMs: 500, endMs: 2000 }, { projectId: ids.p });
    expect(j.status).toBe("completed");
    expect(j.output.duplicate).toBe(false);
    const out = await versionRow(j.output.id);
    expect(out[0]).toMatchObject({ source_provider: "media-engine/trim", format: "mp4" });
    expect(Math.abs(out[0].duration_ms - 1500)).toBeLessThan(150);
    expect(await versionRow(ids["clip-a.mp4"])).toEqual(before);
    expect(createHash("sha256").update(await readFile(await fileOf(ids["clip-a.mp4"]))).digest("hex")).toBe(shaBefore);
    expect(shaBefore).toBe(before[0].sha256);
    const asset = (await ok("GET", `/api/assets/${j.output.id}`)).asset ?? (await ok("GET", `/api/assets/${j.output.id}`));
    expect(JSON.stringify(asset)).toContain("media-engine/trim");
  });

  it("pose d'une réplique sur une vidéo muette : son présent, durée de la vidéo conservée, image copiée", async () => {
    const j = await runJob({ op: "mix_lines", video: { assetId: ids["clip-b.mp4"] }, lines: [{ audio: { assetId: ids["a.wav"] }, atMs: 400 }] });
    expect(j.status).toBe("completed");
    const i = await probeAsset(j.output.id);
    expect(i.audio).not.toBeNull();
    expect(i.video).toMatchObject({ width: 240, height: 240, codec: "h264" });
    expect(Math.abs((i.durationMs ?? 0) - 2000)).toBeLessThan(150);
    expect(j.result.qc.ok).toBe(true);
  });

  it("réplique trop longue pour la vidéo : avertie et coupée, jamais de vidéo rallongée", async () => {
    const j = await runJob({ op: "mix_lines", video: { assetId: ids["clip-b.mp4"] }, lines: [{ audio: { assetId: ids["a.wav"] }, atMs: 1800 }] });
    expect(j.status).toBe("completed");
    expect(j.result.warnings.join(" ")).toContain("dépasse la fin de la vidéo");
    expect(Math.abs(((await probeAsset(j.output.id)).durationMs ?? 0) - 2000)).toBeLessThan(150);
  });

  it("assemblage d'une scène en 9:16 720p : clips de formats différents normalisés, silence ajouté au clip muet", async () => {
    const j = await runJob({ op: "assemble", clips: [{ source: { assetId: ids["clip-a.mp4"] } }, { source: { assetId: ids["clip-b.mp4"] }, startMs: 200, endMs: 1700 }],
      format: { aspect: "9:16", resolution: 720, fps: 25, codec: "h264" } });
    expect(j.status).toBe("completed");
    const i = await probeAsset(j.output.id);
    expect(i.video).toMatchObject({ width: 720, height: 1280, fps: 25 });
    expect(i.audio).not.toBeNull();
    expect(Math.abs((i.durationMs ?? 0) - 4500)).toBeLessThan(200);
    expect(j.result.warnings.join(" ")).toContain("pas de son");
  });

  it("rendu final vertical 1080 × 1920 avec sous-titres incrustés (critère 14) ; texte jamais dans la commande", async () => {
    const evil = "Il a dit : 'stop' [x]; ,force_style=drawtext=text=pwn";
    const j = await runJob({ op: "render_final", source: { assetId: ids["clip-a.mp4"] }, format: { aspect: "9:16", resolution: 1080, fps: 25, codec: "h264" },
      subtitles: [{ startMs: 0, endMs: 1500, text: evil }, { startMs: 5000, endMs: 6000, text: "après la fin" }] });
    expect(j.status).toBe("completed");
    expect(j.result.qc.ok).toBe(true);
    expect(j.result.warnings.join(" ")).toContain("après la fin de la vidéo");
    const i = await probeAsset(j.output.id);
    expect(i.video).toMatchObject({ width: 1080, height: 1920, codec: "h264" });
    expect(mediaStats.history.length).toBeGreaterThan(0);
    expect(mediaStats.history.some((h) => h.args.includes("-filter_complex") && h.args.join(" ").includes("subtitles=subs.srt"))).toBe(true);
    for (const h of mediaStats.history) {
      expect(["ffmpeg", "ffprobe"]).toContain(h.cmd);
      expect(h.args.join(" ")).not.toContain("stop");
    }
  });

  it("rendu H.265 16:9 avec sous-titres en piste séparée (mov_text)", async () => {
    const j = await runJob({ op: "render_final", source: { assetId: ids["clip-b.mp4"] }, format: { aspect: "16:9", resolution: 720, fps: 24, codec: "h265" },
      subtitles: [{ startMs: 0, endMs: 900, text: "Salut" }], burnSubtitles: false, loudnessNormalize: false });
    expect(j.status).toBe("completed");
    const i = await probeAsset(j.output.id);
    expect(i.video).toMatchObject({ width: 1280, height: 720, codec: "hevc" });
    const streams = JSON.stringify((await versionRow(j.output.id))[0].metadata);
    expect(streams).toContain("subtitle");
  });
});

describe("Sécurité, isolation, idempotence", () => {
  it("liste fermée : opération inconnue, champ en trop, valeurs hors bornes → 400", async () => {
    expect((await err("POST", "/api/media-jobs", { idempotencyKey: key(), spec: { op: "shell", cmd: "rm -rf /" } })).status).toBe(400);
    expect((await err("POST", "/api/media-jobs", { idempotencyKey: key(), spec: { op: "check", source: { assetId: ids["clip-a.mp4"] }, args: ["-y"] } })).status).toBe(400);
    expect((await err("POST", "/api/media-jobs", { idempotencyKey: key(), spec: { op: "render_final", source: { assetId: ids["clip-a.mp4"] }, format: { aspect: "4:3" } } })).status).toBe(400);
    expect((await err("POST", "/api/media-jobs", { idempotencyKey: key(), spec: { op: "trim", source: { assetId: ids["clip-a.mp4"] }, startMs: 100, endMs: 150 } })).status).toBe(400);
  });
  it("type de média : un audio n'est pas un clip, une image n'est pas une vidéo", async () => {
    expect(await err("POST", "/api/media-jobs", { idempotencyKey: key(), spec: { op: "assemble", clips: [{ source: { assetId: ids["a.wav"] } }], format: {} } }))
      .toEqual({ status: 400, error: "wrong_media_kind" });
    expect((await err("POST", "/api/media-jobs", { idempotencyKey: key(), spec: { op: "render_final", source: { assetId: ids["img.png"] }, format: {} } })).error).toBe("wrong_media_kind");
  });
  it("isolation : fichiers, projet et tâches d'un autre compte introuvables", async () => {
    expect((await err("POST", "/api/media-jobs", { idempotencyKey: key(), spec: { op: "check", source: { assetId: ids.clipB_ofB } } })).status).toBe(404);
    expect((await err("POST", "/api/media-jobs", { idempotencyKey: key(), projectId: ids.pB, spec: { op: "check", source: { assetId: ids["clip-a.mp4"] } } })).status).toBe(404);
    const mine = await create({ op: "check", source: { assetId: ids["clip-a.mp4"] } });
    expect((await err("GET", `/api/media-jobs/${mine.id}`, undefined, B)).status).toBe(404);
    expect((await err("POST", `/api/media-jobs/${mine.id}/cancel`, undefined, B)).status).toBe(404);
    expect((await ok("GET", "/api/media-jobs", undefined, B)).items).toEqual([]);
    await engine().drain();
  });
  it("idempotence : même clé + même demande → rejoué ; même clé + autre demande → 409", async () => {
    const k = key();
    const spec = { op: "check", source: { assetId: ids["clip-a.mp4"] } };
    const a = await call(A, "POST", "/api/media-jobs", { idempotencyKey: k, spec });
    const b = await call(A, "POST", "/api/media-jobs", { idempotencyKey: k, spec });
    expect([a.statusCode, b.statusCode]).toEqual([201, 200]);
    expect(b.json().job.id).toBe(a.json().job.id);
    expect(await err("POST", "/api/media-jobs", { idempotencyKey: k, spec: { op: "check", source: { assetId: ids["clip-b.mp4"] } } })).toEqual({ status: 409, error: "idempotency_conflict" });
    await engine().drain();
  });
  it("garde-fous de la base : tâche terminée figée, jamais supprimée, transitions contrôlées, historique en ajout seul", async () => {
    const j = await runJob({ op: "check", source: { assetId: ids["clip-a.mp4"] } });
    expect(await sqlErr("update media_jobs set result = '{}' where id = $1", [j.id])).toBe("media_jobs_frozen");
    expect(await sqlErr("delete from media_jobs where id = $1", [j.id])).toBe("media_jobs_frozen");
    expect(await sqlErr("insert into media_jobs (owner_id, op, spec, input_version_ids, idempotency_key, request_hash, status) select owner_id, 'check', spec, input_version_ids, 'k-direct-0001', request_hash, 'running' from media_jobs where id = $1", [j.id])).toBe("media_jobs_transition");
    expect(await sqlErr("insert into media_jobs (owner_id, op, spec, input_version_ids, idempotency_key, request_hash) select owner_id, 'ffmpeg -i x', spec, input_version_ids, 'k-direct-0002', request_hash from media_jobs where id = $1", [j.id])).toBe("media_jobs_op");
    expect(await sqlErr("update media_job_events set note = 'x' where job_id = $1", [j.id])).toMatch(/append|ajout/i);
    const ev = (await ok("GET", `/api/media-jobs/${j.id}`)).events;
    expect(ev.map((e: { to: string }) => e.to)).toEqual(["pending", "running", "completed"]);
    expect(ev[0].actor).toBe("utilisateur");
    expect(ev[2].actor).toBe("worker");
  });
});

describe("Fiabilité : panne, reprise, annulation, relance, limites", () => {
  it("arrêt brutal après FFmpeg et avant l'enregistrement : reprise, UN seul fichier dans l'Asset Vault", async () => {
    const before = (await env.pool.query("select count(*)::int as n from assets where source_provider = 'media-engine/assemble'")).rows[0].n;
    const j = await create({ op: "assemble", clips: [{ source: { assetId: ids["clip-b.mp4"] } }], format: { aspect: "1:1", resolution: 720, fps: 24 } });
    const crashing = engine({ leaseMs: 61_000, fault: (p) => { if (p === "after_run") throw new MediaCrash(p); } });
    await expect(crashing.step()).rejects.toBeInstanceOf(MediaCrash);
    expect((await env.pool.query("select status, lease_owner from media_jobs where id = $1", [j.id])).rows[0]).toMatchObject({ status: "running", lease_owner: crashing.workerId });
    // Bail toujours valide : un autre travailleur ne la reprend pas.
    expect(await engine().step()).toBe(false);
    await env.pool.query("update media_jobs set lease_expires_at = now() - interval '1 second' where id = $1", [j.id]);
    await engine().drain();
    const done = (await ok("GET", `/api/media-jobs/${j.id}`)).job;
    expect(done).toMatchObject({ status: "completed", attemptCount: 2 });
    expect((await env.pool.query("select count(*)::int as n from assets where source_provider = 'media-engine/assemble'")).rows[0].n).toBe(before + 1);
  });
  it("annulation : en attente → annulée tout de suite ; pendant le traitement → aucun fichier enregistré", async () => {
    const p = await create({ op: "check", source: { assetId: ids["clip-a.mp4"] } });
    expect((await ok("POST", `/api/media-jobs/${p.id}/cancel`)).job.status).toBe("canceled");
    expect(await err("POST", `/api/media-jobs/${p.id}/cancel`)).toEqual({ status: 409, error: "job_finished" });
    const r = await create({ op: "trim", source: { assetId: ids["clip-b.mp4"] }, startMs: 0, endMs: 1000 });
    const e = engine({ fault: async (pt, job) => { if (pt === "after_run") await env.pool.query("update media_jobs set cancel_requested_at = now() where id = $1", [job.id]); } });
    await e.drain();
    const c = (await ok("GET", `/api/media-jobs/${r.id}`)).job;
    expect(c).toMatchObject({ status: "canceled", output: null });
  });
  it("entrée archivée après la création : la tâche échoue proprement (rien de deviné)", async () => {
    const tmp = await upload(env.app, A, "v.mp4");
    const j = await create({ op: "check", source: { assetId: tmp } });
    await ok("POST", `/api/assets/${tmp}/archive`);
    await engine().drain();
    expect((await ok("GET", `/api/media-jobs/${j.id}`)).job).toMatchObject({ status: "failed", lastErrorCode: "unreadable_input" });
  });
  it("délai dépassé : FFmpeg arrêté, relancé avec délai progressif, puis échec ; relance manuelle possible", async () => {
    const j = await create({ op: "render_final", source: { assetId: ids["clip-a.mp4"] }, format: { aspect: "9:16", resolution: 2160, fps: 30 } });
    const slow = engine({ leaseMs: 5_000, limits: { ...LIMITS, timeoutMs: 300 } });
    await slow.drain();
    const f = (await ok("GET", `/api/media-jobs/${j.id}`)).job;
    expect(f).toMatchObject({ status: "failed", lastErrorCode: "timeout", attemptCount: 2 });
    const r = (await ok("POST", `/api/media-jobs/${j.id}/retry`)).job;
    expect(r).toMatchObject({ status: "pending", maxAttempts: 3 });
    await engine().drain();
    expect((await ok("GET", `/api/media-jobs/${j.id}`)).job).toMatchObject({ status: "completed", attemptCount: 3 });
    expect(await err("POST", `/api/media-jobs/${j.id}/retry`)).toEqual({ status: 409, error: "not_failed" });
  });
  it("limite de mémoire (prlimit) : FFmpeg ne peut pas dépasser la mémoire autorisée", async () => {
    const j = await create({ op: "assemble", clips: [{ source: { assetId: ids["clip-a.mp4"] } }], format: { aspect: "9:16", resolution: 1080, fps: 25 } });
    await engine({ limits: { ...LIMITS, maxMemoryMb: 40 }, backoffMs: [0] }).drain();
    const f = (await ok("GET", `/api/media-jobs/${j.id}`)).job;
    expect(f.status).toBe("failed");
    expect(["media_failed", "unreadable_input"]).toContain(f.lastErrorCode);
  });
  it("taille de sortie plafonnée : un résultat à la limite est refusé, jamais enregistré tronqué", async () => {
    const j = await create({ op: "render_final", source: { assetId: ids["clip-a.mp4"] }, format: { aspect: "9:16", resolution: 1080, fps: 25 } });
    await engine({ limits: { ...LIMITS, maxOutputBytes: 30_000 } }).drain();
    expect((await ok("GET", `/api/media-jobs/${j.id}`)).job).toMatchObject({ status: "failed", lastErrorCode: "output_too_large", output: null });
  });
  it("aucune connexion réseau pendant toute la suite", () => {
    expect(guard().blocked).toEqual([]);
  });
});
