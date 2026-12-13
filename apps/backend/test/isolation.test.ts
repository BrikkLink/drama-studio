/**
 * Isolation entre comptes : le compte B tente d'agir sur chaque ressource du compte A,
 * par l'URL (identifiant de A) ou par le corps de la requête (identifiant de A glissé dans une requête légitime).
 *
 * Un test de COUVERTURE échoue si une nouvelle route protégée est ajoutée sans être attaquée ici.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { caller, register, setupTestEnv, upload, type TestEnv } from "./helpers.js";

let env: TestEnv;
let call: ReturnType<typeof caller>;
let A = "";
let B = "";
const a: Record<string, string> = {};
const b: Record<string, string> = {};

/** Routes sans identifiant de ressource : publiques, ou limitées par construction au compte connecté. */
const SELF_SCOPED = new Set([
  "GET /api/health", "GET /api/auth/status", "POST /api/auth/register", "POST /api/auth/login", "POST /api/auth/logout",
  "GET /api/auth/me", "POST /api/auth/passkeys/login/options", "POST /api/auth/passkeys/login/verify",
  "GET /api/auth/passkeys", "POST /api/auth/passkeys/register/options", "POST /api/auth/passkeys/register/verify",
  "GET /api/dashboard", "GET /api/projects", "POST /api/projects", "GET /api/assets", "POST /api/assets",
  "GET /api/characters", "POST /api/characters",
]);

/** Une attaque par route protégée : clé = « MÉTHODE motif-de-route ». */
function attacks(): Record<string, { url: string; body?: unknown }> {
  return {
    "POST /api/auth/passkeys/:id/remove": { url: `/api/auth/passkeys/${a.passkey}/remove` },
    "POST /api/projects/:id/archive": { url: `/api/projects/${a.project}/archive` },
    "GET /api/projects/:id": { url: `/api/projects/${a.project}` },
    "POST /api/projects/:id/seasons": { url: `/api/projects/${a.project}/seasons`, body: { number: 9 } },
    "POST /api/seasons/:id/episodes": { url: `/api/seasons/${a.season}/episodes`, body: { number: 9, title: "x" } },
    "POST /api/episodes/:id/archive": { url: `/api/episodes/${a.episode}/archive` },
    "POST /api/episodes/:id/characters": { url: `/api/episodes/${a.episode}/characters`, body: { characterId: b.character } },
    "POST /api/episodes/:id/characters/:characterId/remove": { url: `/api/episodes/${a.episode}/characters/${a.character}/remove` },
    "GET /api/assets/:id": { url: `/api/assets/${a.image}` },
    "GET /api/assets/:id/versions/:version/file": { url: `/api/assets/${a.image}/versions/1/file` },
    "POST /api/assets/:id/archive": { url: `/api/assets/${a.image}/archive` },
    "GET /api/characters/:id": { url: `/api/characters/${a.character}` },
    "PATCH /api/characters/:id": { url: `/api/characters/${a.character}`, body: { name: "Piraté" } },
    "GET /api/characters/:id/revisions": { url: `/api/characters/${a.character}/revisions` },
    "POST /api/characters/:id/archive": { url: `/api/characters/${a.character}/archive` },
    "POST /api/characters/:id/restore": { url: `/api/characters/${a.character}/restore` },
    "POST /api/characters/:id/projects": { url: `/api/characters/${a.character}/projects`, body: { projectId: b.project } },
    "POST /api/characters/:id/projects/:projectId/remove": { url: `/api/characters/${a.character}/projects/${a.project}/remove` },
    "POST /api/characters/:id/outfits": { url: `/api/characters/${a.character}/outfits`, body: { name: "x" } },
    "PATCH /api/characters/:id/outfits/:itemId": { url: `/api/characters/${a.character}/outfits/${a.outfit}`, body: { name: "x" } },
    "POST /api/characters/:id/outfits/:itemId/archive": { url: `/api/characters/${a.character}/outfits/${a.outfit}/archive` },
    "POST /api/characters/:id/expressions": { url: `/api/characters/${a.character}/expressions`, body: { name: "x" } },
    "PATCH /api/characters/:id/expressions/:itemId": { url: `/api/characters/${a.character}/expressions/${a.expression}`, body: { name: "x" } },
    "POST /api/characters/:id/expressions/:itemId/archive": { url: `/api/characters/${a.character}/expressions/${a.expression}/archive` },
    "POST /api/characters/:id/voices": { url: `/api/characters/${a.character}/voices`, body: { name: "x" } },
    "PATCH /api/characters/:id/voices/:itemId": { url: `/api/characters/${a.character}/voices/${a.voice}`, body: { name: "x" } },
    "POST /api/characters/:id/voices/:itemId/archive": { url: `/api/characters/${a.character}/voices/${a.voice}/archive` },
    "POST /api/characters/:id/references": { url: `/api/characters/${a.character}/references`, body: { kind: "pose", assetId: b.image } },
    "PATCH /api/references/:id": { url: `/api/references/${a.reference}`, body: { isPriority: true } },
    "POST /api/references/:id/versions": { url: `/api/references/${a.reference}/versions`, body: { assetId: b.image, confirmReplaceValidated: true } },
    "POST /api/references/:id/current": { url: `/api/references/${a.reference}/current`, body: { versionId: a.version1, confirmReplaceValidated: true } },
    "POST /api/references/:id/versions/:versionId/validate": { url: `/api/references/${a.reference}/versions/${a.version1}/validate` },
    "POST /api/references/:id/versions/:versionId/reject": { url: `/api/references/${a.reference}/versions/${a.version1}/reject` },
    "POST /api/references/:id/archive": { url: `/api/references/${a.reference}/archive`, body: { confirm: true } },
  };
}

/** Attaques « par le corps » : B utilise SES ressources mais glisse un identifiant de A. */
function bodyAttacks(): Array<{ name: string; method: string; url: string; body: unknown }> {
  return [
    { name: "relier son personnage au projet de A", method: "POST", url: `/api/characters/${b.character}/projects`, body: { projectId: a.project } },
    { name: "utiliser l'image de A comme référence", method: "POST", url: `/api/characters/${b.character}/references`, body: { kind: "pose", assetId: a.image } },
    { name: "rattacher une image à la tenue de A", method: "POST", url: `/api/characters/${b.character}/references`, body: { kind: "outfit", outfitId: a.outfit, assetId: b.image } },
    { name: "rattacher une image à l'expression de A", method: "POST", url: `/api/characters/${b.character}/references`, body: { kind: "expression", expressionId: a.expression, assetId: b.image } },
    { name: "utiliser l'audio de A comme échantillon", method: "POST", url: `/api/characters/${b.character}/voices`, body: { name: "x", sampleAssetId: a.audio } },
    { name: "nouvelle version avec l'image de A", method: "POST", url: `/api/references/${b.reference}/versions`, body: { assetId: a.image } },
    { name: "pointer sa référence vers une version de A", method: "POST", url: `/api/references/${b.reference}/current`, body: { versionId: a.version1, confirmReplaceValidated: true } },
    { name: "valider une version de A via sa propre référence", method: "POST", url: `/api/references/${b.reference}/versions/${a.version1}/validate`, body: {} },
    { name: "modifier la tenue de A via son propre personnage", method: "PATCH", url: `/api/characters/${b.character}/outfits/${a.outfit}`, body: { name: "x" } },
    { name: "modifier la voix de A via son propre personnage", method: "PATCH", url: `/api/characters/${b.character}/voices/${a.voice}`, body: { name: "x" } },
    { name: "mettre le personnage de A dans son épisode", method: "POST", url: `/api/episodes/${b.episode}/characters`, body: { characterId: a.character } },
  ];
}

async function snapshotA() {
  const get = async (url: string) => (await call(A, "GET", url)).json();
  const strip = (o: unknown) => JSON.parse(JSON.stringify(o, (k, v) => (k === "lastSeenAt" ? undefined : v)));
  return strip({
    character: await get(`/api/characters/${a.character}`),
    revisions: await get(`/api/characters/${a.character}/revisions`),
    project: await get(`/api/projects/${a.project}`),
    asset: await get(`/api/assets/${a.image}`),
    passkeys: await get("/api/auth/passkeys"),
  });
}

beforeAll(async () => {
  env = await setupTestEnv();
  call = caller(env.app);
  A = await register(env.app, "a@example.com");
  B = await register(env.app, "b@example.com");

  for (const [who, cookie, store] of [["A", A, a], ["B", B, b]] as const) {
    store.image = await upload(env.app, cookie, who === "A" ? "img.png" : "face.png");
    store.audio = await upload(env.app, cookie, "a.wav");
    store.project = (await call(cookie, "POST", "/api/projects", { name: `Projet ${who}` })).json().project.id;
    store.season = (await call(cookie, "POST", `/api/projects/${store.project}/seasons`, { number: 1 })).json().season.id;
    store.episode = (await call(cookie, "POST", `/api/seasons/${store.season}/episodes`, { number: 1, title: "E1" })).json().episode.id;
    store.character = (await call(cookie, "POST", "/api/characters", { name: `Perso ${who}` })).json().character.id;
    await call(cookie, "POST", `/api/characters/${store.character}/projects`, { projectId: store.project });
    await call(cookie, "POST", `/api/episodes/${store.episode}/characters`, { characterId: store.character });
    store.outfit = (await call(cookie, "POST", `/api/characters/${store.character}/outfits`, { name: "Tenue" })).json().item.id;
    store.expression = (await call(cookie, "POST", `/api/characters/${store.character}/expressions`, { name: "Joie" })).json().item.id;
    store.voice = (await call(cookie, "POST", `/api/characters/${store.character}/voices`, { name: "Voix", sampleAssetId: store.audio })).json().item.id;
    const ref = (await call(cookie, "POST", `/api/characters/${store.character}/references`, { kind: "portrait", assetId: store.image })).json();
    store.reference = ref.reference.id;
    store.version1 = ref.version.id;
  }
  // Passkey de A, insérée directement (la création réelle exige un authentificateur, testée en E2E).
  a.passkey = "cGFzc2tleS1kZS1h";
  await env.pool.query(
    `insert into passkeys (id, user_id, public_key, device_type, name)
     select $1, id, 'AAAA', 'singleDevice', 'Téléphone de A' from users where email = 'a@example.com'`, [a.passkey]);
});

afterAll(async () => { await env.close(); });

describe("couverture", () => {
  it("chaque route protégée avec identifiant est attaquée dans ce fichier", () => {
    const covered = new Set(Object.keys(attacks()));
    const missing = env.app.routeList
      .map((r) => `${r.method} ${r.url}`)
      .filter((k) => k.includes("/api/") && !SELF_SCOPED.has(k) && !covered.has(k));
    expect(missing).toEqual([]);
    // Et rien d'obsolète dans la matrice.
    const existing = new Set(env.app.routeList.map((r) => `${r.method} ${r.url}`));
    expect([...covered].filter((k) => !existing.has(k))).toEqual([]);
  });
});

describe("témoin : les mêmes adresses fonctionnent pour le propriétaire", () => {
  it("A obtient 200 sur chaque route de lecture attaquée", async () => {
    const reads = Object.entries(attacks()).filter(([k]) => k.startsWith("GET "));
    expect(reads.length).toBeGreaterThanOrEqual(5);
    for (const [, atk] of reads) expect((await call(A, "GET", atk.url)).statusCode).toBe(200);
  });
  it("tous les identifiants de la matrice sont définis", () => {
    for (const [k, atk] of Object.entries(attacks())) expect(atk.url, k).not.toContain("undefined");
    for (const atk of bodyAttacks()) expect(JSON.stringify(atk), atk.name).not.toContain("undefined");
  });
});

describe("le compte B ne peut rien faire sur les ressources du compte A", () => {
  let before: unknown;
  beforeAll(async () => { before = await snapshotA(); });

  it("chaque route répond 404 (ressource invisible), sans rien révéler", async () => {
    const results: string[] = [];
    for (const [key, atk] of Object.entries(attacks())) {
      const method = key.split(" ")[0]!;
      const res = await call(B, method, atk.url, atk.body ?? (method === "GET" ? undefined : {}));
      if (res.statusCode !== 404) results.push(`${key} → ${res.statusCode}`);
      expect(res.body).not.toContain(a.character === atk.url ? "x" : "Perso A");
    }
    expect(results).toEqual([]);
  });

  it("chaque attaque par le corps de requête est refusée (404)", async () => {
    const results: string[] = [];
    for (const atk of bodyAttacks()) {
      const res = await call(B, atk.method, atk.url, atk.body);
      if (res.statusCode !== 404) results.push(`${atk.name} → ${res.statusCode}`);
    }
    expect(results).toEqual([]);
  });

  it("sans session, toutes ces routes répondent 401", async () => {
    const results: string[] = [];
    for (const [key, atk] of Object.entries(attacks())) {
      const method = key.split(" ")[0]!;
      const res = await call("", method, atk.url, atk.body ?? (method === "GET" ? undefined : {}));
      if (res.statusCode !== 401) results.push(`${key} → ${res.statusCode}`);
    }
    expect(results).toEqual([]);
  });

  it("les données de A sont strictement identiques après toutes les attaques", async () => {
    expect(await snapshotA()).toEqual(before);
  });

  it("les listes et le tableau de bord de B ne contiennent rien de A", async () => {
    const lists = [
      ["/api/projects", a.project], ["/api/assets", a.image], ["/api/characters", a.character],
    ] as const;
    for (const [url, id] of lists) {
      const body = (await call(B, "GET", url)).body;
      expect(body).not.toContain(id);
    }
    expect((await call(B, "GET", "/api/assets?kind=audio")).body).not.toContain(a.audio);
    const dash = (await call(B, "GET", "/api/dashboard")).json();
    expect(dash).toMatchObject({ projects: 1, characters: 1, episodes: 1, assets: 2 });
    expect(JSON.stringify(dash.recentActivity)).not.toContain(a.character);
    expect((await call(B, "GET", "/api/auth/passkeys")).json().items).toEqual([]);
  });

  it("le fichier de A n'est pas téléchargeable par B, même en devinant le numéro de version", async () => {
    for (const v of [1, 2, 99]) {
      expect((await call(B, "GET", `/api/assets/${a.image}/versions/${v}/file`)).statusCode).toBe(404);
    }
    const own = await call(A, "GET", `/api/assets/${a.image}/versions/1/file`);
    expect(own.statusCode).toBe(200);
  });
});
