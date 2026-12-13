/**
 * Tests d'intégration Character Vault (phase 2a) : vraie base, vrai stockage, vrais fichiers.
 * Chaque bloc correspond à une exigence du cahier des charges.
 */
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import pg from "pg";
import { createDatabase } from "@drama/database";
import { runMigrations } from "@drama/database/migrate";
import { buildApp } from "../src/app.js";
import { loadConfig } from "../src/config.js";

const DB_URL = process.env.TEST_DATABASE_URL ?? "postgresql://drama:drama@localhost:5432/drama_studio_test";
const fixtures = path.join(path.dirname(fileURLToPath(import.meta.url)), "fixtures");

let app: FastifyInstance;
let pool: pg.Pool;
let storageDir: string;
let cookie = "";
let otherCookie = "";

function multipart(name: string, data: Buffer) {
  const boundary = "----ds" + Math.random().toString(16).slice(2);
  const payload = Buffer.concat([
    Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${name}"\r\nContent-Type: application/octet-stream\r\n\r\n`),
    data, Buffer.from(`\r\n--${boundary}--\r\n`),
  ]);
  return { payload, headers: { "content-type": `multipart/form-data; boundary=${boundary}` } };
}

async function upload(file: string, as = cookie): Promise<string> {
  const mp = multipart(file, await readFile(path.join(fixtures, file)));
  const res = await app.inject({ method: "POST", url: "/api/assets", headers: { cookie: as, ...mp.headers }, payload: mp.payload });
  expect([200, 201]).toContain(res.statusCode);
  return res.json().asset.id;
}

const call = async (method: "GET" | "POST" | "PATCH", url: string, payload?: unknown, as = cookie) =>
  app.inject({ method, url, headers: { cookie: as }, ...(payload === undefined ? {} : { payload: payload as object }) });

async function register(email: string) {
  const res = await app.inject({ method: "POST", url: "/api/auth/register",
    payload: { email, password: "un-mot-de-passe-solide", displayName: email.split("@")[0] } });
  expect(res.statusCode).toBe(201);
  const c = res.cookies.find((x) => x.name === "ds_session")!;
  return `ds_session=${c.value}`;
}

// Identifiants partagés entre les blocs (exécution séquentielle).
const ids: Record<string, string> = {};

beforeAll(async () => {
  const admin = new pg.Pool({ connectionString: DB_URL });
  await admin.query("drop schema if exists public cascade; drop schema if exists drizzle cascade; create schema public;");
  await admin.end();
  await runMigrations(DB_URL);
  storageDir = await mkdtemp(path.join(tmpdir(), "drama-cv-"));
  const config = loadConfig({
    NODE_ENV: "test", DATABASE_URL: DB_URL, STORAGE_DIR: storageDir, WEB_ORIGIN: "http://localhost:5173", ALLOW_REGISTRATION: "true",
  });
  const created = createDatabase(DB_URL);
  pool = created.pool;
  app = await buildApp(config, created.db, { logger: false });
  cookie = await register("kuros@example.com");
  otherCookie = await register("autre@example.com");
});

afterAll(async () => {
  await app.close();
  await pool.end();
  await rm(storageDir, { recursive: true, force: true });
});

describe("1-2. Créer, modifier, archiver — identité et personnalité", () => {
  it("crée un personnage avec son identité complète", async () => {
    const res = await call("POST", "/api/characters", {
      name: "Yasmine", nickname: "Yas", description: "Cheffe de restaurant à Koekelberg", fictionalAge: "34 ans",
      personality: "Déterminée, drôle", temperament: "Impulsive", speechStyle: "Phrases courtes, tutoie tout le monde",
      accent: "Bruxellois", language: "Français", visualTraits: "Cicatrice au sourcil gauche",
    });
    expect(res.statusCode).toBe(201);
    const c = res.json().character;
    expect(c).toMatchObject({ name: "Yasmine", nickname: "Yas", accent: "Bruxellois", revision: 1 });
    ids.char = c.id;
  });

  it("refuse un personnage sans nom", async () => {
    expect((await call("POST", "/api/characters", { name: "  " })).statusCode).toBe(400);
  });

  it("modifie la fiche et garde l'historique des révisions", async () => {
    const res = await call("PATCH", `/api/characters/${ids.char}`, { personality: "Déterminée, drôle, loyale" });
    expect(res.statusCode).toBe(200);
    expect(res.json().character.revision).toBe(2);
    const revs = (await call("GET", `/api/characters/${ids.char}/revisions`)).json().items;
    expect(revs).toHaveLength(2);
    expect(revs[0].snapshot.personality).toBe("Déterminée, drôle, loyale");
    expect(revs[1].snapshot.personality).toBe("Déterminée, drôle");
  });

  it("isole les personnages entre comptes", async () => {
    expect((await call("GET", `/api/characters/${ids.char}`, undefined, otherCookie)).statusCode).toBe(404);
    expect((await call("PATCH", `/api/characters/${ids.char}`, { name: "Piraté" }, otherCookie)).statusCode).toBe(404);
  });

  it("archive puis restaure un personnage sans rien supprimer", async () => {
    const tmp = (await call("POST", "/api/characters", { name: "Figurant" })).json().character.id;
    expect((await call("POST", `/api/characters/${tmp}/archive`)).statusCode).toBe(200);
    const list = (await call("GET", "/api/characters")).json().items.map((c: { id: string }) => c.id);
    expect(list).not.toContain(tmp);
    expect((await call("GET", `/api/characters/${tmp}`)).json().character.archivedAt).not.toBeNull();
    expect((await call("POST", `/api/characters/${tmp}/restore`)).statusCode).toBe(200);
    expect((await call("GET", "/api/characters")).json().items.map((c: { id: string }) => c.id)).toContain(tmp);
  });
});

describe("3-4. Portrait et références visuelles liées à l'Asset Vault", () => {
  it("importe un portrait et l'affiche dans la liste", async () => {
    ids.portraitAsset = await upload("img.png");
    const res = await call("POST", `/api/characters/${ids.char}/references`, { kind: "portrait", assetId: ids.portraitAsset, isPriority: true });
    expect(res.statusCode).toBe(201);
    ids.portraitRef = res.json().reference.id;
    const item = (await call("GET", "/api/characters")).json().items.find((c: { id: string }) => c.id === ids.char);
    expect(item.portrait).toEqual({ assetId: ids.portraitAsset, version: 1 });
  });

  it("ajoute face, profil, dos et corps entier", async () => {
    const face = await upload("face.png");
    const profile = await upload("profile.jpg");
    const back = await upload("back.png");
    for (const [kind, assetId] of [["front", face], ["profile", profile], ["back", back], ["full_body", face]] as const) {
      const res = await call("POST", `/api/characters/${ids.char}/references`, { kind, assetId });
      expect(res.statusCode).toBe(201);
      ids[`ref_${kind}`] = res.json().reference.id;
    }
    ids.faceAsset = face;
    ids.backAsset = back;
    const detail = (await call("GET", `/api/characters/${ids.char}`)).json();
    const kinds = detail.references.map((r: { kind: string }) => r.kind).sort();
    expect(kinds).toEqual(["back", "front", "full_body", "portrait", "profile"]);
    const front = detail.references.find((r: { kind: string }) => r.kind === "front");
    expect(front.current).toMatchObject({ version: 1, status: "draft", assetId: face, width: 80, height: 120 });
  });

  it("ne duplique aucun fichier : face et corps entier partagent le même fichier", async () => {
    const { rows } = await pool.query(
      "select count(distinct asset_version_id) as files, count(*) as versions from character_reference_versions crv join character_references r on r.id = crv.reference_id where r.kind in ('front','full_body')");
    expect(Number(rows[0].versions)).toBe(2);
    expect(Number(rows[0].files)).toBe(1);
    const assets = (await call("GET", "/api/assets")).json().items;
    expect(assets).toHaveLength(4); // img, face, profile, back : aucune copie créée
  });

  it("refuse un média qui n'est pas une image, ou qui n'est pas à toi", async () => {
    const audio = await upload("a.wav");
    expect((await call("POST", `/api/characters/${ids.char}/references`, { kind: "pose", assetId: audio })).statusCode).toBe(400);
    const foreign = await upload("v.mp4", otherCookie);
    expect((await call("POST", `/api/characters/${ids.char}/references`, { kind: "pose", assetId: foreign })).statusCode).toBe(404);
    ids.audioAsset = audio;
  });

  it("refuse un média archivé", async () => {
    const tmp = await upload("evil.svg");
    await call("POST", `/api/assets/${tmp}/archive`);
    expect((await call("POST", `/api/characters/${ids.char}/references`, { kind: "pose", assetId: tmp })).statusCode).toBe(404);
  });
});

describe("Versions des références et protection des validations", () => {
  it("ajoute une v2 tant que la v1 n'est pas validée", async () => {
    const res = await call("POST", `/api/references/${ids.ref_front}/versions`, { assetId: ids.backAsset, note: "nouvel éclairage" });
    expect(res.statusCode).toBe(201);
    expect(res.json().version.version).toBe(2);
    ids.frontV2 = res.json().version.id;
  });

  it("valide la v2", async () => {
    const res = await call("POST", `/api/references/${ids.ref_front}/versions/${ids.frontV2}/validate`);
    expect(res.json().version).toMatchObject({ status: "validated" });
  });

  it("refuse d'écraser une référence validée sans confirmation (409)", async () => {
    const res = await call("POST", `/api/references/${ids.ref_front}/versions`, { assetId: ids.faceAsset });
    expect(res.statusCode).toBe(409);
    expect(res.json().error).toBe("validated_reference");
    const detail = (await call("GET", `/api/characters/${ids.char}`)).json();
    expect(detail.references.find((r: { id: string }) => r.id === ids.ref_front).current.id).toBe(ids.frontV2);
  });

  it("remplace avec confirmation et conserve toutes les versions", async () => {
    const res = await call("POST", `/api/references/${ids.ref_front}/versions`, { assetId: ids.faceAsset, confirmReplaceValidated: true });
    expect(res.statusCode).toBe(201);
    expect(res.json().version.version).toBe(3);
    const ref = (await call("GET", `/api/characters/${ids.char}`)).json().references.find((r: { id: string }) => r.id === ids.ref_front);
    expect(ref.versions.map((v: { version: number }) => v.version)).toEqual([3, 2, 1]);
    expect(ref.versions.find((v: { version: number }) => v.version === 2).status).toBe("validated");
    expect(ref.current.version).toBe(3);
  });

  it("revient à la version validée, puis protège à nouveau", async () => {
    expect((await call("POST", `/api/references/${ids.ref_front}/current`, { versionId: ids.frontV2 })).statusCode).toBe(200);
    const detail = (await call("GET", `/api/characters/${ids.char}`)).json();
    const ref = detail.references.find((r: { id: string }) => r.id === ids.ref_front);
    expect(ref.current.version).toBe(2);
    const v3 = ref.versions.find((v: { version: number }) => v.version === 3).id;
    expect((await call("POST", `/api/references/${ids.ref_front}/current`, { versionId: v3 })).statusCode).toBe(409);
  });

  it("refuse de rejeter la version utilisée, rejette une autre", async () => {
    expect((await call("POST", `/api/references/${ids.ref_front}/versions/${ids.frontV2}/reject`)).statusCode).toBe(400);
    const ref = (await call("GET", `/api/characters/${ids.char}`)).json().references.find((r: { id: string }) => r.id === ids.ref_front);
    const v1 = ref.versions.find((v: { version: number }) => v.version === 1).id;
    expect((await call("POST", `/api/references/${ids.ref_front}/versions/${v1}/reject`)).json().version.status).toBe("rejected");
    expect((await call("POST", `/api/references/${ids.ref_front}/current`, { versionId: v1, confirmReplaceValidated: true })).statusCode).toBe(400);
  });

  it("exige une confirmation pour archiver une référence validée", async () => {
    expect((await call("POST", `/api/references/${ids.ref_front}/archive`, {})).statusCode).toBe(409);
    expect((await call("POST", `/api/references/${ids.ref_back}/archive`, {})).statusCode).toBe(200);
  });

  it("empêche un autre compte de toucher aux références", async () => {
    expect((await call("POST", `/api/references/${ids.ref_front}/versions`, { assetId: ids.faceAsset }, otherCookie)).statusCode).toBe(404);
  });
});

describe("5-6. Tenues et expressions", () => {
  it("crée, modifie et archive des tenues", async () => {
    const a = await call("POST", `/api/characters/${ids.char}/outfits`, { name: "Tablier de service", category: "main", shoes: "Baskets noires", accessories: "Torchon à l'épaule" });
    expect(a.statusCode).toBe(201);
    ids.outfit = a.json().item.id;
    const b = await call("POST", `/api/characters/${ids.char}/outfits`, { name: "Manteau d'hiver", category: "seasonal", season: "Hiver" });
    expect(b.statusCode).toBe(201);
    const upd = await call("PATCH", `/api/characters/${ids.char}/outfits/${ids.outfit}`, { accessories: "Torchon + stylo" });
    expect(upd.json().item.accessories).toBe("Torchon + stylo");
    expect((await call("POST", `/api/characters/${ids.char}/outfits/${b.json().item.id}/archive`)).statusCode).toBe(200);
    expect((await call("GET", `/api/characters/${ids.char}`)).json().outfits).toHaveLength(1);
  });

  it("rattache une image à une tenue (et refuse les mauvaises combinaisons)", async () => {
    expect((await call("POST", `/api/characters/${ids.char}/references`, { kind: "outfit", assetId: ids.faceAsset })).statusCode).toBe(400);
    expect((await call("POST", `/api/characters/${ids.char}/references`, { kind: "front", outfitId: ids.outfit, assetId: ids.faceAsset })).statusCode).toBe(400);
    const ok = await call("POST", `/api/characters/${ids.char}/references`, { kind: "outfit", outfitId: ids.outfit, assetId: ids.faceAsset, label: "Face" });
    expect(ok.statusCode).toBe(201);
    expect(ok.json().reference.outfitId).toBe(ids.outfit);
  });

  it("crée et gère des expressions avec image", async () => {
    const e = await call("POST", `/api/characters/${ids.char}/expressions`, { name: "Colère froide", description: "Mâchoire serrée, regard fixe" });
    expect(e.statusCode).toBe(201);
    ids.expr = e.json().item.id;
    const ref = await call("POST", `/api/characters/${ids.char}/references`, { kind: "expression", expressionId: ids.expr, assetId: ids.portraitAsset });
    expect(ref.statusCode).toBe(201);
    expect((await call("PATCH", `/api/characters/${ids.char}/expressions/${ids.expr}`, { name: "Colère" })).json().item.name).toBe("Colère");
    const detail = (await call("GET", `/api/characters/${ids.char}`)).json();
    expect(detail.expressions).toHaveLength(1);
    expect(detail.references.some((r: { expressionId: string | null }) => r.expressionId === ids.expr)).toBe(true);
  });

  it("refuse la tenue d'un autre personnage", async () => {
    const other = (await call("POST", "/api/characters", { name: "Karim" })).json().character.id;
    ids.char2 = other;
    expect((await call("POST", `/api/characters/${other}/references`, { kind: "outfit", outfitId: ids.outfit, assetId: ids.faceAsset })).statusCode).toBe(404);
  });
});

describe("7. Voix", () => {
  it("associe une voix principale avec échantillon audio", async () => {
    const res = await call("POST", `/api/characters/${ids.char}/voices`, {
      name: "Voix principale", provider: "elevenlabs", providerVoiceId: "abc123", speed: 1.1, tone: "Chaleureux",
      pronunciation: "Roule légèrement les r", sampleAssetId: ids.audioAsset, isPrimary: true,
    });
    expect(res.statusCode).toBe(201);
    ids.voice1 = res.json().item.id;
    const detail = (await call("GET", `/api/characters/${ids.char}`)).json();
    expect(detail.voices[0]).toMatchObject({ name: "Voix principale", isPrimary: true, sample: { assetId: ids.audioAsset, version: 1 } });
  });

  it("une seule voix principale à la fois", async () => {
    const res = await call("POST", `/api/characters/${ids.char}/voices`, { name: "Voix chuchotée", isPrimary: true });
    expect(res.statusCode).toBe(201);
    const voices = (await call("GET", `/api/characters/${ids.char}`)).json().voices;
    expect(voices.filter((v: { isPrimary: boolean }) => v.isPrimary)).toHaveLength(1);
    expect(voices.find((v: { isPrimary: boolean }) => v.isPrimary).name).toBe("Voix chuchotée");
  });

  it("refuse une image comme échantillon audio", async () => {
    expect((await call("POST", `/api/characters/${ids.char}/voices`, { name: "X", sampleAssetId: ids.faceAsset })).statusCode).toBe(400);
  });

  it("exige le consentement pour une voix clonée", async () => {
    expect((await call("POST", `/api/characters/${ids.char}/voices`, { name: "Clone", isCloned: true })).statusCode).toBe(400);
    expect((await call("PATCH", `/api/characters/${ids.char}/voices/${ids.voice1}`, { isCloned: true })).statusCode).toBe(400);
    const ok = await call("POST", `/api/characters/${ids.char}/voices`, { name: "Clone", isCloned: true, consentConfirmed: true, consentNote: "Accord écrit du 12/12" });
    expect(ok.statusCode).toBe(201);
  });
});

describe("8. Règles de cohérence visuelle", () => {
  it("enregistre le prompt d'identité, les invariants et les variantes autorisées", async () => {
    const res = await call("PATCH", `/api/characters/${ids.char}`, {
      identityPrompt: "Femme de 34 ans, peau mate, cheveux bouclés noirs attachés, cicatrice fine au sourcil gauche",
      neverChange: ["Cicatrice au sourcil gauche", "Cheveux bouclés noirs", "Yeux marron"],
      allowedVariations: ["Coiffure lâchée le soir", "Maquillage léger"],
    });
    expect(res.statusCode).toBe(200);
    const c = (await call("GET", `/api/characters/${ids.char}`)).json().character;
    expect(c.neverChange).toHaveLength(3);
    expect(c.allowedVariations).toContain("Maquillage léger");
    const priority = (await call("GET", `/api/characters/${ids.char}`)).json().references.filter((r: { isPriority: boolean }) => r.isPriority);
    expect(priority.map((r: { kind: string }) => r.kind)).toEqual(["portrait"]);
    expect((await call("PATCH", `/api/references/${ids.ref_profile}`, { isPriority: true })).json().reference.isPriority).toBe(true);
  });
});

describe("9-10. Plusieurs projets et plusieurs épisodes", () => {
  it("relie le personnage à deux projets", async () => {
    ids.p1 = (await call("POST", "/api/projects", { name: "Le Resto" })).json().project.id;
    ids.p2 = (await call("POST", "/api/projects", { name: "Spin-off Yas" })).json().project.id;
    for (const p of [ids.p1, ids.p2]) expect((await call("POST", `/api/characters/${ids.char}/projects`, { projectId: p })).statusCode).toBe(201);
    // Idempotent : relier deux fois ne crée pas de doublon.
    expect((await call("POST", `/api/characters/${ids.char}/projects`, { projectId: ids.p1 })).statusCode).toBe(201);
    expect((await call("GET", `/api/characters/${ids.char}`)).json().projects).toHaveLength(2);
    const filtered = (await call("GET", `/api/characters?projectId=${ids.p2}`)).json().items;
    expect(filtered.map((c: { id: string }) => c.id)).toEqual([ids.char]);
  });

  it("crée saisons et épisodes (numéros uniques)", async () => {
    const s1 = await call("POST", `/api/projects/${ids.p1}/seasons`, { number: 1, title: "Ouverture" });
    expect(s1.statusCode).toBe(201);
    expect((await call("POST", `/api/projects/${ids.p1}/seasons`, { number: 1 })).statusCode).toBe(409);
    const sid = s1.json().season.id;
    ids.e1 = (await call("POST", `/api/seasons/${sid}/episodes`, { number: 1, title: "Le premier service" })).json().episode.id;
    ids.e2 = (await call("POST", `/api/seasons/${sid}/episodes`, { number: 2, title: "Le critique" })).json().episode.id;
    expect((await call("POST", `/api/seasons/${sid}/episodes`, { number: 2, title: "Doublon" })).statusCode).toBe(409);
    const s2 = (await call("POST", `/api/projects/${ids.p2}/seasons`, { number: 1 })).json().season.id;
    ids.e3 = (await call("POST", `/api/seasons/${s2}/episodes`, { number: 1, title: "Yas en solo" })).json().episode.id;
  });

  it("réutilise le même personnage dans trois épisodes de deux projets", async () => {
    for (const e of [ids.e1, ids.e2, ids.e3]) {
      expect((await call("POST", `/api/episodes/${e}/characters`, { characterId: ids.char, role: "Principal" })).statusCode).toBe(201);
    }
    const eps = (await call("GET", `/api/characters/${ids.char}`)).json().episodes;
    expect(eps).toHaveLength(3);
    expect(new Set(eps.map((e: { projectId: string }) => e.projectId)).size).toBe(2);
    const project = (await call("GET", `/api/projects/${ids.p1}`)).json();
    expect(project.seasons[0].episodes[0].cast[0]).toMatchObject({ characterId: ids.char, role: "Principal" });
  });

  it("refuse un personnage qui n'est pas dans le projet de l'épisode", async () => {
    const res = await call("POST", `/api/episodes/${ids.e1}/characters`, { characterId: ids.char2 });
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toBe("not_in_project");
  });

  it("protège le lien projet tant que le personnage joue dans un épisode", async () => {
    expect((await call("POST", `/api/characters/${ids.char}/projects/${ids.p2}/remove`)).statusCode).toBe(409);
    expect((await call("POST", `/api/episodes/${ids.e3}/characters/${ids.char}/remove`)).statusCode).toBe(200);
    expect((await call("POST", `/api/characters/${ids.char}/projects/${ids.p2}/remove`)).statusCode).toBe(200);
    expect((await call("GET", `/api/characters/${ids.char}`)).json().projects).toHaveLength(1);
  });

  it("isole projets et épisodes entre comptes", async () => {
    expect((await call("GET", `/api/projects/${ids.p1}`, undefined, otherCookie)).statusCode).toBe(404);
    expect((await call("POST", `/api/episodes/${ids.e1}/characters`, { characterId: ids.char }, otherCookie)).statusCode).toBe(404);
  });

  it("compte personnages et épisodes sur le dashboard", async () => {
    const d = (await call("GET", "/api/dashboard")).json();
    expect(d.characters).toBe(3);
    expect(d.episodes).toBe(3);
  });
});

describe("Persistance", () => {
  it("retrouve la fiche complète avec un serveur neuf", async () => {
    const { db, pool: p2 } = createDatabase(DB_URL);
    const fresh = await buildApp(loadConfig({
      NODE_ENV: "test", DATABASE_URL: DB_URL, STORAGE_DIR: storageDir, WEB_ORIGIN: "http://localhost:5173",
    }), db, { logger: false });
    const d = (await fresh.inject({ method: "GET", url: `/api/characters/${ids.char}`, headers: { cookie } })).json();
    expect(d.character.name).toBe("Yasmine");
    expect(d.references.length).toBeGreaterThanOrEqual(6);
    expect(d.outfits).toHaveLength(1);
    expect(d.expressions).toHaveLength(1);
    expect(d.voices).toHaveLength(3);
    expect(d.episodes).toHaveLength(2);
    // L'image de référence est bien servie depuis l'Asset Vault.
    const front = d.references.find((r: { kind: string }) => r.kind === "front");
    const file = await fresh.inject({ method: "GET", url: `/api/assets/${front.current.assetId}/versions/${front.current.assetVersion}/file`, headers: { cookie } });
    expect(file.statusCode).toBe(200);
    expect(file.headers["content-type"]).toBe("image/png");
    await fresh.close();
    await p2.end();
  });
});
