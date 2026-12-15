/**
 * Finitions : titre et synopsis d'épisode, tableau de bord complété, storyboard en PDF. Aucun réseau.
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { winAnsi } from "../src/lib/storyboard-pdf.js";
import { caller, register, setupTestEnv, type TestEnv } from "./helpers.js";

let env: TestEnv; let call: ReturnType<typeof caller>;
let A = ""; let B = "";
let ep = "";
const ok = async (method: string, url: string, body?: unknown, cookie = A) => {
  const r = await call(cookie, method, url, body);
  if (r.statusCode >= 300) throw new Error(`${method} ${url} → ${r.statusCode} ${r.body}`);
  return r.json();
};

beforeAll(async () => {
  env = await setupTestEnv({ RATE_LIMIT_PER_MIN: "100000" });
  call = caller(env.app);
  A = await register(env.app, "a@example.com");
  B = await register(env.app, "b@example.com");
  const p = (await ok("POST", "/api/projects", { name: "Quartier Nord" })).project.id;
  const se = (await ok("POST", `/api/projects/${p}/seasons`, { number: 1 })).season.id;
  ep = (await ok("POST", `/api/seasons/${se}/episodes`, { number: 3, title: "Ancien titre" })).episode.id;
  const seq = (await ok("POST", `/api/episodes/${ep}/sequences`, { title: "Arrivée" })).sequence.id;
  const scene = (await ok("POST", `/api/sequences/${seq}/scenes`, { title: "Le café" })).scene.id;
  const c = (await ok("POST", "/api/characters", { name: "Lina" })).character.id;
  await ok("POST", `/api/characters/${c}/projects`, { projectId: p });
  await ok("POST", `/api/scenes/${scene}/characters`, { characterId: c });
  const s1 = (await ok("POST", `/api/scenes/${scene}/shots`, { title: "Entrée → comptoir", shotSize: "medium", durationMs: 6000 })).shot.id;
  await ok("POST", `/api/shots/${s1}/characters`, { characterId: c, screenPosition: "center" });
  await ok("POST", `/api/shots/${s1}/beats`, { kind: "line", characterId: c, line: { text: "Un café, s'il vous plaît… 😊", lipSync: "voice_over" } });
});
afterAll(async () => { await env?.close(); });

describe("Épisode modifiable", () => {
  it("titre et synopsis modifiés, numéro inchangé, vide refusé, champ inconnu refusé, isolation", async () => {
    const e = (await ok("PATCH", `/api/episodes/${ep}`, { title: "Le retour", synopsis: "Lina revient au quartier." })).episode;
    expect(e).toMatchObject({ title: "Le retour", synopsis: "Lina revient au quartier.", number: 3 });
    expect((await ok("PATCH", `/api/episodes/${ep}`, { synopsis: null })).episode.synopsis).toBeNull();
    expect((await call(A, "PATCH", `/api/episodes/${ep}`, {})).statusCode).toBe(400);
    expect((await call(A, "PATCH", `/api/episodes/${ep}`, { number: 9 })).statusCode).toBe(400);
    expect((await call(A, "PATCH", `/api/episodes/${ep}`, { title: "" })).statusCode).toBe(400);
    expect((await call(B, "PATCH", `/api/episodes/${ep}`, { title: "volé" })).statusCode).toBe(404);
    expect((await ok("GET", `/api/episodes/${ep}`)).episode.title).toBe("Le retour");
  });
});

describe("Tableau de bord", () => {
  it("compteurs de production réels (zéro sans activité), propres à chaque compte", async () => {
    const d = await ok("GET", "/api/dashboard");
    expect(d).toMatchObject({ productionsRunning: 0, productionsCompleted: 0, mediaJobsActive: 0, generationsPending: 0, timelines: 0, episodes: 1, scenes: 1 });
    await ok("POST", "/api/timelines", { projectId: (await ok("GET", "/api/projects")).items[0].id, title: "M" });
    expect((await ok("GET", "/api/dashboard")).timelines).toBe(1);
    expect((await ok("GET", "/api/dashboard", undefined, B)).timelines).toBe(0);
  });
});

describe("Storyboard PDF", () => {
  it("PDF valide, texte lisible (accents, réplique, plan), caractères hors police remplacés, isolation", async () => {
    const r = await call(A, "GET", `/api/episodes/${ep}/storyboard.pdf`);
    expect(r.statusCode).toBe(200);
    expect(r.headers["content-type"]).toBe("application/pdf");
    expect(r.headers["content-disposition"]).toContain("storyboard-ep3.pdf");
    expect(r.rawPayload.subarray(0, 5).toString()).toBe("%PDF-");
    const dir = mkdtempSync(path.join(tmpdir(), "sb-"));
    writeFileSync(path.join(dir, "s.pdf"), r.rawPayload);
    const text = execFileSync("pdftotext", ["-enc", "UTF-8", path.join(dir, "s.pdf"), "-"]).toString();
    for (const s of ["S1E3 · Le retour", "Quartier Nord", "Séquence 1 — Arrivée", "Scène 1 — Le café", "Plan 1 · Entrée -> comptoir", "Lina : « Un café, s'il vous plaît… ? »", "6,0 s"]) expect(text).toContain(s);
    expect((await call(B, "GET", `/api/episodes/${ep}/storyboard.pdf`)).statusCode).toBe(404);
    const log = await env.pool.query("select meta from activity_logs where action = 'episode.storyboard_export'");
    expect(log.rows.map((x) => x.meta.format)).toContain("pdf");
  });
  it("winAnsi : Latin-1 conservé, lettres accentuées hors Latin-1 dépouillées, le reste en '?'", () => {
    expect(winAnsi("Éléonore — « ça » œuvre € ")).toBe("Éléonore — « ça » œuvre € ");
    expect(winAnsi("Łódź Ćęś → 3 ✓ 漢")).toBe("Łódz Ces -> 3 v ?".replace("Ł", "L"));
  });
});
