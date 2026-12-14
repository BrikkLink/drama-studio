/**
 * Phase 4.3 — VRAIS redémarrages du backend : le serveur tourne dans un processus séparé (avec son moteur),
 * il est tué brutalement (SIGKILL) ou arrêté proprement (SIGTERM) au milieu du travail, puis relancé.
 * Le fournisseur simulé garde son état dans un fichier : il « survit » comme un service externe et compte ses exécutions.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { simulatedProviderStats } from "@drama/providers";
import { runMigrations } from "@drama/database/migrate";
import { DB_URL, TEST_KEYRING, assertNoForeignClients } from "./helpers.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PORT = 3400 + Math.floor(Math.random() * 400);
const BASE = `http://127.0.0.1:${PORT}`;
const ORIGIN = "http://localhost:5173";
const LEASE_MS = 1500;
let dir = "";
let stateDir = "";
let pool: pg.Pool;
let cookie = "";
let server: ChildProcess | null = null;
let logs = "";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const childEnv = (worker: boolean) => ({
  PATH: process.env.PATH, NODE_ENV: "development", DATABASE_URL: DB_URL, STORAGE_DIR: path.join(dir, "storage"),
  WEB_ORIGIN: ORIGIN, API_PORT: String(PORT), API_HOST: "127.0.0.1", ALLOW_REGISTRATION: "true", CREDENTIALS_KEYRING: TEST_KEYRING,
  SIMULATED_PROVIDER_STATE_DIR: stateDir, GENERATION_WORKER: worker ? "true" : "false", GENERATION_LEASE_MS: String(LEASE_MS), GENERATION_POLL_MS: "50",
  GENERATION_TICK_MS: "50", GENERATION_BACKOFF_MS: "50,100,150", GENERATION_SUBMIT_TIMEOUT_MS: "1000", GENERATION_RATE_LIMIT_PER_MIN: "10000",
});
let workerProc: ChildProcess | null = null;
let workerLogs = "";
/** Travailleur AUTONOME (src/worker.ts), sans serveur HTTP, même garde réseau. */
function startWorker() {
  workerProc = spawn(process.execPath, ["--import", "tsx", "--import", "./test/network-guard.mjs", "src/worker.ts"], { cwd: ROOT, stdio: ["ignore", "pipe", "pipe"], env: childEnv(true) });
  workerProc.stdout!.on("data", (d) => { workerLogs += String(d); });
  workerProc.stderr!.on("data", (d) => { workerLogs += String(d); });
  return workerProc;
}
async function stopWorker(signal: "SIGKILL" | "SIGTERM") {
  const w = workerProc!;
  const exited = new Promise<number | null>((r) => w.once("exit", (code) => r(code)));
  w.kill(signal);
  workerProc = null;
  return exited;
}

async function start(opts: { worker?: boolean } = {}) {
  // UN SEUL processus (node + chargeur tsx) : SIGKILL tue réellement le serveur et son moteur, sans processus enfant orphelin.
  server = spawn(process.execPath, ["--import", "tsx", "--import", "./test/network-guard.mjs", "src/server.ts"], {
    cwd: ROOT, stdio: ["ignore", "pipe", "pipe"], env: childEnv(opts.worker ?? true),
  });
  server.stdout!.on("data", (d) => { logs += String(d); });
  server.stderr!.on("data", (d) => { logs += String(d); });
  for (let i = 0; i < 200; i++) {
    if (await fetch(`${BASE}/api/health`).then((r) => r.ok, () => false)) return server;
    await sleep(50);
  }
  throw new Error(`le serveur n'a pas démarré :\n${logs.slice(-2000)}`);
}
async function stop(signal: "SIGKILL" | "SIGTERM") {
  const s = server!;
  const exited = new Promise<number | null>((r) => s.once("exit", (code) => r(code)));
  s.kill(signal);
  const code = await exited;
  server = null;
  // Preuve que le studio est vraiment mort : plus rien ne répond sur son port.
  expect(await fetch(`${BASE}/api/health`).then(() => "répond", () => "muet")).toBe("muet");
  return code;
}
async function api(method: string, url: string, body?: unknown) {
  const r = await fetch(BASE + url, {
    method, headers: { cookie, origin: ORIGIN, ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined,
  });
  const text = await r.text();
  return { status: r.status, json: () => JSON.parse(text), headers: r.headers };
}
const row = async (id: string) => (await pool.query("select status, attempt_count from generation_requests where id = $1", [id])).rows[0];
async function waitFor(id: string, pred: (r: { status: string }) => boolean | Promise<boolean>, ms = 15000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { const r = await row(id); if (await pred(r)) return r; await sleep(30); }
  throw new Error(`attente dépassée pour ${id} (état ${(await row(id)).status})\n${logs.slice(-1500)}`);
}
const stats = (id: string) => {
  let executions = 0; let submitCalls = 0;
  for (const p of ["simulated-image", "simulated-media"]) {
    for (const [k, v] of Object.entries(simulatedProviderStats(p, path.join(stateDir, `${p}.json`)).byKey)) {
      if (k.startsWith(`${id}:`)) { executions += v.executions; submitCalls += v.submitCalls; }
    }
  }
  return { executions, submitCalls };
};
const counts = async (id: string) => (await pool.query(`select
  (select count(*)::int from generation_results where request_id = $1) as results,
  (select count(*)::int from cost_records where request_id = $1 and type = 'actual') as actual_costs,
  (select count(*)::int from generation_attempts where request_id = $1) as attempts`, [id])).rows[0];
let tplVideo = ""; let tplImage = ""; let character = "";
const launch = async (tpl: string, model: string, s: string) => {
  const r = await api("POST", "/api/generations", { templateId: tpl, model, characterId: character, inputs: { s }, idempotencyKey: `restart-${Math.random().toString(36).slice(2)}` });
  if (r.status !== 201) throw new Error(JSON.stringify(r.json()));
  return r.json().generation.id as string;
};

beforeAll(async () => {
  const admin = new pg.Pool({ connectionString: DB_URL });
  await assertNoForeignClients(admin);
  await admin.query("drop schema if exists public cascade; drop schema if exists drizzle cascade; create schema public;");
  await admin.end();
  await runMigrations(DB_URL);
  pool = new pg.Pool({ connectionString: DB_URL });
  dir = await mkdtemp(path.join(tmpdir(), "drama-restart-"));
  stateDir = path.join(dir, "fournisseur");
  await (await import("node:fs/promises")).mkdir(stateDir);
  await start();
  const reg = await fetch(`${BASE}/api/auth/register`, { method: "POST", headers: { "content-type": "application/json", origin: ORIGIN },
    body: JSON.stringify({ email: "k@example.com", password: "un-mot-de-passe-solide", displayName: "K" }) });
  cookie = `ds_session=${/ds_session=([^;]+)/.exec(reg.headers.get("set-cookie") ?? "")![1]}`;
  for (const adapterId of ["simulated-image", "simulated-media"]) await api("POST", "/api/provider-accounts", { adapterId, apiKey: `fake_ok_${adapterId}-123456` });
  character = (await api("POST", "/api/characters", { name: "Yasmine" })).json().character.id;
  tplVideo = (await api("POST", "/api/prompts", { name: "v", category: "walk", body: "Vidéo {{input.s}}", compatibleModels: ["simulated-media/video-free"] })).json().template.id;
  tplImage = (await api("POST", "/api/prompts", { name: "i", category: "portrait", body: "Image de {{character.name}} {{input.s}}", compatibleModels: ["simulated-image/image-free"] })).json().template.id;
}, 60000);
afterAll(async () => {
  if (workerProc) await stopWorker("SIGKILL");
  if (server) await stop("SIGKILL");
  await pool.end();
  await rm(dir, { recursive: true, force: true });
});

describe("redémarrages réels du backend", () => {
  it("SIGKILL pendant une tâche en cours chez le fournisseur → au redémarrage : reprise, 1 seule exécution, 1 résultat, 1 coût", async () => {
    const id = await launch(tplVideo, "simulated-media/video-free", "[[polls:40]] longue");
    await waitFor(id, (r) => r.status === "running");
    expect(await stop("SIGKILL")).toBeNull(); // tué net, sans nettoyage
    expect((await row(id)).status).toBe("running");
    await start();
    expect((await waitFor(id, (r) => r.status === "succeeded")).status).toBe("succeeded");
    expect(await counts(id)).toEqual({ results: 1, actual_costs: 1, attempts: 1 });
    expect(stats(id)).toEqual({ executions: 1, submitCalls: 1 });
  }, 40000);

  it("SIGKILL pendant l'envoi (le fournisseur a déjà reçu la demande, la réponse est perdue) → renvoi avec la même clé, 1 seule exécution", async () => {
    const id = await launch(tplImage, "simulated-image/image-free", "[[slow:2500]] envoi lent");
    // Attendre que le fournisseur ait reçu la demande (exécution comptée) puis tuer le studio avant sa réponse.
    const end = Date.now() + 10000;
    while (stats(id).executions === 0 && Date.now() < end) await sleep(20);
    expect(stats(id).executions).toBe(1);
    await stop("SIGKILL");
    const at = (await pool.query("select status, submit_tries from generation_attempts where request_id = $1", [id])).rows;
    expect(at).toEqual([{ status: "submitting", submit_tries: 1 }]);
    expect((await row(id)).status).toBe("preparing");
    await start();
    expect((await waitFor(id, (r) => r.status === "succeeded", 20000)).status).toBe("succeeded");
    expect(stats(id)).toEqual({ executions: 1, submitCalls: 2 });
    expect(await counts(id)).toEqual({ results: 1, actual_costs: 1, attempts: 1 });
    const reasons = (await pool.query("select reason from generation_events where request_id = $1", [id])).rows.map((r) => r.reason);
    expect(reasons).toContain("résultat reçu");
  }, 40000);

  it("SIGTERM : arrêt propre (code 0, étape en cours terminée, bail libéré) → reprise immédiate au redémarrage", async () => {
    const id = await launch(tplVideo, "simulated-media/video-free", "[[polls:30]] arrêt propre");
    await waitFor(id, (r) => r.status === "running");
    expect(await stop("SIGTERM")).toBe(0);
    expect(logs).toContain("Arrêt en cours");
    const lease = (await pool.query("select lease_owner from generation_requests where id = $1", [id])).rows[0].lease_owner;
    expect(lease).toBeNull(); // aucun bail laissé : pas besoin d'attendre son expiration
    const t0 = Date.now();
    await start();
    await waitFor(id, (r) => r.status === "succeeded");
    expect(Date.now() - t0).toBeLessThan(LEASE_MS + 4000);
    expect(stats(id)).toEqual({ executions: 1, submitCalls: 1 });
    expect(await counts(id)).toEqual({ results: 1, actual_costs: 1, attempts: 1 });
  }, 40000);

  it("8 demandes en file, studio tué puis relancé deux fois : toutes terminées, chacune exécutée une seule fois", async () => {
    const list = await Promise.all(Array.from({ length: 8 }, (_, i) => launch(i % 2 ? tplImage : tplVideo, i % 2 ? "simulated-image/image-free" : "simulated-media/video-free", `[[polls:15]] lot ${i}`)));
    await sleep(300);
    await stop("SIGKILL");
    await start();
    await sleep(300);
    await stop("SIGKILL");
    await start();
    for (const id of list) {
      expect((await waitFor(id, (r) => ["succeeded", "failed"].includes(r.status), 30000)).status).toBe("succeeded");
      expect(stats(id).executions).toBe(1);
      expect(await counts(id)).toEqual({ results: 1, actual_costs: 1, attempts: 1 });
    }
  }, 90000);

  it("travailleur SÉPARÉ du backend : l'API seule ne traite rien ; worker tué net puis relancé → 1 exécution ; arrêt propre code 0", async () => {
    await stop("SIGTERM");
    await start({ worker: false });
    const id = await launch(tplVideo, "simulated-media/video-free", "[[polls:30]] travailleur séparé");
    await sleep(600);
    expect((await row(id)).status).toBe("queued"); // aucun moteur dans l'API
    startWorker();
    await waitFor(id, (r) => r.status === "running");
    await stopWorker("SIGKILL");
    startWorker(); // nouveau processus : reprend après expiration du bail
    expect((await waitFor(id, (r) => r.status === "succeeded", 20000)).status).toBe("succeeded");
    expect(stats(id)).toEqual({ executions: 1, submitCalls: 1 });
    expect(await counts(id)).toEqual({ results: 1, actual_costs: 1, attempts: 1 });
    const id2 = await launch(tplImage, "simulated-image/image-free", "image via travailleur");
    await waitFor(id2, (r) => r.status === "succeeded");
    expect(await stopWorker("SIGTERM")).toBe(0);
    expect(workerLogs).toContain("Travailleur de génération démarré");
    expect(workerLogs).toContain("Arrêt du travailleur");
  }, 60000);
});
