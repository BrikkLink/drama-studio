/** Outils communs aux tests d'intégration (vraie base, vrai stockage). */
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { FastifyInstance } from "fastify";
import pg from "pg";
import { createDatabase } from "@drama/database";
import { runMigrations } from "@drama/database/migrate";
import { buildApp } from "../src/app.js";
import { loadConfig } from "../src/config.js";

export const DB_URL = process.env.TEST_DATABASE_URL ?? "postgresql://drama:drama@localhost:5432/drama_studio_test";
/** Trousseau de TEST uniquement (clés aléatoires générées pour cette suite, sans valeur ailleurs). */
export const TEST_KEY_V1 = "Zm9yLXRlc3RzLW9ubHktbm90LWEtcmVhbC1rZXkhISE=";
export const TEST_KEY_V2 = "p3P0uQGY+y31Z7LhXasc9cxrKZFBAhPrEFZV7SAFcxk=";
export const TEST_KEYRING = `v1=${TEST_KEY_V1}`;
export const FIXTURES = path.join(path.dirname(fileURLToPath(import.meta.url)), "fixtures");

export interface TestEnv {
  app: FastifyInstance;
  pool: pg.Pool;
  storageDir: string;
  close: () => Promise<void>;
}

/** Base de test remise à zéro + migrations réelles + application neuve. */
export async function setupTestEnv(env: Record<string, string> = {}, opts: { logStream?: NodeJS.WritableStream } = {}): Promise<TestEnv> {
  const admin = new pg.Pool({ connectionString: DB_URL });
  await admin.query("drop schema if exists public cascade; drop schema if exists drizzle cascade; create schema public;");
  await admin.end();
  await runMigrations(DB_URL);
  const storageDir = await mkdtemp(path.join(tmpdir(), "drama-test-"));
  const config = loadConfig({
    NODE_ENV: "test", DATABASE_URL: DB_URL, STORAGE_DIR: storageDir, WEB_ORIGIN: "http://localhost:5173",
    ALLOW_REGISTRATION: "true", CREDENTIALS_KEYRING: TEST_KEYRING, GENERATION_WORKER: "false", ...env,
  });
  const { db, pool } = createDatabase(DB_URL);
  const app = await buildApp(config, db, { logger: false, ...(opts.logStream ? { logger: true, logStream: opts.logStream } : {}) });
  return {
    app, pool, storageDir,
    close: async () => { await app.close(); await pool.end(); await rm(storageDir, { recursive: true, force: true }); },
  };
}

export async function register(app: FastifyInstance, email: string): Promise<string> {
  const res = await app.inject({ method: "POST", url: "/api/auth/register",
    payload: { email, password: "un-mot-de-passe-solide", displayName: email.split("@")[0] } });
  if (res.statusCode !== 201) throw new Error(`inscription ${email} : ${res.statusCode} ${res.body}`);
  const c = res.cookies.find((x) => x.name === "ds_session")!;
  return `ds_session=${c.value}`;
}

export async function upload(app: FastifyInstance, cookie: string, file: string): Promise<string> {
  const boundary = "----ds" + Math.random().toString(16).slice(2);
  const payload = Buffer.concat([
    Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${file}"\r\nContent-Type: application/octet-stream\r\n\r\n`),
    await readFile(path.join(FIXTURES, file)), Buffer.from(`\r\n--${boundary}--\r\n`),
  ]);
  const res = await app.inject({ method: "POST", url: "/api/assets", payload,
    headers: { cookie, "content-type": `multipart/form-data; boundary=${boundary}` } });
  if (![200, 201].includes(res.statusCode)) throw new Error(`upload ${file} : ${res.statusCode} ${res.body}`);
  return res.json().asset.id;
}

export function caller(app: FastifyInstance) {
  return async (cookie: string, method: string, url: string, payload?: unknown) =>
    app.inject({ method: method as "GET", url, headers: { cookie }, ...(payload === undefined ? {} : { payload: payload as object }) });
}
