/**
 * Mise à niveau 0003 → 0004 sur une base REMPLIE : aucune donnée existante ne doit changer.
 * 1. base arrêtée à la migration 0003, remplie de données réelles (compte, projet, personnage, décor, média…)
 * 2. empreinte (md5) de chaque table existante
 * 3. migration 0004 appliquée
 * 4. mêmes empreintes, mêmes comptes de lignes, nouvelles tables présentes et vides
 * 5. l'application démarre et le compte existant retrouve ses données
 */
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { hash } from "@node-rs/argon2";
import pg from "pg";
import { afterAll, describe, expect, it } from "vitest";
import { createDatabase } from "@drama/database";
import { runMigrations } from "@drama/database/migrate";
import { buildApp } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { DB_URL, TEST_KEYRING } from "./helpers.js";

const MIGRATIONS = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../packages/database/migrations");
const pool = new pg.Pool({ connectionString: DB_URL });
const tmpDirs: string[] = [];
afterAll(async () => { await pool.end(); for (const d of tmpDirs) await rm(d, { recursive: true, force: true }); });

async function tables(): Promise<string[]> {
  const r = await pool.query("select tablename from pg_tables where schemaname = 'public' order by tablename");
  return r.rows.map((x) => x.tablename as string);
}
async function fingerprints(names: string[]) {
  const out: Record<string, { rows: number; md5: string | null }> = {};
  for (const t of names) {
    const r = await pool.query(`select count(*)::int as rows, md5(string_agg(x::text, '|' order by x::text)) as md5 from "${t}" x`);
    out[t] = r.rows[0];
  }
  return out;
}

const NEW_TABLES = ["budget_overrides", "budgets", "cost_records", "generation_attempts", "generation_events", "generation_requests", "generation_results",
  "prompt_template_versions", "prompt_templates", "provider_accounts", "provider_credentials", "provider_models"].sort();

describe("migrations 0004 → dernière, sur une copie remplie (0003)", () => {
  let before: Awaited<ReturnType<typeof fingerprints>>;
  let oldTables: string[] = [];

  it("prépare une base en 0003 avec des données", async () => {
    await pool.query("drop schema if exists public cascade; drop schema if exists drizzle cascade; create schema public;");
    const dir = await mkdtemp(path.join(tmpdir(), "drama-mig-"));
    tmpDirs.push(dir);
    await cp(MIGRATIONS, dir, { recursive: true });
    const journal = JSON.parse(await readFile(path.join(dir, "meta/_journal.json"), "utf8"));
    journal.entries = journal.entries.filter((e: { idx: number }) => e.idx <= 3);
    await writeFile(path.join(dir, "meta/_journal.json"), JSON.stringify(journal));
    await runMigrations(DB_URL, dir);
    oldTables = await tables();
    expect(oldTables).toHaveLength(33);
    expect(oldTables).not.toContain("provider_accounts");

    const pw = await hash("un-mot-de-passe-solide", { memoryCost: 19456, timeCost: 2, parallelism: 1 });
    const u = (await pool.query("insert into users (email, display_name, password_hash) values ('ancien@example.com', 'Ancien', $1) returning id", [pw])).rows[0].id;
    const p1 = (await pool.query("insert into projects (owner_id, name) values ($1, 'Série existante') returning id", [u])).rows[0].id;
    const asset = (await pool.query("insert into assets (owner_id, project_id, name, kind) values ($1, $2, 'Portrait', 'image') returning id", [u, p1])).rows[0].id;
    await pool.query(`insert into asset_versions (asset_id, version, sha256, storage_key, original_name, mime_type, format, size_bytes)
      values ($1, 1, repeat('a', 64), 'blobs/aa/aa/x', 'p.png', 'image/png', 'png', 70)`, [asset]);
    const c = (await pool.query("insert into characters (owner_id, name, identity_prompt) values ($1, 'Yasmine', 'yeux verts') returning id", [u])).rows[0].id;
    await pool.query("insert into character_projects (character_id, project_id) values ($1, $2)", [c, p1]);
    await pool.query("insert into environments (owner_id, name, lighting) values ($1, 'Café du coin', 'néons') returning id", [u]);
    const s = (await pool.query("insert into seasons (project_id, number) values ($1, 1) returning id", [p1])).rows[0].id;
    await pool.query("insert into episodes (season_id, number, title) values ($1, 1, 'Pilote')", [s]);
    await pool.query("insert into activity_logs (user_id, action, meta) values ($1, 'project.create', '{}')", [u]);
    before = await fingerprints(oldTables);
    expect(before.users!.rows).toBe(1);
    expect(before.characters!.rows).toBe(1);
  });

  it("applique 0004 et suivantes : données existantes identiques octet pour octet, nouvelles tables vides", async () => {
    await runMigrations(DB_URL);
    const now = await tables();
    expect(now.filter((t) => !oldTables.includes(t)).sort()).toEqual(NEW_TABLES);
    expect(now).toHaveLength(33 + NEW_TABLES.length);
    expect(await fingerprints(oldTables)).toEqual(before);
    for (const t of NEW_TABLES) {
      expect((await pool.query(`select count(*)::int as n from ${t}`)).rows[0].n).toBe(0);
    }
    const journal = JSON.parse(await readFile(path.join(MIGRATIONS, "meta/_journal.json"), "utf8"));
    const applied = (await pool.query("select count(*)::int as n from drizzle.__drizzle_migrations")).rows[0].n;
    expect(applied).toBe(journal.entries.length);
    expect(applied).toBeGreaterThanOrEqual(6);
  });

  it("rejouer les migrations ne change rien (idempotent)", async () => {
    const fp = await fingerprints(oldTables);
    await runMigrations(DB_URL);
    expect(await fingerprints(oldTables)).toEqual(fp);
  });

  it("l'application démarre, le compte existant se connecte et retrouve ses données", async () => {
    const { db, pool: p } = createDatabase(DB_URL);
    const dir = await mkdtemp(path.join(tmpdir(), "drama-mig-st-"));
    tmpDirs.push(dir);
    const app = await buildApp(loadConfig({
      NODE_ENV: "test", DATABASE_URL: DB_URL, STORAGE_DIR: dir, WEB_ORIGIN: "http://localhost:5173", CREDENTIALS_KEYRING: TEST_KEYRING, GENERATION_WORKER: "false",
    }), db, { logger: false });
    const login = await app.inject({ method: "POST", url: "/api/auth/login", payload: { email: "ancien@example.com", password: "un-mot-de-passe-solide" } });
    expect(login.statusCode).toBe(200);
    const cookie = `ds_session=${login.cookies.find((x) => x.name === "ds_session")!.value}`;
    const projects = (await app.inject({ method: "GET", url: "/api/projects", headers: { cookie } })).json();
    expect(JSON.stringify(projects)).toContain("Série existante");
    const chars = (await app.inject({ method: "GET", url: "/api/characters", headers: { cookie } })).json();
    expect(JSON.stringify(chars)).toContain("Yasmine");
    // Le démarrage a rempli le catalogue (seule écriture faite au démarrage) sans toucher aux données.
    expect((await pool.query("select count(*)::int as n from provider_models")).rows[0].n).toBeGreaterThan(0);
    await app.close();
    await p.end();
  });
});
