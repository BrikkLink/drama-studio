/**
 * Phase 4.10 — graphe de production d'une scène. Vrai worker média (FFmpeg local), aucun fournisseur, aucun réseau.
 * Couvre : plan présenté puis confirmé, dépendances, fichiers fournis, audio de réplique repris, contrôle lip sync,
 * pose des voix, assemblage, rendu final sous-titré, validations humaines, résultats actifs / remplacés,
 * refaire UN plan sans refaire les autres (critère 12), échec isolé, changement d'audio suivi, garde-fous, isolation.
 */
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { probe } from "@drama/media-engine";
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
const sqlErr = async (q: string, p: unknown[] = []) => { try { await env.pool.query(q, p); return null; } catch (e) { return (e as { constraint?: string }).constraint ?? String(e); } };
const LIMITS = { timeoutMs: 60_000, maxMemoryMb: 3072, threads: 2, maxOutputBytes: 200 * 1024 * 1024 };
type Detail = { production: { id: string; status: string; warnings: string[] }; tasks: Array<{ id: string; key: string; kind: string; status: string; stale: boolean; lastErrorMessage: string | null; mediaJobId: string | null; active: null | { id: string; version: number; origin: string; asset: null | { id: string; version: number } }; candidate: null | { id: string; asset: null | { id: string; version: number } }; history: Array<{ status: string }> }> };
let media: MediaEngine; let prod: ProductionEngine;
/** Fait tourner les deux moteurs jusqu'au repos (nouvelles instances = « après redémarrage »). */
const drive = async () => { for (let i = 0; i < 30; i++) { const a = await prod.drain(); const b = await media.drain(); if (!a && !b) return; } };
const get = async (id: string) => (await ok("GET", `/api/productions/${id}`)) as Detail;
const task = (d: Detail, suffix: string) => d.tasks.find((t) => t.key.endsWith(suffix))!;

beforeAll(async () => {
  guard().blocked.length = 0;
  env = await setupTestEnv({ GENERATION_RATE_LIMIT_PER_MIN: "100000", RATE_LIMIT_PER_MIN: "100000" });
  call = caller(env.app);
  const ctx = env.app.dramaContext;
  media = new MediaEngine({ db: ctx.db, storage: ctx.storage, importer: ctx.importer, workDir: path.join(ctx.config.STORAGE_DIR, "media-work"), leaseMs: 120_000, backoffMs: [0, 0], limits: LIMITS });
  prod = new ProductionEngine({ db: ctx.db });
  A = await register(env.app, "a@example.com");
  B = await register(env.app, "b@example.com");
  for (const f of ["clip-a.mp4", "clip-b.mp4", "a.wav", "corrupt.mp4"]) ids[f] = await upload(env.app, A, f);
  ids.videoB = await upload(env.app, B, "clip-b.mp4");
  ids.p = (await ok("POST", "/api/projects", { name: "Série" })).project.id;
  const se = (await ok("POST", `/api/projects/${ids.p}/seasons`, { number: 1 })).season.id;
  ids.ep = (await ok("POST", `/api/seasons/${se}/episodes`, { number: 1, title: "E1" })).episode.id;
  for (const n of ["Lina", "Sami"]) {
    ids[n] = (await ok("POST", "/api/characters", { name: n })).character.id;
    await ok("POST", `/api/characters/${ids[n]}/projects`, { projectId: ids.p });
  }
  const seq = (await ok("POST", `/api/episodes/${ids.ep}/sequences`, { title: "S" })).sequence.id;
  ids.scene = (await ok("POST", `/api/sequences/${seq}/scenes`, { title: "Le café" })).scene.id;
  ids.empty = (await ok("POST", `/api/sequences/${seq}/scenes`, { title: "Vide" })).scene.id;
  for (const n of ["Lina", "Sami"]) await ok("POST", `/api/scenes/${ids.scene}/characters`, { characterId: ids[n] });
  ids.shot1 = (await ok("POST", `/api/scenes/${ids.scene}/shots`, { title: "Dialogue", durationMs: 3000 })).shot.id;
  await ok("POST", `/api/shots/${ids.shot1}/characters`, { characterId: ids.Lina, screenPosition: "left" });
  await ok("POST", `/api/shots/${ids.shot1}/characters`, { characterId: ids.Sami, screenPosition: "right" });
  ids.lineLina = (await ok("POST", `/api/shots/${ids.shot1}/beats`, { kind: "line", characterId: ids.Lina, line: { text: "Tu es en retard.", audio: { assetId: ids["a.wav"] } } })).beatId;
  ids.lineSami = (await ok("POST", `/api/shots/${ids.shot1}/beats`, { kind: "line", characterId: ids.Sami, line: { text: "Le bus !", lipSync: "off_screen" } })).beatId;
  ids.shot2 = (await ok("POST", `/api/scenes/${ids.scene}/shots`, { title: "Silence", durationMs: 2000 })).shot.id;
  await ok("POST", `/api/shots/${ids.shot2}/characters`, { characterId: ids.Lina, screenPosition: "center" });
});
afterAll(async () => { await env?.close(); });

describe("Plan de production : présenté, puis confirmé", () => {
  it("aperçu : étapes par plan et par scène, dépendances, ressources manquantes, coût 0 €", async () => {
    const plan = await ok("GET", `/api/scenes/${ids.scene}/production-plan`);
    const keys = plan.tasks.map((t: { key: string }) => t.key.replace(/shot:[^:]+:/, "S:").replace(/:[0-9a-f-]{36}$/, ""));
    expect(keys).toEqual(["S:video", "S:voice", "S:voice", "S:lipsync", "S:mix", "S:video", "scene:assembly", "scene:render"]);
    const mix = plan.tasks.find((t: { key: string }) => t.key.endsWith(":mix"));
    expect(mix.dependsOn).toHaveLength(3);
    expect(plan.warnings.join(" ")).toContain("sans fichier audio");
    expect(plan.cost).toEqual({ estimated: 0, currency: "EUR" });
  });
  it("une scène sans plan ne se produit pas ; rien ne s'exécute avant confirmation", async () => {
    expect(await err("POST", `/api/scenes/${ids.empty}/productions`, {})).toEqual({ status: 409, error: "no_shots" });
    const d = (await ok("POST", `/api/scenes/${ids.scene}/productions`, { settings: { format: { aspect: "9:16", resolution: 1080, fps: 25, codec: "h264" } } })) as Detail;
    ids.prod = d.production.id;
    expect(d.production.status).toBe("draft");
    expect(await err("POST", `/api/scenes/${ids.scene}/productions`, {})).toEqual({ status: 409, error: "production_open" });
    await drive();
    expect((await get(ids.prod)).tasks.every((t) => t.status === "blocked")).toBe(true);
    expect(await err("POST", `/api/production-tasks/${task(d, ":video").id}/provide`, { asset: { assetId: ids["clip-a.mp4"] } })).toEqual({ status: 409, error: "production_not_confirmed" });
    expect((await ok("POST", `/api/productions/${ids.prod}/confirm`)).production.status).toBe("running");
  });
});

describe("Exécution, validations humaines, résultats", () => {
  it("après confirmation : vidéos à fournir, audio de la réplique repris tout seul, lip sync en attente de la piste", async () => {
    await drive();
    const d = await get(ids.prod);
    expect(d.tasks.filter((t) => t.kind === "video").map((t) => t.status)).toEqual(["needs_input", "needs_input"]);
    const lina = task(d, `voice:${ids.lineLina}`);
    expect(lina).toMatchObject({ status: "validated", active: { origin: "line_audio" } });
    expect(task(d, `voice:${ids.lineSami}`).status).toBe("needs_input");
    expect(task(d, `lipsync:${ids.lineLina}`)).toMatchObject({ status: "needs_input", lastErrorMessage: expect.stringContaining("piste labiale") });
    expect(task(d, ":mix").status).toBe("blocked");
  });
  it("fournir : type de fichier contrôlé, résultat à valider, puis actif", async () => {
    let d = await get(ids.prod);
    const v1 = task(d, `${ids.shot1}:video`); const v2 = task(d, `${ids.shot2}:video`); const sami = task(d, `voice:${ids.lineSami}`);
    expect(await err("POST", `/api/production-tasks/${v1.id}/provide`, { asset: { assetId: ids["a.wav"] } })).toEqual({ status: 400, error: "wrong_media_kind" });
    expect(await err("POST", `/api/production-tasks/${task(d, ":mix").id}/provide`, { asset: { assetId: ids["clip-a.mp4"] } })).toEqual({ status: 409, error: "not_provided_kind" });
    d = await ok("POST", `/api/production-tasks/${v1.id}/provide`, { asset: { assetId: ids["clip-a.mp4"] } });
    expect(task(d, `${ids.shot1}:video`)).toMatchObject({ status: "awaiting_validation", candidate: { asset: { id: ids["clip-a.mp4"] } }, active: null });
    await ok("POST", `/api/production-tasks/${v1.id}/validate`);
    await ok("POST", `/api/production-tasks/${v2.id}/provide`, { asset: { assetId: ids["clip-b.mp4"] } });
    await ok("POST", `/api/production-tasks/${v2.id}/validate`);
    await ok("POST", `/api/production-tasks/${sami.id}/provide`, { asset: { assetId: ids["a.wav"] } });
    d = await ok("POST", `/api/production-tasks/${sami.id}/validate`);
    expect(task(d, `voice:${ids.lineSami}`)).toMatchObject({ status: "validated", active: { origin: "provided", version: 1 } });
    expect(await err("POST", `/api/production-tasks/${sami.id}/validate`)).toEqual({ status: 409, error: "nothing_to_validate" });
  });
  it("pose des voix : lancée seulement quand vidéo + voix sont validées ; résultat à valider ; la scène attend le lip sync", async () => {
    await drive();
    let d = await get(ids.prod);
    expect(task(d, ":mix")).toMatchObject({ status: "awaiting_validation" });
    const mixFile = await probe(env.app.dramaContext.storage.pathOf((await env.pool.query("select storage_key from asset_versions where asset_id = $1", [task(d, ":mix").candidate!.asset!.id])).rows[0].storage_key), "/tmp", LIMITS);
    expect(mixFile.audio).not.toBeNull();
    await ok("POST", `/api/production-tasks/${task(d, ":mix").id}/validate`);
    await drive();
    d = await get(ids.prod);
    expect(task(d, "scene:assembly").status).toBe("blocked");
    // Piste labiale validée dans l'éditeur de performance (4.8) → étape lip sync satisfaite automatiquement.
    const t = (await ok("POST", `/api/beats/${ids.lineLina}/lipsync-tracks`)).track.id;
    await ok("POST", `/api/lipsync-tracks/${t}/validate`);
    await drive();
    d = await get(ids.prod);
    expect(task(d, `lipsync:${ids.lineLina}`)).toMatchObject({ status: "validated", active: { origin: "lipsync_track" } });
    expect(task(d, "scene:assembly").status).toBe("awaiting_validation");
  });
  it("assemblage puis rendu final 1080 × 1920 avec sous-titres tirés des dialogues ; export validé → production terminée", async () => {
    let d = await ok("POST", `/api/production-tasks/${task(await get(ids.prod), "scene:assembly").id}/validate`) as Detail;
    await drive();
    d = await get(ids.prod);
    const render = task(d, "scene:render");
    expect(render.status).toBe("awaiting_validation");
    const job = (await ok("GET", `/api/media-jobs/${render.mediaJobId}`)).job;
    expect(job.spec.subtitles.map((c: { text: string }) => c.text)).toEqual(["Tu es en retard.", "Le bus !"]);
    const file = await probe(env.app.dramaContext.storage.pathOf((await env.pool.query("select storage_key from asset_versions where asset_id = $1", [render.candidate!.asset!.id])).rows[0].storage_key), "/tmp", LIMITS);
    expect(file.video).toMatchObject({ width: 1080, height: 1920 });
    expect(Math.abs((file.durationMs ?? 0) - 5000)).toBeLessThan(250);
    d = await ok("POST", `/api/production-tasks/${render.id}/validate`);
    await drive();
    expect((await get(ids.prod)).production.status).toBe("completed");
  });
});

describe("Refaire un seul plan (critère 12), changements suivis, échecs isolés", () => {
  it("nouvelle vidéo du plan 2 : seuls l'assemblage et le rendu sont refaits ; le plan 1 ne bouge pas ; l'ancien résultat reste", async () => {
    const before = await get(ids.prod);
    const mix1 = task(before, ":mix");
    const v2 = task(before, `${ids.shot2}:video`);
    let d = await ok("POST", `/api/production-tasks/${v2.id}/provide`, { asset: { assetId: ids["clip-a.mp4"] } }) as Detail;
    expect(d.production.status).toBe("completed");
    d = await ok("POST", `/api/production-tasks/${v2.id}/validate`);
    expect(d.production.status).toBe("running");
    expect(task(d, "scene:assembly")).toMatchObject({ status: "blocked", stale: true });
    expect(task(d, "scene:render")).toMatchObject({ status: "blocked", stale: true });
    expect(task(d, ":mix")).toMatchObject({ status: "validated", stale: false, mediaJobId: mix1.mediaJobId });
    expect(task(d, `${ids.shot2}:video`).history.map((h) => h.status)).toEqual(["active", "replaced"]);
    await drive();
    d = await get(ids.prod);
    await ok("POST", `/api/production-tasks/${task(d, "scene:assembly").id}/validate`);
    await drive();
    d = await ok("POST", `/api/production-tasks/${task(await get(ids.prod), "scene:render").id}/validate`);
    await drive();
    d = await get(ids.prod);
    expect(d.production.status).toBe("completed");
    expect(task(d, ":mix")).toMatchObject({ mediaJobId: mix1.mediaJobId, active: { id: mix1.active!.id } });
    expect(task(d, "scene:assembly").history.map((h) => h.status)).toEqual(["active", "replaced"]);
    expect((await env.pool.query("select count(*)::int as n from media_jobs where shot_id = $1 and op = 'mix_lines'", [ids.shot1])).rows[0].n).toBe(1);
  });
  it("audio d'une réplique changé après validation : la voix suit, la pose des voix et la suite sont à refaire", async () => {
    const other = await upload(env.app, A, "a.wav").then(async () => {
      // Un autre fichier audio : le WAV découpé par le worker média (contenu différent).
      const j = (await ok("POST", "/api/media-jobs", { idempotencyKey: "prod-test-trim-0001", spec: { op: "trim", source: { assetId: ids["a.wav"] }, startMs: 0, endMs: 600 } })).job;
      await media.drain();
      return (await ok("GET", `/api/media-jobs/${j.id}`)).job.output.id as string;
    });
    await ok("PATCH", `/api/beats/${ids.lineLina}`, { line: { audio: { assetId: other } } });
    await drive();
    const d = await get(ids.prod);
    expect(task(d, `voice:${ids.lineLina}`)).toMatchObject({ status: "validated", active: { origin: "line_audio", asset: { id: other } } });
    expect(task(d, ":mix").status).toBe("awaiting_validation");
    expect(task(d, "scene:assembly")).toMatchObject({ status: "blocked", stale: true });
    // La piste labiale de cette réplique est devenue obsolète (audio mesuré différent) : le lip sync le signale.
    expect(task(d, `lipsync:${ids.lineLina}`).status).toBe("needs_input");
  });
  it("échec d'une étape (vidéo corrompue) : seule la suite de ce plan est bloquée ; relance possible", async () => {
    const seq = (await ok("POST", `/api/episodes/${ids.ep}/sequences`, { title: "S2" })).sequence.id;
    const scene = (await ok("POST", `/api/sequences/${seq}/scenes`, { title: "Rue" })).scene.id;
    await ok("POST", `/api/scenes/${scene}/characters`, { characterId: ids.Lina });
    const s1 = (await ok("POST", `/api/scenes/${scene}/shots`, { title: "Cassé" })).shot.id;
    await ok("POST", `/api/shots/${s1}/characters`, { characterId: ids.Lina, screenPosition: "off_screen" });
    await ok("POST", `/api/shots/${s1}/beats`, { kind: "line", characterId: ids.Lina, line: { text: "Allô ?", lipSync: "voice_over", audio: { assetId: ids["a.wav"] } } });
    const s2 = (await ok("POST", `/api/scenes/${scene}/shots`, { title: "Sain" })).shot.id;
    let d = await ok("POST", `/api/scenes/${scene}/productions`, {}) as Detail;
    await ok("POST", `/api/productions/${d.production.id}/confirm`);
    await drive();
    d = await get(d.production.id);
    await ok("POST", `/api/production-tasks/${task(d, `${s1}:video`).id}/provide`, { asset: { assetId: ids["corrupt.mp4"] } });
    await ok("POST", `/api/production-tasks/${task(d, `${s1}:video`).id}/validate`);
    await ok("POST", `/api/production-tasks/${task(d, `${s2}:video`).id}/provide`, { asset: { assetId: ids["clip-b.mp4"] } });
    await ok("POST", `/api/production-tasks/${task(d, `${s2}:video`).id}/validate`);
    await drive();
    d = await get(d.production.id);
    expect(task(d, `${s1}:mix`)).toMatchObject({ status: "failed", lastErrorMessage: expect.stringContaining("contrôle technique") });
    expect(task(d, `${s2}:video`).status).toBe("validated");
    expect(task(d, "scene:assembly").status).toBe("blocked");
    // Remplacer la vidéo du plan cassé puis refaire la pose des voix.
    await ok("POST", `/api/production-tasks/${task(d, `${s1}:video`).id}/redo`);
    await ok("POST", `/api/production-tasks/${task(d, `${s1}:video`).id}/provide`, { asset: { assetId: ids["clip-a.mp4"] } });
    await ok("POST", `/api/production-tasks/${task(d, `${s1}:video`).id}/validate`);
    await drive();
    d = await get(d.production.id);
    expect(task(d, `${s1}:mix`).status).toBe("awaiting_validation");
    await ok("POST", `/api/productions/${d.production.id}/cancel`);
  });
  it("rejeter un résultat calculé relance l'étape ; l'ancien candidat reste dans l'historique", async () => {
    let d = await get(ids.prod);
    const mix = task(d, ":mix");
    d = await ok("POST", `/api/production-tasks/${mix.id}/reject`);
    expect(task(d, ":mix").status).toBe("queued");
    await drive();
    d = await get(ids.prod);
    expect(task(d, ":mix").status).toBe("awaiting_validation");
    expect(task(d, ":mix").history.map((h) => h.status)).toEqual(["candidate", "rejected", "active"]);
  });
});

describe("Garde-fous, pause, isolation", () => {
  it("base : jamais supprimé, structure figée, contenu des résultats immuable, un seul actif, annulée = figée", async () => {
    const d = await get(ids.prod);
    const t = task(d, ":mix");
    expect(await sqlErr("delete from productions where id = $1", [ids.prod])).toBe("productions_frozen");
    expect(await sqlErr("delete from production_tasks where id = $1", [t.id])).toBe("production_tasks_frozen");
    expect(await sqlErr("update production_tasks set depends_on = '[]' where id = $1", [t.id])).toBe("production_tasks_frozen");
    expect(await sqlErr("update production_results set asset_version_id = null, data = '{}' where id = $1", [t.active!.id])).toBe("production_results_frozen");
    expect(await sqlErr("update production_results set status = 'candidate' where id = $1", [t.active!.id])).toBe("production_results_frozen");
    expect(await sqlErr("update productions set settings = '{}' where id = $1", [ids.prod])).toBe("productions_frozen");
    expect(await sqlErr("insert into production_results (task_id, version, data, origin, status) values ($1, 99, '{}', 'provided', 'active')", [t.id])).toBe("production_results_one_active");
    expect(await sqlErr("update production_events set note = 'x' where production_id = $1", [ids.prod])).toMatch(/append|ajout/i);
    const ev = await env.pool.query("select actor, to_status from production_events where production_id = $1 and task_id is null order by at", [ids.prod]);
    expect(ev.rows.slice(0, 2)).toEqual([{ actor: "utilisateur", to_status: "running" }, { actor: "utilisateur", to_status: "completed" }]);
  });
  it("pause : plus rien n'avance ; reprise : la production continue", async () => {
    await ok("POST", `/api/productions/${ids.prod}/pause`);
    const d = await get(ids.prod);
    await ok("POST", `/api/production-tasks/${task(d, ":mix").id}/validate`);
    const t = (await ok("POST", `/api/beats/${ids.lineLina}/lipsync-tracks`)).track.id;
    await ok("POST", `/api/lipsync-tracks/${t}/validate`);
    await drive();
    let p = await get(ids.prod);
    expect(task(p, `lipsync:${ids.lineLina}`).status).toBe("needs_input");
    expect(task(p, "scene:assembly").status).toBe("blocked");
    await ok("POST", `/api/productions/${ids.prod}/resume`);
    await drive();
    p = await get(ids.prod);
    expect(task(p, `lipsync:${ids.lineLina}`).status).toBe("validated");
    expect(task(p, "scene:assembly").status).toBe("awaiting_validation");
  });
  it("isolation : production, étapes et scène d'un autre compte introuvables ; fichier d'un autre compte refusé", async () => {
    const d = await get(ids.prod);
    expect((await err("GET", `/api/productions/${ids.prod}`, undefined, B)).status).toBe(404);
    expect((await err("POST", `/api/productions/${ids.prod}/pause`, undefined, B)).status).toBe(404);
    expect((await err("POST", `/api/production-tasks/${task(d, ":video").id}/provide`, { asset: { assetId: ids.videoB } }, B)).status).toBe(404);
    expect((await err("POST", `/api/production-tasks/${task(d, `${ids.shot2}:video`).id}/redo`, undefined, B)).status).toBe(404);
    expect((await err("POST", `/api/scenes/${ids.scene}/productions`, {}, B)).status).toBe(404);
    expect((await err("GET", `/api/scenes/${ids.scene}/production-plan`, undefined, B)).status).toBe(404);
    expect((await err("POST", `/api/production-tasks/${task(d, `${ids.shot2}:video`).id}/provide`, { asset: { assetId: ids.videoB } })).status).toBe(404);
  });
  it("aucune connexion réseau", () => { expect(guard().blocked).toEqual([]); });
});
