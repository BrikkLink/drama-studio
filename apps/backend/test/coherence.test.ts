/**
 * Phase 4.11 — contrôle de cohérence (couleurs, lumière, structure) face au jeu de référence d'une série.
 * Vrai FFmpeg local, aucun modèle téléchargé, aucun réseau. Ce n'est pas une reconnaissance de visage : testé et affiché.
 */
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { COHERENCE_NOTICE, evaluateCoherence, frameStats, hammingHex } from "@drama/shared";
import { MediaEngine } from "../src/lib/media-engine.js";
import { ProductionEngine } from "../src/lib/production.js";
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
let media: MediaEngine;
const check = async (assetId: string) => {
  const j = (await ok("POST", `/api/assets/${assetId}/coherence-check`, { projectId: ids.p })).job;
  await media.drain();
  return (await ok("GET", `/api/media-jobs/${j.id}`)).job.result.coherence;
};

beforeAll(async () => {
  guard().blocked.length = 0;
  env = await setupTestEnv({ GENERATION_RATE_LIMIT_PER_MIN: "100000", RATE_LIMIT_PER_MIN: "100000" });
  call = caller(env.app);
  const ctx = env.app.dramaContext;
  media = new MediaEngine({ db: ctx.db, storage: ctx.storage, importer: ctx.importer, workDir: path.join(ctx.config.STORAGE_DIR, "media-work"), leaseMs: 120_000, backoffMs: [0], limits: { timeoutMs: 60_000, maxMemoryMb: 3072, threads: 2, maxOutputBytes: 200e6 } });
  A = await register(env.app, "a@example.com");
  B = await register(env.app, "b@example.com");
  for (const f of ["clip-a.mp4", "clip-b.mp4", "clip-dark.mp4", "ref-a.png", "ref-b.png", "a.wav"]) ids[f] = await upload(env.app, A, f);
  ids.refB_ofB = await upload(env.app, B, "ref-b.png");
  ids.p = (await ok("POST", "/api/projects", { name: "Série" })).project.id;
  ids.pB = (await ok("POST", "/api/projects", { name: "B" }, B)).project.id;
});
afterAll(async () => { await env?.close(); });

describe("Mesures pures", () => {
  const img = (r: number, g: number, b: number) => { const a = new Uint8Array(64 * 64 * 3); for (let i = 0; i < 64 * 64; i++) { a[i * 3] = r; a[i * 3 + 1] = g; a[i * 3 + 2] = b; } return a; };
  it("même image = 100 % ; couleurs opposées = palette éloignée ; dHash stable", () => {
    const red = frameStats(img(220, 30, 30), 64, 64); const blue = frameStats(img(30, 30, 220), 64, 64);
    const same = evaluateCoherence([{ tMs: 0, stats: red }], [red], { palette: 0.55, light: 0.7, structure: 0 });
    expect(same.scores.palette).toBe(1);
    expect(same.verdict).toBe("ok");
    const diff = evaluateCoherence([{ tMs: 0, stats: red }], [blue], { palette: 0.55, light: 0.7, structure: 0 });
    expect(diff.scores.palette).toBe(0);
    expect(diff.verdict).toBe("drift");
    expect(diff.findings[0]).toContain("Palette");
    expect(hammingHex("ffff", "0000")).toBe(16);
    expect(same.notice).toBe(COHERENCE_NOTICE);
  });
  it("plusieurs références : chaque image est comparée à la plus proche ; aucune référence = dérive", () => {
    const red = frameStats(img(220, 30, 30), 64, 64); const blue = frameStats(img(30, 30, 220), 64, 64);
    expect(evaluateCoherence([{ tMs: 0, stats: blue }], [red, blue], { palette: 0.55, light: 0.7, structure: 0 }).scores.palette).toBe(1);
    expect(evaluateCoherence([{ tMs: 0, stats: blue }], [], { palette: 0.55, light: 0.7, structure: 0 }).verdict).toBe("drift");
  });
});

describe("Profil de la série et contrôles réels", () => {
  it("sans profil : contrôle refusé ; le profil accepte images et vidéos du compte, pas l'audio ni les fichiers d'un autre", async () => {
    expect(await err("POST", `/api/assets/${ids["clip-a.mp4"]}/coherence-check`, { projectId: ids.p })).toEqual({ status: 409, error: "no_coherence_profile" });
    expect((await err("PUT", `/api/projects/${ids.p}/coherence-profile`, { references: [{ assetId: ids["a.wav"] }] })).error).toBe("wrong_media_kind");
    expect((await err("PUT", `/api/projects/${ids.p}/coherence-profile`, { references: [{ assetId: ids.refB_ofB }] })).status).toBe(404);
    expect((await err("PUT", `/api/projects/${ids.pB}/coherence-profile`, { references: [{ assetId: ids["ref-a.png"] }] })).status).toBe(404);
    expect((await ok("PUT", `/api/projects/${ids.p}/coherence-profile`, { references: [{ assetId: ids["ref-a.png"] }], thresholds: { palette: 0.6, light: 0.75, structure: 0 } })).version).toBe(1);
    const g = await ok("GET", `/api/projects/${ids.p}/coherence-profile`);
    expect(g.profile).toMatchObject({ version: 1, thresholds: { palette: 0.6 }, references: [{ assetId: ids["ref-a.png"], kind: "image" }] });
  });
  it("vidéo issue de la référence : conforme ; vidéo sombre d'une autre palette : dérive signalée", async () => {
    const same = await check(ids["clip-a.mp4"]);
    expect(same.verdict).toBe("ok");
    expect(same.scores.palette).toBeGreaterThan(0.6);
    expect(same.frames).toHaveLength(5);
    expect(same.notice).toContain("pas une reconnaissance de visage");
    const dark = await check(ids["clip-dark.mp4"]);
    expect(dark.verdict).toBe("drift");
    expect(dark.scores.palette).toBeLessThan(same.scores.palette);
    expect(dark.findings.join(" ")).toMatch(/Palette|Lumière/);
  });
  it("modifier le profil : nouvelle version, l'ancienne reste dans le journal ; historique des contrôles d'un fichier", async () => {
    await ok("PUT", `/api/projects/${ids.p}/coherence-profile`, { references: [{ assetId: ids["ref-a.png"] }, { assetId: ids["ref-b.png"] }] });
    expect((await ok("GET", `/api/projects/${ids.p}/coherence-profile`)).profile.version).toBe(2);
    const log = await env.pool.query("select meta from activity_logs where action = 'coherence.profile_save' order by created_at");
    expect(log.rows[1].meta.previous).toMatchObject({ version: 1, thresholds: { palette: 0.6 } });
    const b = await check(ids["clip-b.mp4"]);
    expect(b.verdict).toBe("ok");
    expect((await ok("GET", `/api/assets/${ids["clip-a.mp4"]}/coherence-checks`)).items).toHaveLength(1);
    expect((await err("GET", `/api/assets/${ids["clip-a.mp4"]}/coherence-checks`, undefined, B)).status).toBe(404);
    expect((await err("GET", `/api/projects/${ids.p}/coherence-profile`, undefined, B)).status).toBe(404);
    expect((await err("POST", `/api/assets/${ids["clip-a.mp4"]}/coherence-check`, { projectId: ids.p }, B)).status).toBe(404);
  });
  it("graphe de production : chaque vidéo fournie est contrôlée automatiquement AVANT ta validation", async () => {
    const se = (await ok("POST", `/api/projects/${ids.p}/seasons`, { number: 1 })).season.id;
    const ep = (await ok("POST", `/api/seasons/${se}/episodes`, { number: 1, title: "E" })).episode.id;
    const seq = (await ok("POST", `/api/episodes/${ep}/sequences`, { title: "S" })).sequence.id;
    const scene = (await ok("POST", `/api/sequences/${seq}/scenes`, { title: "Sc" })).scene.id;
    await ok("POST", `/api/scenes/${scene}/shots`, { title: "P1" });
    let d = await ok("POST", `/api/scenes/${scene}/productions`, {});
    await ok("POST", `/api/productions/${d.production.id}/confirm`);
    const prod = new ProductionEngine({ db: env.app.dramaContext.db });
    await prod.drain();
    d = await ok("GET", `/api/productions/${d.production.id}`);
    const v = d.tasks.find((t: { kind: string }) => t.kind === "video");
    await ok("POST", `/api/production-tasks/${v.id}/provide`, { asset: { assetId: ids["clip-dark.mp4"] } });
    for (let i = 0; i < 4; i++) { await prod.drain(); await media.drain(); }
    d = await ok("GET", `/api/productions/${d.production.id}`);
    const vt = d.tasks.find((t: { kind: string }) => t.kind === "video");
    expect(vt.status).toBe("awaiting_validation");
    expect(vt.coherence).toMatchObject({ status: "completed", verdict: "drift" });
    // Le contrôle n'empêche pas de valider : il informe ; la décision reste humaine.
    await ok("POST", `/api/production-tasks/${vt.id}/validate`);
  });
  it("aucune connexion réseau", () => { expect(guard().blocked).toEqual([]); });
});
