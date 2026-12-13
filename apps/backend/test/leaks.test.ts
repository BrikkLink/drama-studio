/**
 * Fuites de secrets — en-têtes HTTP (vrai serveur, vraies sockets), traces d'erreurs (500 réelles),
 * SDK fournisseur qui recopie la clé dans ses erreurs, et journaux du serveur.
 * Adaptateurs simulés uniquement : aucun appel externe.
 */
import { PassThrough } from "node:stream";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loggableError } from "../src/lib/errors.js";
import { TEST_KEY_V1, register, setupTestEnv, type TestEnv } from "./helpers.js";

const S_BODY = "fake_ok_FUITE-corps-0123456789abcdef";
const S_REPLACE = "fake_ok_FUITE-remplacement-99887766";
const S_HEADER = "FUITE-entete-Authorization-55443322";
const S_XKEY = "FUITE-entete-x-api-key-11223344";
const S_THROW = "fake_throw_FUITE-sdk-bavard-77665544";
const S_500 = "fake_ok_FUITE-pendant-une-500-424242";
const S_QUERY = "FUITE-dans-l-url-31415926";
const ALL = [S_BODY, S_REPLACE, S_HEADER, S_XKEY, S_THROW, S_500, S_QUERY, TEST_KEY_V1];

let env: TestEnv;
let base = "";
let cookie = "";
const logs: string[] = [];
const seenHeaders: string[] = [];
const seenBodies: string[] = [];

/** Vraie requête HTTP ; on garde les en-têtes BRUTS de chaque réponse. */
async function http(method: string, path: string, body?: unknown, extra: Record<string, string> = {}) {
  const res = await fetch(base + path, {
    method,
    headers: { cookie, origin: "http://localhost:5173", ...(body === undefined ? {} : { "content-type": "application/json" }), ...extra },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  seenHeaders.push([...res.headers.entries()].map(([k, v]) => `${k}: ${v}`).join("\n"));
  seenBodies.push(text);
  return { status: res.status, headers: res.headers, text, json: () => JSON.parse(text) };
}

beforeAll(async () => {
  const stream = new PassThrough();
  stream.on("data", (d) => logs.push(String(d)));
  env = await setupTestEnv({}, { logStream: stream });
  cookie = await register(env.app, "fuites@example.com");
  await env.app.listen({ port: 0, host: "127.0.0.1" });
  base = `http://127.0.0.1:${(env.app.server.address() as AddressInfo).port}`;
});
afterAll(async () => { await env.close(); });

describe("en-têtes HTTP et cache", () => {
  let accountId = "";

  it("parcours complet sur une vraie socket, avec des secrets aussi dans les en-têtes de requête", async () => {
    const secretHeaders = { authorization: `Bearer ${S_HEADER}`, "x-api-key": S_XKEY };
    const created = await http("POST", "/api/provider-accounts", { adapterId: "simulated-image", apiKey: S_BODY }, secretHeaders);
    expect(created.status).toBe(201);
    accountId = created.json().account.id;
    expect((await http("GET", "/api/providers", undefined, secretHeaders)).status).toBe(200);
    expect((await http("GET", `/api/provider-accounts/${accountId}`, undefined, secretHeaders)).status).toBe(200);
    expect((await http("POST", `/api/provider-accounts/${accountId}/credentials`, { apiKey: S_REPLACE }, secretHeaders)).status).toBe(200);
    expect((await http("POST", `/api/provider-accounts/${accountId}/check`, {}, secretHeaders)).status).toBe(200);
    expect((await http("POST", "/api/provider-accounts", { adapterId: "simulated-image", apiKey: S_BODY }, secretHeaders)).status).toBe(409);
    expect((await http("POST", "/api/provider-accounts", { adapterId: "simulated-image", apiKey: `${S_BODY} espace` }, secretHeaders)).status).toBe(400);
    expect((await http("POST", "/api/provider-accounts", { adapterId: "inconnu", apiKey: S_BODY }, secretHeaders)).status).toBe(400);
    // Client maladroit : une clé dans l'URL. La route l'ignore ; le journal ne doit garder que le nom du paramètre.
    expect((await http("GET", `/api/providers/models?kind=image&key=${S_QUERY}`)).status).toBe(200);
  });

  it("aucun en-tête ni corps de réponse ne contient un secret", () => {
    const all = seenHeaders.join("\n") + seenBodies.join("\n");
    expect(seenHeaders.length).toBeGreaterThanOrEqual(8);
    for (const s of ALL) expect(all, s).not.toContain(s);
  });

  it("les réponses du Provider Hub sont interdites de cache ; les en-têtes de sécurité sont présents", async () => {
    for (const p of ["/api/providers", "/api/providers/models", `/api/provider-accounts/${accountId}`]) {
      const r = await http("GET", p);
      expect(r.headers.get("cache-control"), p).toBe("no-store");
      expect(r.headers.get("x-content-type-options")).toBe("nosniff");
      expect(r.headers.get("x-powered-by")).toBeNull();
    }
    const write = await http("POST", `/api/provider-accounts/${accountId}/check`, {});
    expect(write.headers.get("cache-control")).toBe("no-store");
    // Un en-tête Set-Cookie n'apparaît que pour la session, jamais pour une clé.
    expect(seenHeaders.filter((h) => h.includes("set-cookie")).join("\n")).not.toMatch(/fake_|FUITE/);
  });
});

describe("SDK fournisseur qui recopie la clé dans ses erreurs", () => {
  it("message fixe pour l'utilisateur ; rien dans la base, l'activité ou les journaux", async () => {
    const r = await http("POST", "/api/provider-accounts", { adapterId: "simulated-media", apiKey: S_THROW });
    expect(r.status).toBe(201);
    expect(r.json()).toMatchObject({ account: { status: "error", lastErrorCode: "unknown" }, check: { ok: false, error: { code: "unknown" } } });
    expect(r.text).not.toContain("FUITE");
    expect(r.text).not.toContain("example.invalid");
    const db = JSON.stringify((await env.pool.query("select * from provider_accounts")).rows)
      + JSON.stringify((await env.pool.query("select * from activity_logs")).rows);
    expect(db).not.toContain("FUITE");
    const check = await http("POST", `/api/provider-accounts/${r.json().account.id}/check`, {});
    expect(check.text).not.toContain("FUITE");
  });
});

describe("traces d'erreurs : une vraie erreur 500 pendant l'enregistrement d'une clé", () => {
  it("réponse générique, journal sans secret ni valeurs de requête, diagnostic conservé", async () => {
    await env.pool.query("alter table provider_credentials rename to provider_credentials_panne");
    try {
      const r = await http("POST", "/api/provider-accounts", { adapterId: "simulated-image", apiKey: S_500 });
      // Le compte existe déjà (409) : on passe par le remplacement, qui touche la table renommée.
      const acc = (await env.pool.query("select id from provider_accounts where adapter_id = 'simulated-image'")).rows[0].id;
      const r2 = await http("POST", `/api/provider-accounts/${acc}/credentials`, { apiKey: S_500 });
      expect(r.status).toBe(409);
      expect(r2.status).toBe(500);
      expect(r2.json()).toEqual({ error: "internal", message: "Erreur interne" });
    } finally {
      await env.pool.query("alter table provider_credentials_panne rename to provider_credentials");
    }
    const errors = logs.join("").split("\n").filter((l) => l.includes('"level":50'));
    expect(errors.length).toBeGreaterThanOrEqual(1);
    const last = errors.at(-1)!;
    expect(last).toContain("params: [masqués]");
    expect(last).toContain("42P01"); // le diagnostic (code PostgreSQL) reste
    expect(last).not.toMatch(/params: (?!\[masqués\])/);
    expect(last).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12},/); // pas de liste d'identifiants en paramètre
  });
});

describe("journaux du serveur", () => {
  it("aucun secret, quelle que soit sa source (corps, en-têtes, SDK, erreur 500)", () => {
    const text = logs.join("");
    expect(text.length).toBeGreaterThan(2000);
    for (const s of ALL) expect(text, s).not.toContain(s);
    // Les journaux de requêtes ne contiennent aucun en-tête (ni Authorization, ni x-api-key, ni cookie) :
    // seuls méthode, adresse et code de réponse sont écrits. Le masquage (REDACT_PATHS) reste en filet de sécurité.
    expect(text).toContain('"url":"/api/provider-accounts"');
    expect(text).toContain('"url":"/api/providers/models?kind=…&key=…"');
    expect(text.toLowerCase()).not.toMatch(/"(authorization|x-api-key|cookie)"\s*:/);
  });

  it("loggableError retire les valeurs même piégées (retours à la ligne, « : », secrets)", () => {
    const e = new Error(`Failed query: insert into t values ($1, $2)\nparams: ${S_BODY}: piège,ligne\nsuite ${S_REPLACE}`);
    e.stack = `Error: ${e.message}\n    at f (x.js:1:1)`;
    const cause = Object.assign(new Error("duplicate key"), { code: "23505", constraint: "t_uq" });
    (e as Error & { cause: unknown }).cause = cause;
    const out = JSON.stringify(loggableError(e));
    expect(out).not.toContain("FUITE");
    expect(out).toContain("params: [masqués]");
    expect(out).toContain("    at f (x.js:1:1)");
    expect(out).toContain("23505");
    expect(out).toContain("t_uq");
  });
});
