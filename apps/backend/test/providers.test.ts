/**
 * Phase 4.1 — Provider Hub : chiffrement AES-256-GCM versionné, clés API jamais en clair,
 * blocage par fournisseur, rotation et récupération, garanties PostgreSQL.
 * Uniquement des adaptateurs SIMULÉS : aucun appel réseau, aucune génération, aucun coût.
 */
import { execFile } from "node:child_process";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { PassThrough } from "node:stream";
import { inspect, promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDatabase } from "@drama/database";
import { createFakeProvider, createRegistry } from "@drama/providers";
import { CredentialDecryptError, KeyringError, credentialAad, parseKeyring } from "../src/lib/crypto.js";
import { resolveUsableCredential } from "../src/lib/providers.js";
import { DB_URL, TEST_KEY_V1, TEST_KEY_V2, caller, register, setupTestEnv, type TestEnv } from "./helpers.js";

const run = promisify(execFile);
const SECRET_A = "fake_ok_A-tres-secret-0123456789ABCDEF";
const SECRET_A2 = "fake_ok_A-deuxieme-cle-ZYXWVUTSRQPONM";
const SECRET_B = "fake_ok_B-secret-de-b-9988776655443322";
const BAD = "fake_invalid-cle-fausse-55443322110099";

// ---------------------------------------------------------------- chiffrement seul

describe("chiffrement AES-256-GCM", () => {
  const k = parseKeyring(`v1=${TEST_KEY_V1}`);
  const aad = "drama-studio:test:ligne-1";

  it("chiffre puis déchiffre ; IV aléatoire à chaque fois ; tailles IV 12 / tag 16", () => {
    const s1 = k.seal("ma-cle-api", aad);
    const s2 = k.seal("ma-cle-api", aad);
    expect(k.open(s1, aad)).toBe("ma-cle-api");
    expect(s1.iv.length).toBe(12);
    expect(s1.authTag.length).toBe(16);
    expect(s1.iv.equals(s2.iv)).toBe(false);
    expect(s1.ciphertext.equals(s2.ciphertext)).toBe(false);
    expect(s1.ciphertext.toString("utf8")).not.toContain("ma-cle-api");
  });

  it("refuse une donnée altérée ou déplacée (autre ligne, autre compte)", () => {
    const s = k.seal("ma-cle-api", aad);
    expect(() => k.open(s, "drama-studio:test:ligne-2")).toThrow(CredentialDecryptError);
    const tampered = { ...s, ciphertext: Buffer.from(s.ciphertext) };
    tampered.ciphertext[0]! ^= 1;
    expect(() => k.open(tampered, aad)).toThrow(/altérée/);
  });

  it("détecte une mauvaise clé maîtresse sous le même nom de version (empreinte)", () => {
    const s = k.seal("x-y-z-cle", aad);
    const other = parseKeyring(`v1=${TEST_KEY_V2}`);
    try { other.open(s, aad); expect.unreachable(); } catch (e) { expect((e as CredentialDecryptError).code).toBe("fingerprint_mismatch"); }
  });

  it("version inconnue → erreur claire ; ajouter v2 ne rend pas v1 illisible", () => {
    const s = k.seal("cle-chiffree-en-v1", aad);
    const both = parseKeyring(`v1=${TEST_KEY_V1};v2=${TEST_KEY_V2};active=v2`);
    expect(both.open(s, aad)).toBe("cle-chiffree-en-v1");
    expect(both.seal("nouvelle", aad).keyVersion).toBe("v2");
    const onlyV2 = parseKeyring(`v2=${TEST_KEY_V2}`);
    try { onlyV2.open(s, aad); expect.unreachable(); } catch (e) { expect((e as CredentialDecryptError).code).toBe("unknown_key_version"); }
  });

  it("le trousseau ne révèle jamais ses clés (JSON, console, erreurs)", () => {
    const both = parseKeyring(`v1=${TEST_KEY_V1};v2=${TEST_KEY_V2}`);
    const shown = JSON.stringify(both) + inspect(both) + String(both);
    expect(shown).not.toContain(TEST_KEY_V1);
    expect(shown).not.toContain(TEST_KEY_V2);
    expect(JSON.parse(JSON.stringify(both))).toEqual({ active: "v2", versions: ["v1", "v2"] });
    const short = TEST_KEY_V1.slice(0, 20);
    try { parseKeyring(`v1=${short}`); expect.unreachable(); } catch (e) {
      expect(e).toBeInstanceOf(KeyringError);
      expect((e as Error).message).not.toContain(short);
    }
    expect(() => parseKeyring("v1=abc;v1=abc")).toThrow(KeyringError);
    expect(() => parseKeyring(`v1=${TEST_KEY_V1};active=v9`)).toThrow(/absente/);
  });
});

describe("registre des adaptateurs", () => {
  it("aucun adaptateur simulé quand ils sont désactivés (production)", () => {
    expect([...createRegistry({ simulated: false }).keys()]).toEqual([]);
    expect([...createRegistry({ simulated: true }).keys()]).toEqual(["simulated-image", "simulated-media"]);
  });
  // Phase 4.3 : le simulateur annonce un coût SIMULÉ (0,04 €/image) pour exercer les budgets — jamais une dépense réelle.
  it("le faux adaptateur ne produit que du simulé, sans réseau, à coût simulé", async () => {
    const p = createFakeProvider({ id: "t", label: "t", kinds: ["image"] });
    expect(p.manifest.simulated).toBe(true);
    const done = await p.submit({ apiKey: "fake_ok" }, { modelId: "image-free", prompt: "chat" }, "k1");
    expect(done).toMatchObject({ state: "done", cost: { amount: 0.04 } });
    expect(p.estimate({ modelId: "image-unpriced", prompt: "x" })).toBeNull();
    expect(await p.submit({ apiKey: "fake_ok" }, { modelId: "image-free", prompt: "[[fail:timeout]]" }, "k2"))
      .toMatchObject({ state: "failed", error: { code: "timeout", retryable: true } });
    const q = await p.submit({ apiKey: "fake_ok" }, { modelId: "image-unpriced", prompt: "x" }, "k3");
    expect(q.state).toBe("queued");
    const id = (q as { remoteJobId: string }).remoteJobId;
    expect((await p.poll({ apiKey: "fake_ok" }, id)).state).toBe("running");
    expect((await p.poll({ apiKey: "fake_ok" }, id)).state).toBe("done");
    expect((await p.checkConnection({ apiKey: BAD }))).toMatchObject({ ok: false, error: { code: "auth_invalid", retryable: false } });
  });
});

// ---------------------------------------------------------------- API + base

let env: TestEnv;
let call: ReturnType<typeof caller>;
let A = ""; let B = "";
const logs: string[] = [];
let accA = ""; let accB = "";
const pools: Array<{ end: () => Promise<void> }> = [];
let sharedDb: ReturnType<typeof createDatabase> | null = null;
/** Une seule connexion annexe pour les appels directs au service. */
const shared = () => { if (!sharedDb) { sharedDb = createDatabase(DB_URL); pools.push(sharedDb.pool); } return sharedDb; };

beforeAll(async () => {
  const stream = new PassThrough();
  stream.on("data", (d) => logs.push(String(d)));
  env = await setupTestEnv({}, { logStream: stream });
  call = caller(env.app);
  A = await register(env.app, "a@example.com");
  B = await register(env.app, "b@example.com");
});
afterAll(async () => { for (const p of pools) await p.end(); await env.close(); });

const providerFor = () => ({ registry: createRegistry({ simulated: true }), keyring: parseKeyring(`v1=${TEST_KEY_V1}`) });
const userId = async (email: string) => (await env.pool.query("select id from users where email = $1", [email])).rows[0].id as string;

describe("Provider Hub — API", () => {
  it("liste les adaptateurs simulés, chiffrement prêt, aucun compte", async () => {
    const res = await call(A, "GET", "/api/providers");
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.encryption).toBe("ready");
    expect(body.adapters.map((a: { id: string }) => a.id)).toEqual(["simulated-image", "simulated-media"]);
    expect(body.adapters.every((a: { simulated: boolean; account: unknown }) => a.simulated && a.account === null)).toBe(true);
  });

  it("catalogue : modèles par type, prix inconnu = null", async () => {
    const img = (await call(A, "GET", "/api/providers/models?kind=image")).json().items;
    expect(img.map((m: { modelId: string }) => m.modelId)).toEqual(["image-free", "image-unpriced"]);
    expect(img.find((m: { modelId: string }) => m.modelId === "image-unpriced").pricing).toBeNull();
    expect((await call(A, "GET", "/api/providers/models?kind=voice")).json().items).toHaveLength(2);
    expect((await call(A, "GET", "/api/providers/models?kind=hack")).statusCode).toBe(400);
  });

  it("enregistre une clé : réponse sans la clé, 4 derniers caractères seulement, vérification OK → actif", async () => {
    const res = await call(A, "POST", "/api/provider-accounts", { adapterId: "simulated-image", apiKey: SECRET_A });
    expect(res.statusCode).toBe(201);
    expect(res.body).not.toContain(SECRET_A);
    expect(res.body).not.toContain(SECRET_A.slice(0, 12));
    const { account, check } = res.json();
    accA = account.id;
    expect(check).toEqual({ ok: true });
    expect(account).toMatchObject({ status: "active", credential: { last4: "CDEF", keyVersion: "v1", revokedAt: null } });
    accB = (await call(B, "POST", "/api/provider-accounts", { adapterId: "simulated-image", apiKey: SECRET_B })).json().account.id;
  });

  it("un deuxième compte pour le même fournisseur est refusé (409)", async () => {
    const res = await call(A, "POST", "/api/provider-accounts", { adapterId: "simulated-image", apiKey: SECRET_A2 });
    expect(res.statusCode).toBe(409);
  });

  it("fournisseur inconnu → 400 ; clé mal formée → 400 sans recopier la valeur", async () => {
    expect((await call(A, "POST", "/api/provider-accounts", { adapterId: "openai", apiKey: SECRET_A })).statusCode).toBe(400);
    const weird = "fake_ok AVEC-ESPACE-secret-xyz";
    const res = await call(A, "POST", "/api/provider-accounts", { adapterId: "simulated-media", apiKey: weird });
    expect(res.statusCode).toBe(400);
    expect(res.body).not.toContain("AVEC-ESPACE");
  });

  it("la base ne contient la clé que chiffrée (ni en clair, ni en base64, ni en hex)", async () => {
    const rows = (await env.pool.query("select * from provider_credentials")).rows;
    const dump = JSON.stringify(rows.map((r) => ({ ...r, ciphertext: r.ciphertext?.toString("latin1") })));
    for (const s of [SECRET_A, SECRET_B]) {
      expect(dump).not.toContain(s);
      expect(dump).not.toContain(Buffer.from(s).toString("base64"));
      expect(dump).not.toContain(Buffer.from(s).toString("hex"));
    }
    const all = (await env.pool.query(`select string_agg(t::text, '|') as s from (select * from activity_logs) t`)).rows[0].s as string;
    expect(all).not.toContain(SECRET_A);
  });

  it("remplacer la clé révoque l'ancienne (chiffré effacé), garde l'historique, ne touche pas B", async () => {
    const res = await call(A, "POST", `/api/provider-accounts/${accA}/credentials`, { apiKey: SECRET_A2 });
    expect(res.statusCode).toBe(200);
    expect(res.body).not.toContain(SECRET_A2);
    const hist = (await call(A, "GET", `/api/provider-accounts/${accA}`)).json().history;
    expect(hist).toHaveLength(2);
    expect(hist[1]).toMatchObject({ last4: "CDEF", revokeReason: "replaced" });
    expect(hist[0]).toMatchObject({ last4: "PONM", revokedAt: null });
    const old = (await env.pool.query("select ciphertext, iv, auth_tag from provider_credentials where revoke_reason = 'replaced'")).rows[0];
    expect(old).toEqual({ ciphertext: null, iv: null, auth_tag: null });
    const usable = await resolveUsableCredential(shared().db, providerFor(), await userId("a@example.com"), "simulated-image");
    expect(usable.credential.apiKey).toBe(SECRET_A2);
    const forB = await resolveUsableCredential(shared().db, providerFor(), await userId("b@example.com"), "simulated-image");
    expect(forB.credential.apiKey).toBe(SECRET_B);
  });

  it("clé incorrecte : bloque UNIQUEMENT ce fournisseur ; l'autre reste utilisable", async () => {
    const media = await call(A, "POST", "/api/provider-accounts", { adapterId: "simulated-media", apiKey: BAD });
    expect(media.statusCode).toBe(201);
    expect(media.json()).toMatchObject({ account: { status: "error", lastErrorCode: "auth_invalid" }, check: { ok: false, error: { code: "auth_invalid" } } });
    expect(media.body).not.toContain(BAD);
    const { db } = shared();
    const uid = await userId("a@example.com");
    await expect(resolveUsableCredential(db, providerFor(), uid, "simulated-media")).rejects.toMatchObject({ code: "provider_blocked" });
    expect((await resolveUsableCredential(db, providerFor(), uid, "simulated-image")).credential.apiKey).toBe(SECRET_A2);
    const list = (await call(A, "GET", "/api/providers")).json().adapters;
    expect(list.map((a: { account: { status: string } }) => a.account.status)).toEqual(["active", "error"]);
  });

  it("clé révoquée : bloque ce fournisseur, l'autre compte n'est pas touché", async () => {
    expect((await call(A, "POST", `/api/provider-accounts/${accA}/revoke`, {})).statusCode).toBe(400); // confirmation obligatoire
    const res = await call(A, "POST", `/api/provider-accounts/${accA}/revoke`, { confirm: true });
    expect(res.json().account).toMatchObject({ status: "not_configured", credential: null });
    const { db } = shared();
    await expect(resolveUsableCredential(db, providerFor(), await userId("a@example.com"), "simulated-image")).rejects.toMatchObject({ code: "provider_blocked" });
    expect((await call(A, "POST", `/api/provider-accounts/${accA}/check`, {})).statusCode).toBe(409);
    expect((await resolveUsableCredential(db, providerFor(), await userId("b@example.com"), "simulated-image")).credential.apiKey).toBe(SECRET_B);
    // Nouvelle clé après révocation : réactive le compte.
    const back = await call(A, "POST", `/api/provider-accounts/${accA}/credentials`, { apiKey: SECRET_A });
    expect(back.json().account.status).toBe("active");
  });

  it("B ne voit ni ne modifie jamais le compte ou les clés de A", async () => {
    for (const [m, url, body] of [
      ["GET", `/api/provider-accounts/${accA}`, undefined],
      ["POST", `/api/provider-accounts/${accA}/credentials`, { apiKey: SECRET_B }],
      ["POST", `/api/provider-accounts/${accA}/check`, {}],
      ["POST", `/api/provider-accounts/${accA}/revoke`, { confirm: true }],
    ] as const) {
      const res = await call(B, m, url, body);
      expect(res.statusCode, url).toBe(404);
      expect(res.body).not.toContain("PONM");
    }
    const bList = JSON.stringify((await call(B, "GET", "/api/providers")).json());
    expect(bList).not.toContain(accA);
    expect((await call(A, "GET", `/api/provider-accounts/${accA}`)).json().account.status).toBe("active");
  });

  it("aucune clé dans les journaux du serveur (requêtes réussies, refusées, en erreur)", () => {
    const text = logs.join("");
    expect(text.length).toBeGreaterThan(1000);
    for (const s of [SECRET_A, SECRET_A2, SECRET_B, BAD, TEST_KEY_V1]) expect(text).not.toContain(s);
  });
});

describe("garanties PostgreSQL (écritures SQL directes)", () => {
  it("une clé ne peut pas être rattachée au compte fournisseur d'un autre utilisateur (clé composée)", async () => {
    const uidB = await userId("b@example.com");
    await expect(env.pool.query(
      // Ligne révoquée (sans chiffré) : seule la clé composée (compte, utilisateur) peut la refuser.
      `insert into provider_credentials (id, account_id, user_id, key_version, key_fingerprint, last4, revoked_at, revoke_reason)
       values (gen_random_uuid(), $1, $2, 'v1', '0123456789abcdef', 'abcd', now(), 'replaced')`, [accA, uidB],
    )).rejects.toMatchObject({ code: "23503", constraint: "provider_credentials_account_same_user_fk" });
  });
  it("une clé révoquée ne peut pas garder son chiffré ; une clé active doit l'avoir ; IV de 12 octets", async () => {
    const uidA = await userId("a@example.com");
    const base = `insert into provider_credentials (id, account_id, user_id, key_version, key_fingerprint, ciphertext, iv, auth_tag, last4, revoked_at, revoke_reason) values (gen_random_uuid(), $1, $2, 'v1', '0123456789abcdef', `;
    await expect(env.pool.query(base + `'\\x00', '\\x000000000000000000000000', '\\x00000000000000000000000000000000', 'abcd', now(), 'replaced')`, [accA, uidA])).rejects.toMatchObject({ code: "23514" });
    await expect(env.pool.query(base + `null, null, null, 'abcd', null, null)`, [accA, uidA])).rejects.toMatchObject({ code: "23514" });
    await expect(env.pool.query(base + `'\\x00', '\\x0000', '\\x00000000000000000000000000000000', 'abcd', now(), 'replaced')`, [accA, uidA])).rejects.toMatchObject({ code: "23514" });
  });
  it("deux clés actives sur le même compte sont impossibles", async () => {
    const uidA = await userId("a@example.com");
    await expect(env.pool.query(
      `insert into provider_credentials (id, account_id, user_id, key_version, key_fingerprint, ciphertext, iv, auth_tag, last4)
       values (gen_random_uuid(), $1, $2, 'v1', '0123456789abcdef', '\\x00', '\\x000000000000000000000000', '\\x00000000000000000000000000000000', 'abcd')`, [accA, uidA],
    )).rejects.toMatchObject({ code: "23505" });
  });
  it("un chiffré recopié sur le compte d'un autre ne se déchiffre pas (données associées)", async () => {
    const k = parseKeyring(`v1=${TEST_KEY_V1}`);
    const a = (await env.pool.query("select c.*, a.adapter_id from provider_credentials c join provider_accounts a on a.id = c.account_id where c.account_id = $1 and c.revoked_at is null", [accA])).rows[0];
    const sealed = { keyVersion: a.key_version, keyFingerprint: a.key_fingerprint, ciphertext: a.ciphertext, iv: a.iv, authTag: a.auth_tag };
    expect(k.open(sealed, credentialAad({ id: a.id, accountId: a.account_id, userId: a.user_id, adapterId: a.adapter_id }))).toBe(SECRET_A);
    const uidB = await userId("b@example.com");
    expect(() => k.open(sealed, credentialAad({ id: a.id, accountId: accB, userId: uidB, adapterId: a.adapter_id }))).toThrow(CredentialDecryptError);
  });
});

describe("sauvegarde : la copie de la base ne contient aucune clé en clair", () => {
  it("pg_dump complet sans aucune clé API ni clé maîtresse", async () => {
    const { stdout } = await run("pg_dump", ["--no-owner", "--data-only", DB_URL], { maxBuffer: 64 * 1024 * 1024 });
    expect(stdout).toContain("provider_credentials");
    for (const s of [SECRET_A, SECRET_A2, SECRET_B, BAD, TEST_KEY_V1, TEST_KEY_V2]) {
      expect(stdout).not.toContain(s);
      expect(stdout).not.toContain(Buffer.from(s).toString("hex"));
    }
  });
});

describe("rotation et récupération (outil drama-credentials, vraie base)", () => {
  const cli = (args: string[], keyring: string) => run("npx", ["tsx", "src/cli/credentials.ts", ...args], {
    cwd: path.resolve(import.meta.dirname, ".."),
    env: { ...process.env, DATABASE_URL: DB_URL, CREDENTIALS_KEYRING: keyring, CREDENTIALS_KEYRING_FILE: "" },
  });
  const V12 = `v1=${TEST_KEY_V1};v2=${TEST_KEY_V2};active=v2`;

  it("status et verify : tout est déchiffrable en v1, aucune clé affichée", async () => {
    const st = await cli(["status"], `v1=${TEST_KEY_V1}`);
    expect(st.stdout).toMatch(/v1 : 3 clé\(s\) API active\(s\)/);
    const v = await cli(["verify"], `v1=${TEST_KEY_V1}`);
    expect(v.stdout).toContain("Déchiffrables : 3");
    expect(st.stdout + v.stdout).not.toContain(TEST_KEY_V1);
  });

  it("nouvelle clé v2 active : les données v1 restent lisibles avant même la rotation", async () => {
    const st = await cli(["status"], V12);
    expect(st.stdout).toContain("active v2");
    expect((await cli(["verify"], V12)).stdout).toContain("Déchiffrables : 3");
  });

  it("rotate : tout passe en v2, chaque valeur est identique après re-chiffrement", async () => {
    const r = await cli(["rotate"], V12);
    expect(r.stdout).toContain("3 re-chiffrée(s), 0 échec(s)");
    const versions = (await env.pool.query("select distinct key_version from provider_credentials where revoked_at is null")).rows;
    expect(versions).toEqual([{ key_version: "v2" }]);
    const { db } = shared();
    const k2 = { registry: createRegistry({ simulated: true }), keyring: parseKeyring(`v2=${TEST_KEY_V2}`) };
    expect((await resolveUsableCredential(db, k2, await userId("a@example.com"), "simulated-image")).credential.apiKey).toBe(SECRET_A);
    expect((await resolveUsableCredential(db, k2, await userId("b@example.com"), "simulated-image")).credential.apiKey).toBe(SECRET_B);
    expect((await cli(["rotate"], V12)).stdout).toContain("0 re-chiffrée(s), 0 échec(s), 0 déjà à jour");
  });

  it("l'API redémarrée avec le trousseau v1+v2 lit les clés re-chiffrées", async () => {
    const env2 = await setupTestEnvKeep(V12);
    const res = await caller(env2.app)(A, "POST", `/api/provider-accounts/${accA}/check`, {});
    expect(res.json().check).toEqual({ ok: true });
    await env2.app.close();
  });

  it("clé maîtresse perdue : les clés API concernées sont révoquées, rien d'autre ne change", async () => {
    const before = (await env.pool.query("select count(*)::int as n from projects")).rows[0].n;
    const r = await cli(["mark-lost", "v2", "--confirm"], `v3=${TEST_KEY_V1}`);
    expect(r.stdout).toContain("3 clé(s) API chiffrée(s) avec v2 révoquée(s)");
    const st = (await env.pool.query("select status, last_error_code from provider_accounts where id = $1", [accA])).rows[0];
    expect(st).toEqual({ status: "not_configured", last_error_code: "master_key_lost" });
    expect((await env.pool.query("select count(*)::int as n from projects")).rows[0].n).toBe(before);
    expect((await env.pool.query("select count(*)::int as n from provider_credentials where ciphertext is not null")).rows[0].n).toBe(0);
    await expect(cli(["mark-lost", "v2"], `v3=${TEST_KEY_V1}`)).rejects.toThrow(); // confirmation obligatoire
  });
});

describe("serveur sans trousseau : rien d'existant ne casse", () => {
  it("Provider Hub en lecture, enregistrement refusé (503), autres modules intacts", async () => {
    const env3 = await setupTestEnvKeep("");
    const c = caller(env3.app);
    expect((await c(A, "GET", "/api/providers")).json().encryption).toBe("not_configured");
    const res = await c(A, "POST", "/api/provider-accounts", { adapterId: "simulated-media", apiKey: SECRET_A });
    expect(res.statusCode).toBe(503);
    expect((await c(A, "GET", "/api/projects")).statusCode).toBe(200);
    expect((await c(A, "GET", "/api/characters")).statusCode).toBe(200);
    await env3.app.close();
  });
});

/** Deuxième application sur la même base (sans la remettre à zéro), avec un autre trousseau. */
async function setupTestEnvKeep(keyring: string) {
  const { buildApp } = await import("../src/app.js");
  const { loadConfig } = await import("../src/config.js");
  const extra = createDatabase(DB_URL);
  pools.push(extra.pool);
  const { db } = extra;
  const config = loadConfig({
    NODE_ENV: "test", DATABASE_URL: DB_URL, STORAGE_DIR: env.storageDir, WEB_ORIGIN: "http://localhost:5173", GENERATION_WORKER: "false",
    ...(keyring ? { CREDENTIALS_KEYRING: keyring } : {}),
  });
  return { app: await buildApp(config, db, { logger: false }) };
}

// Garde-fou : aucun fichier source de ce paquet ne contient d'appel réseau en phase 4.1.
describe("aucun appel réseau dans les adaptateurs", () => {
  // Phase 4.4 (règle durcie, justifiée par l'arrivée des vrais adaptateurs) : un SEUL point d'appel réseau,
  // `deps.fetch` dans http.ts, injecté par le registre ; aucun module réseau bas niveau ; simulateurs sans réseau.
  it("packages/providers : un seul point d'appel réseau (http.ts), aucun dans les simulateurs", async () => {
    const dir = path.resolve(import.meta.dirname, "../../../packages/providers/src");
    for (const f of await readdir(dir)) {
      const src = await readFile(path.join(dir, f), "utf8");
      expect(src, f).not.toMatch(/node:https?|node:net|node:tls|node:dgram|from "(undici|axios|got|node-fetch)"/);
      if (f === "http.ts") { expect(src).toMatch(/deps\.fetch\(/); continue; }
      if (f === "index.ts") { expect(src.match(/globalThis\.fetch/g)?.length).toBe(1); continue; }
      expect(src, f).not.toMatch(/\bfetch\(|globalThis\.fetch/);
    }
  });
});
