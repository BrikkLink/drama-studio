/**
 * Phase 2b — Asset Vault : métadonnées, favoris, tags, collections, nouvelles versions. Aucun réseau.
 */
import path from "node:path";
import { readFile } from "node:fs/promises";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { caller, register, setupTestEnv, upload, type TestEnv } from "./helpers.js";

let env: TestEnv; let call: ReturnType<typeof caller>;
let A = ""; let B = "";
const ids: Record<string, string> = {};
const ok = async (method: string, url: string, body?: unknown, cookie = A) => {
  const r = await call(cookie, method, url, body);
  if (r.statusCode >= 300) throw new Error(`${method} ${url} → ${r.statusCode} ${r.body}`);
  return r.json();
};
const err = async (method: string, url: string, body?: unknown, cookie = A) => { const r = await call(cookie, method, url, body); return { status: r.statusCode, error: r.json().error as string }; };
const FX = path.join(path.dirname(new URL(import.meta.url).pathname), "fixtures");
async function newVersion(cookie: string, assetId: string, file: string) {
  const boundary = "----v" + Math.random().toString(16).slice(2);
  const payload = Buffer.concat([Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${file}"\r\nContent-Type: application/octet-stream\r\n\r\n`),
    await readFile(path.join(FX, file)), Buffer.from(`\r\n--${boundary}--\r\n`)]);
  return env.app.inject({ method: "POST", url: `/api/assets/${assetId}/versions`, payload, headers: { cookie, "content-type": `multipart/form-data; boundary=${boundary}` } });
}

beforeAll(async () => {
  env = await setupTestEnv({ RATE_LIMIT_PER_MIN: "100000" });
  call = caller(env.app);
  A = await register(env.app, "a@example.com");
  B = await register(env.app, "b@example.com");
  for (const f of ["img.png", "face.png", "a.wav", "clip-a.mp4"]) ids[f] = await upload(env.app, A, f);
  ids.imgB = await upload(env.app, B, "img.png");
});
afterAll(async () => { await env?.close(); });

describe("Tags", () => {
  it("normalisés (minuscules, espaces), dédoublonnés, accents acceptés, caractères dangereux refusés ; filtre ; décompte", async () => {
    expect((await ok("PUT", `/api/assets/${ids["img.png"]}/tags`, { tags: ["  Café ", "NUIT", "café", "lina"] })).tags).toEqual(["café", "lina", "nuit"]);
    await ok("PUT", `/api/assets/${ids["face.png"]}/tags`, { tags: ["lina"] });
    expect((await err("PUT", `/api/assets/${ids["img.png"]}/tags`, { tags: ["<script>"] })).status).toBe(400);
    expect((await err("PUT", `/api/assets/${ids["img.png"]}/tags`, { tags: Array.from({ length: 21 }, (_, i) => `t${i}`) })).status).toBe(400);
    expect((await ok("GET", "/api/assets?tag=lina")).items.map((a: { id: string }) => a.id).sort()).toEqual([ids["img.png"], ids["face.png"]].sort());
    expect((await ok("GET", "/api/tags")).items[0]).toEqual({ tag: "lina", n: 2 });
    expect((await ok("GET", `/api/assets/${ids["img.png"]}`)).tags).toEqual(["café", "lina", "nuit"]);
    expect((await ok("GET", "/api/tags", undefined, B)).items).toEqual([]);
    expect((await err("PUT", `/api/assets/${ids["img.png"]}/tags`, { tags: ["x"] }, B)).status).toBe(404);
  });
});

describe("Collections", () => {
  it("créer, ajouter, filtrer, retirer, renommer, archiver (aucun fichier touché) ; isolation", async () => {
    const c = (await ok("POST", "/api/collections", { name: "Épisode 1" })).collection.id;
    await ok("POST", `/api/collections/${c}/items`, { assetId: ids["img.png"] });
    await ok("POST", `/api/collections/${c}/items`, { assetId: ids["img.png"] }); // idempotent
    await ok("POST", `/api/collections/${c}/items`, { assetId: ids["a.wav"] });
    expect((await ok("GET", "/api/collections")).items).toEqual([expect.objectContaining({ id: c, name: "Épisode 1", n: 2 })]);
    expect((await ok("GET", `/api/assets?collectionId=${c}`)).items).toHaveLength(2);
    expect((await ok("GET", `/api/assets/${ids["img.png"]}`)).collections).toEqual([{ id: c, name: "Épisode 1" }]);
    await ok("POST", `/api/collections/${c}/items/${ids["a.wav"]}/remove`);
    expect((await ok("GET", `/api/assets?collectionId=${c}`)).items).toHaveLength(1);
    await ok("PATCH", `/api/collections/${c}`, { name: "Ép. 1" });
    expect((await err("POST", `/api/collections/${c}/items`, { assetId: ids.imgB })).status).toBe(404);
    expect((await err("POST", `/api/collections/${c}/items`, { assetId: ids.imgB }, B)).status).toBe(404);
    expect((await err("PATCH", `/api/collections/${c}`, { name: "x" }, B)).status).toBe(404);
    expect((await ok("GET", `/api/assets?collectionId=${c}`, undefined, B)).items).toEqual([]);
    await ok("POST", `/api/collections/${c}/archive`);
    expect((await ok("GET", "/api/collections")).items).toEqual([]);
    expect((await ok("GET", `/api/assets/${ids["img.png"]}`)).asset.archivedAt).toBeNull();
  });
});

describe("Nouvelles versions d'un fichier", () => {
  it("v2 ajoutée, v1 intacte et toujours téléchargeable ; même contenu → rien ajouté ; autre type refusé ; isolation", async () => {
    const v1 = await call(A, "GET", `/api/assets/${ids["img.png"]}/versions/1/file`);
    const r = await newVersion(A, ids["img.png"], "face.png");
    expect(r.statusCode).toBe(201);
    expect(r.json()).toEqual({ duplicate: false, version: 2 });
    const d = await ok("GET", `/api/assets/${ids["img.png"]}`);
    expect(d.versions.map((v: { version: number }) => v.version)).toEqual([2, 1]);
    expect((await call(A, "GET", `/api/assets/${ids["img.png"]}/versions/1/file`)).rawPayload.equals(v1.rawPayload)).toBe(true);
    expect((await newVersion(A, ids["img.png"], "face.png")).json()).toEqual({ duplicate: true, version: 2 });
    const wrong = await newVersion(A, ids["img.png"], "a.wav");
    expect(wrong.statusCode).toBe(415);
    expect(wrong.json().error).toBe("wrong_media_kind");
    expect((await newVersion(B, ids["img.png"], "face.png")).statusCode).toBe(404);
    expect((await newVersion(A, ids["img.png"], "fake.png")).statusCode).toBe(415);
    // La liste montre la dernière version.
    expect((await ok("GET", "/api/assets?kind=image")).items.find((a: { id: string }) => a.id === ids["img.png"]).latestVersion).toBe(2);
  });
});
