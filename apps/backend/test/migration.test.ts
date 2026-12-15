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
    // character_voices reçoit une colonne en 0010 : on compare ses colonnes D'ORIGINE (la nouvelle est vérifiée à part).
    const src = t === "character_voices"
      ? `(select id, character_id, name, provider, provider_voice_id, speed, tone, pronunciation, settings, sample_asset_version_id, is_primary, is_cloned, consent_confirmed, consent_note, archived_at, created_at, updated_at from character_voices)`
      : `"${t}"`;
    const r = await pool.query(`select count(*)::int as rows, md5(string_agg(x::text, '|' order by x::text)) as md5 from ${src} x`);
    out[t] = r.rows[0];
  }
  return out;
}

const NEW_TABLES = ["budget_overrides", "budgets", "character_voice_versions", "cost_records", "generation_attempts", "generation_events", "generation_requests", "generation_results",
  "prompt_template_versions", "prompt_templates", "provider_accounts", "provider_credentials", "provider_models", "refund_records",
  // 0011 (phase 4.7) : mise en scène.
  "art_directions", "art_direction_versions", "art_direction_references", "shots", "shot_characters", "shot_beats", "dialogue_lines", "shot_revisions",
  // 0012 (phase 4.8) : lip sync et performance.
  "lipsync_tracks", "shot_performances", "lipsync_jobs", "lipsync_job_events",
  // 0013 (phase 4.9) : worker média.
  "media_jobs", "media_job_events",
  // 0014 (phase 4.10) : graphe de production.
  "productions", "production_tasks", "production_results", "production_events",
  // 0015 (phase 4.11) : cohérence.
  "coherence_profiles",
  // 0016 (phase 7) : Final Cut.
  "timelines", "timeline_revisions", "timeline_exports",
  // 0017 (phase 2b) : tags et collections.
  "asset_tags", "collections", "collection_items"].sort();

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
    // Voix saisie avant la phase 4.6 (champs libres, sans version).
    await pool.query("insert into character_voices (character_id, name, provider, provider_voice_id, speed, tone) values ($1, 'Voix douce', 'ancien', 'v-01', 1.1, 'calme')", [c]);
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
    // 0010 : la voix existante est intacte, sans version ni voix en service, et reste modifiable (aucune version validée).
    const v = (await pool.query("select id, current_version_id, provider, speed from character_voices")).rows[0];
    expect(v).toMatchObject({ current_version_id: null, provider: "ancien" });
    await pool.query("update character_voices set tone = 'posé' where id = $1", [v.id]);
    await pool.query("update character_voices set tone = 'calme' where id = $1", [v.id]);
    // 0011 : les scènes existantes restent modifiables et peuvent recevoir des plans ; aucune donnée existante n'en dépend.
    const sc = (await pool.query("select id, episode_id from scenes limit 1")).rows[0];
    if (sc) {
      await pool.query("insert into shots (scene_id, episode_id, position, title) values ($1, $2, 1, 'Plan après migration')", [sc.id, sc.episode_id]);
      expect((await pool.query("select count(*)::int as n from shots")).rows[0].n).toBe(1);
    }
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

describe("migrations 0007 à 0009 sur une base en 0006 REMPLIE de générations et de coûts", () => {
  it("données de génération et coûts existants intacts ; montants conservés à l'identique ; nouvelles règles actives", async () => {
    await pool.query("drop schema if exists public cascade; drop schema if exists drizzle cascade; create schema public;");
    const dir = await mkdtemp(path.join(tmpdir(), "drama-mig7-"));
    tmpDirs.push(dir);
    await cp(MIGRATIONS, dir, { recursive: true });
    const journal = JSON.parse(await readFile(path.join(dir, "meta/_journal.json"), "utf8"));
    journal.entries = journal.entries.filter((e: { idx: number }) => e.idx <= 6);
    await writeFile(path.join(dir, "meta/_journal.json"), JSON.stringify(journal));
    await runMigrations(DB_URL, dir);
    expect((await pool.query("select count(*)::int as n from information_schema.columns where table_name = 'generation_requests' and column_name = 'outcome_unknown'")).rows[0].n).toBe(0);

    // Données 4.3 réalistes : demande réussie (simulée) avec coût estimé + réel, demande échouée, budget.
    const u = (await pool.query("insert into users (email, display_name, password_hash) values ('g@example.com', 'G', 'x') returning id")).rows[0].id;
    const t = (await pool.query("insert into prompt_templates (owner_id, name, category, output_kind) values ($1, 'P', 'portrait', 'image') returning id", [u])).rows[0].id;
    const v = (await pool.query(`insert into prompt_template_versions (template_id, version, body, compatible_models)
      values ($1, 1, 'x', '["simulated-image/image-free"]') returning id`, [t])).rows[0].id;
    const mk = async (key: string, status: string, code: string | null) => (await pool.query(`insert into generation_requests
      (owner_id, template_id, template_version_id, adapter_id, model_id, kind, rendered_prompt, cost_nature, idempotency_key, request_hash, status,
       deadline_at, finished_at, last_error_code) values ($1, $2, $3, 'simulated-image', 'image-free', 'image', 'Image', 'simulated', $4, repeat('b', 64),
       'queued', now() + interval '1 hour', null, null) returning id`, [u, t, v, key])).rows[0].id;
    const ok = await mk("cle-migration-1", "succeeded", null);
    const att = (await pool.query("insert into generation_attempts (request_id, attempt_no, submit_key, worker_id, status) values ($1, 1, $2, 'w', 'submitting') returning id", [ok, `${ok}:1`])).rows[0].id;
    await pool.query("select set_config('drama.actor', 'test', false)");
    await pool.query("update generation_requests set status = 'preparing' where id = $1", [ok]);
    await pool.query("update generation_requests set status = 'running' where id = $1", [ok]);
    await pool.query("update generation_requests set status = 'succeeded', finished_at = now() where id = $1", [ok]);
    await pool.query(`insert into cost_records (owner_id, request_id, adapter_id, model_id, type, nature, amount, source) values ($1, $2, 'simulated-image', 'image-free', 'estimated', 'simulated', 0.040000, 'published')`, [u, ok]);
    await pool.query(`insert into cost_records (owner_id, request_id, attempt_id, adapter_id, model_id, type, nature, amount, source) values ($1, $2, $3, 'simulated-image', 'image-free', 'actual', 'simulated', 0.123456, 'reported')`, [u, ok, att]);
    await pool.query("insert into budgets (owner_id, scope, period, nature, limit_amount) values ($1, 'user', 'month', 'simulated', 5)", [u]);
    const names = ["generation_requests", "generation_attempts", "generation_events", "cost_records", "budgets"];
    const before = await fingerprints(names);
    const amounts = (await pool.query("select amount::float as a from cost_records order by type")).rows;
    const attemptsBefore = (await pool.query("select md5(string_agg(x::text, '|')) as m from (select id, request_id, attempt_no, status, submit_key, remote_job_id, submit_tries, worker_id, started_at, submitted_at, finished_at, error_code, error_message, retryable from generation_attempts order by id) x")).rows[0].m;

    await runMigrations(DB_URL); // → dernière (0007)
    const after = await fingerprints(names);
    // Tables sans nouvelles colonnes : identiques octet pour octet.
    for (const n of ["generation_events", "budgets"]) expect(after[n], n).toEqual(before[n]);
    // generation_attempts : 0008 ajoute 2 colonnes (NULL) → mêmes lignes, colonnes d'origine identiques, nouvelles colonnes vides.
    expect(after.generation_attempts!.rows).toBe(before.generation_attempts!.rows);
    expect((await pool.query(`select count(*)::int as n from generation_attempts where reported_cost is not null or reported_currency is not null`)).rows[0].n).toBe(0);

    // cost_records : mêmes lignes, mêmes montants (seule la précision du type s'élargit).
    expect(after.cost_records!.rows).toBe(before.cost_records!.rows);
    expect((await pool.query("select amount::float as a from cost_records order by type")).rows).toEqual(amounts);
    expect((await pool.query("select md5(string_agg(x::text, '|')) as m from (select id, request_id, attempt_no, status, submit_key, remote_job_id, submit_tries, worker_id, started_at, submitted_at, finished_at, error_code, error_message, retryable from generation_attempts order by id) x")).rows[0].m).toBe(attemptsBefore);
    // generation_requests : mêmes lignes, nouvelles colonnes à leurs valeurs sûres.
    expect((await pool.query("select status, outcome_unknown, unknown_resolution, cancel_state, watch_until from generation_requests")).rows)
      .toEqual([{ status: "succeeded", outcome_unknown: false, unknown_resolution: null, cancel_state: null, watch_until: null }]);
    // 0009 : journal des remboursements créé vide ; un état d'annulation n'est accepté que sur une demande annulée.
    expect((await pool.query("select count(*)::int as n from refund_records")).rows[0].n).toBe(0);
    await expect(pool.query("update generation_requests set cancel_state = 'watching', watch_until = now() where id = $1", [ok])).rejects.toMatchObject({ code: "23514" });
    // Nouvelles règles : un coût de nature différente de sa demande est refusé ; un montant à 7 décimales est conservé.
    await expect(pool.query(`insert into cost_records (owner_id, request_id, adapter_id, model_id, type, nature, amount, source) values ($1, $2, 'x', 'y', 'estimated', 'real', 1, 'published')`, [u, ok]))
      .rejects.toMatchObject({ code: expect.stringMatching(/23505|23503/) });
    const r2 = await mk("cle-migration-2", "queued", null);
    await pool.query(`insert into cost_records (owner_id, request_id, adapter_id, model_id, type, nature, amount, currency, source) values ($1, $2, 'c', 'm', 'estimated', 'simulated', 0.0006336, 'USD', 'published')`, [u, r2]);
    expect((await pool.query("select amount::text from cost_records where request_id = $1", [r2])).rows[0].amount).toBe("0.0006336000");
    await expect(pool.query("update generation_requests set unknown_resolution = 'executed' where id = $1", [r2])).rejects.toMatchObject({ code: "23514" });
  });
});

describe("migration 0012 sur une base en 0011 REMPLIE de plans et de répliques", () => {
  it("plans et répliques existants intacts ; nouvelles colonnes à leurs valeurs neutres ; nouvelles tables vides et protégées", async () => {
    await pool.query("drop schema if exists public cascade; drop schema if exists drizzle cascade; create schema public;");
    const dir = await mkdtemp(path.join(tmpdir(), "drama-mig12-"));
    tmpDirs.push(dir);
    await cp(MIGRATIONS, dir, { recursive: true });
    const journal = JSON.parse(await readFile(path.join(dir, "meta/_journal.json"), "utf8"));
    journal.entries = journal.entries.filter((e: { idx: number }) => e.idx <= 11);
    await writeFile(path.join(dir, "meta/_journal.json"), JSON.stringify(journal));
    await runMigrations(DB_URL, dir);
    expect((await tables())).not.toContain("lipsync_tracks");

    // Données 4.7 réalistes : un plan avec deux personnages, une réplique, une réaction.
    const u = (await pool.query("insert into users (email, display_name, password_hash) values ('m12@example.com', 'M', 'x') returning id")).rows[0].id;
    const p = (await pool.query("insert into projects (owner_id, name) values ($1, 'Série') returning id", [u])).rows[0].id;
    const c1 = (await pool.query("insert into characters (owner_id, name) values ($1, 'Yasmine') returning id", [u])).rows[0].id;
    const c2 = (await pool.query("insert into characters (owner_id, name) values ($1, 'Karim') returning id", [u])).rows[0].id;
    const se = (await pool.query("insert into seasons (project_id, number) values ($1, 1) returning id", [p])).rows[0].id;
    const ep = (await pool.query("insert into episodes (season_id, number, title) values ($1, 1, 'Pilote') returning id", [se])).rows[0].id;
    const sq = (await pool.query("insert into sequences (episode_id, position, title) values ($1, 1, 'S1') returning id", [ep])).rows[0].id;
    const sc = (await pool.query("insert into scenes (sequence_id, episode_id, position, title) values ($1, $2, 1, 'Café') returning id", [sq, ep])).rows[0].id;
    const sh = (await pool.query("insert into shots (scene_id, episode_id, position, title) values ($1, $2, 1, 'Plan 1') returning id", [sc, ep])).rows[0].id;
    await pool.query("insert into character_projects (character_id, project_id) values ($1, $3), ($2, $3)", [c1, c2, p]);
    await pool.query("insert into episode_characters (episode_id, character_id) values ($1, $2), ($1, $3)", [ep, c1, c2]);
    await pool.query("insert into scene_characters (scene_id, episode_id, character_id) values ($1, $2, $3), ($1, $2, $4)", [sc, ep, c1, c2]);
    await pool.query("insert into shot_characters (shot_id, scene_id, character_id) values ($1, $2, $3), ($1, $2, $4)", [sh, sc, c1, c2]);
    const b1 = (await pool.query("insert into shot_beats (shot_id, position, kind, character_id) values ($1, 1, 'line', $2) returning id", [sh, c1])).rows[0].id;
    await pool.query("insert into shot_beats (shot_id, position, kind, character_id, description) values ($1, 2, 'reaction', $2, 'sourit')", [sh, c2]);
    await pool.query("insert into dialogue_lines (beat_id, shot_id, character_id, text, measured_duration_ms) values ($1, $2, $3, 'Tu es en retard.', 1500)", [b1, sh, c1]);
    const names = ["shots", "shot_beats", "shot_characters"];
    const before = await fingerprints(names);
    const cols = "beat_id, shot_id, character_id, text, delivery, pronunciation, language, voice_version_id, lip_sync, measured_duration_ms, created_at, updated_at";
    const linesBefore = (await pool.query(`select md5(string_agg(x::text, '|')) as m from (select ${cols} from dialogue_lines order by beat_id) x`)).rows[0].m;

    await runMigrations(DB_URL);
    expect(await fingerprints(names)).toEqual(before);
    expect((await pool.query(`select md5(string_agg(x::text, '|')) as m from (select ${cols} from dialogue_lines order by beat_id) x`)).rows[0].m).toBe(linesBefore);
    expect((await pool.query("select audio_asset_version_id, rate, articulation, pause_before_ms, pause_after_ms, sync_offset_ms, emotion, continues_from_beat_id from dialogue_lines")).rows)
      .toEqual([{ audio_asset_version_id: null, rate: 1, articulation: 1, pause_before_ms: 0, pause_after_ms: 0, sync_offset_ms: 0, emotion: null, continues_from_beat_id: null }]);
    for (const t of ["lipsync_tracks", "shot_performances", "lipsync_jobs", "lipsync_job_events"]) {
      expect((await pool.query(`select count(*)::int as n from ${t}`)).rows[0].n, t).toBe(0);
    }
    // La réplique existante reste modifiable ; les nouvelles contraintes s'appliquent.
    await pool.query("update dialogue_lines set rate = 1.2, pause_before_ms = 300 where beat_id = $1", [b1]);
    await expect(pool.query("update dialogue_lines set rate = 5 where beat_id = $1", [b1])).rejects.toMatchObject({ code: "23514" });
    // Les tables d'historique refusent TRUNCATE.
    await expect(pool.query("truncate lipsync_job_events")).rejects.toBeTruthy();
  });
});
