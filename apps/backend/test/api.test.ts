/**
 * Tests d'intégration Phase 1 : vraie base PostgreSQL, vrai stockage disque, vrai ffprobe.
 * Requiert TEST_DATABASE_URL (base dédiée, vidée à chaque lancement).
 */
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Writable } from "node:stream";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import pg from "pg";
import { createDatabase } from "@drama/database";
import { runMigrations } from "@drama/database/migrate";
import { buildApp } from "../src/app.js";
import { loadConfig, type AppConfig } from "../src/config.js";

const DB_URL = process.env.TEST_DATABASE_URL ?? "postgresql://drama:drama@localhost:5432/drama_studio_test";
const ORIGIN = "http://localhost:5173";
const fixtures = path.join(path.dirname(fileURLToPath(import.meta.url)), "fixtures");

let config: AppConfig;
let storageDir: string;
const pools: pg.Pool[] = [];
const apps: FastifyInstance[] = [];
const logs: string[] = [];

async function newApp() {
  const { db, pool } = createDatabase(DB_URL);
  pools.push(pool);
  const logStream = new Writable({ write(c, _e, cb) { logs.push(c.toString()); cb(); } });
  const app = await buildApp(config, db, { logStream });
  apps.push(app);
  return app;
}

function multipart(file: { name: string; data: Buffer }, fields: Record<string, string> = {}) {
  const boundary = "----dramastudio" + Math.random().toString(16).slice(2);
  const parts: Buffer[] = [];
  for (const [k, v] of Object.entries(fields)) {
    parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`));
  }
  parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${file.name}"\r\nContent-Type: application/octet-stream\r\n\r\n`));
  parts.push(file.data, Buffer.from(`\r\n--${boundary}--\r\n`));
  return { payload: Buffer.concat(parts), headers: { "content-type": `multipart/form-data; boundary=${boundary}` } };
}

const fixture = (n: string) => readFile(path.join(fixtures, n));
const cookieOf = (res: { cookies: Array<{ name: string; value: string }> }) => {
  const c = res.cookies.find((x) => x.name === "ds_session");
  return c ? `ds_session=${c.value}` : "";
};

let app: FastifyInstance;
let cookie = "";
const creds = { email: "kuros@example.com", password: "un-mot-de-passe-solide", displayName: "Kuros" };

beforeAll(async () => {
  // Base de test remise à zéro puis migrée avec les vraies migrations.
  const admin = new pg.Pool({ connectionString: DB_URL });
  await admin.query("drop schema if exists public cascade; drop schema if exists drizzle cascade; create schema public;");
  await admin.end();
  await runMigrations(DB_URL);

  storageDir = await mkdtemp(path.join(tmpdir(), "drama-storage-"));
  config = loadConfig({
    NODE_ENV: "test", DATABASE_URL: DB_URL, STORAGE_DIR: storageDir, WEB_ORIGIN: ORIGIN,
    ALLOW_REGISTRATION: "false", MAX_IMAGE_MB: "1", SETUP_CODE: "code-installation-test",
  });
  app = await newApp();
});

afterAll(async () => {
  for (const a of apps) await a.close();
  for (const p of pools) await p.end();
  await rm(storageDir, { recursive: true, force: true });
});

describe("santé", () => {
  it("répond avec la base connectée", async () => {
    const res = await app.inject({ method: "GET", url: "/api/health" });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ status: "ok", db: "ok" });
  });
});

describe("authentification", () => {
  it("bloque les routes protégées sans session", async () => {
    expect((await app.inject({ method: "GET", url: "/api/dashboard" })).statusCode).toBe(401);
  });

  it("refuse un mot de passe trop court", async () => {
    const res = await app.inject({ method: "POST", url: "/api/auth/register", payload: { ...creds, password: "court" } });
    expect(res.statusCode).toBe(400);
  });

  it("exige le code d'installation pour le premier compte", async () => {
    expect((await app.inject({ method: "GET", url: "/api/auth/status" })).json()).toMatchObject({ registrationOpen: true, setupCodeRequired: true });
    const sans = await app.inject({ method: "POST", url: "/api/auth/register", payload: creds });
    expect(sans.statusCode).toBe(403);
    const faux = await app.inject({ method: "POST", url: "/api/auth/register", payload: { ...creds, setupCode: "mauvais-code" } });
    expect(faux.statusCode).toBe(403);
  });

  it("crée le premier compte et ouvre une session httpOnly d'un an", async () => {
    const res = await app.inject({ method: "POST", url: "/api/auth/register", payload: { ...creds, setupCode: "code-installation-test" }, headers: { origin: ORIGIN } });
    expect(res.statusCode).toBe(201);
    const c = res.cookies.find((x) => x.name === "ds_session");
    expect(c?.httpOnly).toBe(true);
    expect(c?.sameSite).toBe("Lax");
    const days = (new Date(c!.expires!).getTime() - Date.now()) / 86_400_000;
    expect(days).toBeGreaterThan(364);
    cookie = cookieOf(res);
  });

  it("ferme les inscriptions après le premier compte", async () => {
    expect((await app.inject({ method: "GET", url: "/api/auth/status" })).json().registrationOpen).toBe(false);
    const res = await app.inject({ method: "POST", url: "/api/auth/register",
      payload: { ...creds, email: "intrus@example.com" } });
    expect(res.statusCode).toBe(403);
  });

  it("refuse un mauvais mot de passe", async () => {
    const res = await app.inject({ method: "POST", url: "/api/auth/login", payload: { email: creds.email, password: "mauvais-mot-de-passe" } });
    expect(res.statusCode).toBe(401);
  });

  it("refuse une requête venant d'une autre origine (CSRF)", async () => {
    const res = await app.inject({ method: "POST", url: "/api/projects",
      headers: { cookie, origin: "https://site-malveillant.example" }, payload: { name: "x" } });
    expect(res.statusCode).toBe(403);
  });

  it("ne stocke jamais le mot de passe en clair et ne le journalise pas", async () => {
    const all = logs.join("");
    expect(all).not.toContain(creds.password);
    expect(all).not.toMatch(/ds_session=[A-Za-z0-9_-]{20,}/);
  });
});

describe("session longue", () => {
  it("se prolonge automatiquement quand elle vieillit", async () => {
    const admin = new pg.Pool({ connectionString: DB_URL });
    await admin.query("update sessions set expires_at = now() + interval '10 days'");
    const res = await app.inject({ method: "GET", url: "/api/auth/me", headers: { cookie } });
    expect(res.statusCode).toBe(200);
    const renewed = res.cookies.find((x) => x.name === "ds_session");
    expect(renewed).toBeDefined();
    const { rows } = await admin.query("select min(expires_at) as e from sessions");
    await admin.end();
    expect((new Date(rows[0].e).getTime() - Date.now()) / 86_400_000).toBeGreaterThan(364);
  });

  it("refuse une session expirée", async () => {
    const admin = new pg.Pool({ connectionString: DB_URL });
    const login = await app.inject({ method: "POST", url: "/api/auth/login", payload: { email: creds.email, password: creds.password } });
    const c2 = cookieOf(login);
    await admin.query("update sessions set expires_at = now() - interval '1 minute' where last_seen_at = (select max(last_seen_at) from sessions)");
    await admin.end();
    expect((await app.inject({ method: "GET", url: "/api/auth/me", headers: { cookie: c2 } })).statusCode).toBe(401);
    expect((await app.inject({ method: "GET", url: "/api/auth/me", headers: { cookie } })).statusCode).toBe(200);
  });
});

describe("passkeys (protections serveur)", () => {
  it("exige d'être connecté pour ajouter une empreinte", async () => {
    expect((await app.inject({ method: "POST", url: "/api/auth/passkeys/register/options" })).statusCode).toBe(401);
  });
  it("génère des options d'enregistrement liées au domaine", async () => {
    const res = await app.inject({ method: "POST", url: "/api/auth/passkeys/register/options", headers: { cookie } });
    expect(res.statusCode).toBe(200);
    expect(res.json().rp.id).toBe("localhost");
    expect(res.json().authenticatorSelection.userVerification).toBe("required");
  });
  it("refuse une vérification sans défi valide", async () => {
    const res = await app.inject({ method: "POST", url: "/api/auth/passkeys/login/verify",
      payload: { response: { id: "abc", rawId: "abc", type: "public-key", response: {} } } });
    expect(res.statusCode).toBe(400);
  });
  it("refuse une empreinte inconnue", async () => {
    const opt = await app.inject({ method: "POST", url: "/api/auth/passkeys/login/options" });
    const ch = opt.cookies.find((x) => x.name === "ds_challenge")!;
    const res = await app.inject({ method: "POST", url: "/api/auth/passkeys/login/verify",
      headers: { cookie: `ds_challenge=${ch.value}` },
      payload: { response: { id: "inconnu", rawId: "inconnu", type: "public-key", response: {} } } });
    expect(res.statusCode).toBe(401);
  });
});

describe("projets", () => {
  it("crée et liste un projet", async () => {
    const res = await app.inject({ method: "POST", url: "/api/projects", headers: { cookie }, payload: { name: "Saison 1 — Koekelberg" } });
    expect(res.statusCode).toBe(201);
    const list = await app.inject({ method: "GET", url: "/api/projects", headers: { cookie } });
    expect(list.json().items).toHaveLength(1);
  });
});

describe("Asset Vault — import", () => {
  let imageId = "";

  it("importe une image PNG et lit sa résolution", async () => {
    const mp = multipart({ name: "portrait.png", data: await fixture("img.png") }, { name: "Portrait test" });
    const res = await app.inject({ method: "POST", url: "/api/assets", headers: { cookie, ...mp.headers }, payload: mp.payload });
    expect(res.statusCode).toBe(201);
    const body = res.json();
    expect(body.asset).toMatchObject({ kind: "image", name: "Portrait test" });
    expect(body.version).toMatchObject({ format: "png", width: 64, height: 48 });
    imageId = body.asset.id;
  });

  it("détecte un doublon exact", async () => {
    const mp = multipart({ name: "copie.png", data: await fixture("img.png") });
    const res = await app.inject({ method: "POST", url: "/api/assets", headers: { cookie, ...mp.headers }, payload: mp.payload });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ duplicate: true, asset: { id: imageId } });
  });

  it("importe un audio WAV avec sa durée", async () => {
    const mp = multipart({ name: "voix.wav", data: await fixture("a.wav") });
    const res = await app.inject({ method: "POST", url: "/api/assets", headers: { cookie, ...mp.headers }, payload: mp.payload });
    expect(res.statusCode).toBe(201);
    expect(res.json().asset.kind).toBe("audio");
    expect(res.json().version.durationMs).toBeGreaterThan(900);
  });

  it("importe une vidéo MP4", async () => {
    const mp = multipart({ name: "plan.mp4", data: await fixture("v.mp4") });
    const res = await app.inject({ method: "POST", url: "/api/assets", headers: { cookie, ...mp.headers }, payload: mp.payload });
    expect(res.statusCode).toBe(201);
    expect(res.json().version).toMatchObject({ format: "mp4", width: 320, height: 240 });
  });

  it("rejette un faux fichier (extension .png mais contenu texte)", async () => {
    const mp = multipart({ name: "piege.png", data: await fixture("fake.png") });
    const res = await app.inject({ method: "POST", url: "/api/assets", headers: { cookie, ...mp.headers }, payload: mp.payload });
    expect(res.statusCode).toBe(415);
  });

  it("refuse une image au-delà de la limite de taille", async () => {
    const big = Buffer.concat([await fixture("img.png"), Buffer.alloc(2 * 1024 * 1024)]);
    const mp = multipart({ name: "enorme.png", data: big });
    const res = await app.inject({ method: "POST", url: "/api/assets", headers: { cookie, ...mp.headers }, payload: mp.payload });
    expect(res.statusCode).toBe(413);
  });

  it("isole un SVG (CSP sandbox) au téléchargement", async () => {
    const mp = multipart({ name: "logo.svg", data: await fixture("evil.svg") });
    const res = await app.inject({ method: "POST", url: "/api/assets", headers: { cookie, ...mp.headers }, payload: mp.payload });
    expect(res.statusCode).toBe(201);
    const dl = await app.inject({ method: "GET", url: `/api/assets/${res.json().asset.id}/versions/1/file`, headers: { cookie } });
    expect(dl.headers["content-security-policy"]).toContain("sandbox");
    expect(dl.headers["x-content-type-options"]).toBe("nosniff");
  });

  it("restitue exactement le fichier importé (hash identique)", async () => {
    const dl = await app.inject({ method: "GET", url: `/api/assets/${imageId}/versions/1/file`, headers: { cookie } });
    expect(dl.statusCode).toBe(200);
    const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");
    expect(sha(dl.rawPayload)).toBe(sha(await fixture("img.png")));
  });
});

describe("persistance après redémarrage", () => {
  it("retrouve compte, projet et ressources avec un serveur neuf", async () => {
    await app.close();
    const fresh = await newApp();
    const login = await fresh.inject({ method: "POST", url: "/api/auth/login", payload: { email: creds.email, password: creds.password } });
    expect(login.statusCode).toBe(200);
    const c = cookieOf(login);
    const dash = (await fresh.inject({ method: "GET", url: "/api/dashboard", headers: { cookie: c } })).json();
    expect(dash.projects).toBe(1);
    expect(dash.assets).toBe(4);
    expect(dash.storageBytes).toBeGreaterThan(0);
    expect(dash.recentActivity.length).toBeGreaterThan(0);

    // archivage : la ressource disparaît des listes mais rien n'est supprimé
    const list = (await fresh.inject({ method: "GET", url: "/api/assets", headers: { cookie: c } })).json().items;
    expect(list).toHaveLength(4);
    for (const item of list) expect(item.latestVersion).toBe(1);
    const target = list[0].id;
    expect((await fresh.inject({ method: "POST", url: `/api/assets/${target}/archive`, headers: { cookie: c } })).statusCode).toBe(200);
    expect((await fresh.inject({ method: "GET", url: "/api/dashboard", headers: { cookie: c } })).json().assets).toBe(3);
    expect((await fresh.inject({ method: "GET", url: `/api/assets/${target}`, headers: { cookie: c } })).json().asset.archivedAt).not.toBeNull();

    // déconnexion : la session est invalidée côté serveur
    await fresh.inject({ method: "POST", url: "/api/auth/logout", headers: { cookie: c } });
    expect((await fresh.inject({ method: "GET", url: "/api/auth/me", headers: { cookie: c } })).statusCode).toBe(401);
  });
});
