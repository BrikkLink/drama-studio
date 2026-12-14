/**
 * Phase 4.3 — moteur de génération : file PostgreSQL, états, historique, reprises, délais, idempotence, budgets.
 * Fournisseurs SIMULÉS uniquement (aucun appel externe, aucun crédit). Le simulateur compte ses exécutions :
 * c'est la preuve qu'aucune reprise ne relance une génération déjà lancée (pas de double facturation).
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { simulatedProviderStats } from "@drama/providers";
import { GenerationEngine, SimulatedCrash, type FaultPoint } from "../src/lib/engine.js";
import { caller, register, setupTestEnv, upload, type TestEnv } from "./helpers.js";

let env: TestEnv;
let call: ReturnType<typeof caller>;
let A = ""; let B = "";
const ids: Record<string, string> = {};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function engine(opts: Partial<ConstructorParameters<typeof GenerationEngine>[0]> = {}) {
  const ctx = env.app.dramaContext;
  return new GenerationEngine({
    db: ctx.db, providers: ctx.providers, storage: ctx.storage, importer: ctx.importer,
    leaseMs: 400, pollMs: 10, backoffMs: [20, 40, 60], submitTimeoutMs: 250, attemptTimeoutMs: 1200, ...opts,
  });
}
async function create(cookie: string, tpl: string, model: string, s: string, extra: Record<string, unknown> = {}) {
  return call(cookie, "POST", "/api/generations", {
    templateId: tpl, model, characterId: cookie === A ? ids.char : ids.charB, inputs: { s }, idempotencyKey: randomUUID(), ...extra,
  });
}
const row = async (id: string) => (await env.pool.query("select * from generation_requests where id = $1", [id])).rows[0];
/** Fait tourner un moteur jusqu'à un état final (ou échec du test après `ms`). */
async function settle(id: string, e = engine(), ms = 8000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    await e.drain();
    const r = await row(id);
    if (["succeeded", "failed", "cancelled"].includes(r.status)) return r;
    await sleep(25);
  }
  throw new Error(`génération ${id} non terminée (état ${(await row(id)).status})`);
}
const events = async (id: string) => (await env.pool.query("select from_status, to_status, actor, reason from generation_events where request_id = $1 order by created_at", [id])).rows
  .map((e) => `${e.from_status ?? "∅"}>${e.to_status}`);
/** Exécutions vues par le fournisseur simulé pour cette demande (toutes tentatives confondues). */
function execs(id: string) {
  let executions = 0; let submitCalls = 0; let cancelled = 0;
  for (const p of ["simulated-image", "simulated-media"]) {
    for (const [k, v] of Object.entries(simulatedProviderStats(p).byKey)) {
      if (k.startsWith(`${id}:`)) { executions += v.executions; submitCalls += v.submitCalls; cancelled += v.cancelled ? 1 : 0; }
    }
  }
  return { executions, submitCalls, cancelled };
}
const counts = async (id: string) => (await env.pool.query(`select
  (select count(*)::int from generation_results where request_id = $1) as results,
  (select count(*)::int from cost_records where request_id = $1 and type = 'actual') as actual_costs,
  (select count(*)::int from generation_attempts where request_id = $1) as attempts,
  (select count(*)::int from assets where generation_params->>'generationId' = $1::text) as assets`, [id])).rows[0];

beforeAll(async () => {
  env = await setupTestEnv({ GENERATION_RATE_LIMIT_PER_MIN: "100000" });
  call = caller(env.app);
  A = await register(env.app, "a@example.com");
  B = await register(env.app, "b@example.com");
  for (const [cookie, who] of [[A, "A"], [B, "B"]] as const) {
    for (const adapterId of ["simulated-image", "simulated-media"]) {
      const r = await call(cookie, "POST", "/api/provider-accounts", { adapterId, apiKey: `fake_ok_${who}-${adapterId}-123456` });
      if (r.statusCode !== 201) throw new Error(r.body);
    }
  }
  ids.char = (await call(A, "POST", "/api/characters", { name: "Yasmine" })).json().character.id;
  ids.charB = (await call(B, "POST", "/api/characters", { name: "Bob" })).json().character.id;
  const tpl = async (cookie: string, category: string, body: string, models: string[]) =>
    (await call(cookie, "POST", "/api/prompts", { name: category, category, body, compatibleModels: models })).json().template.id;
  ids.img = await tpl(A, "portrait", "Image de {{character.name}} {{input.s}}", ["simulated-image/image-free", "simulated-image/image-unpriced"]);
  ids.vid = await tpl(A, "walk", "Vidéo {{input.s}}", ["simulated-media/video-free"]);
  ids.voice = await tpl(A, "narration", "Voix {{input.s}}", ["simulated-media/voice-free"]);
  ids.imgB = await tpl(B, "portrait", "Image B de {{character.name}} {{input.s}}", ["simulated-image/image-free"]);
  // Projet → épisode → scène (pour les budgets par projet / épisode)
  ids.project = (await call(A, "POST", "/api/projects", { name: "Série" })).json().project.id;
  const season = (await call(A, "POST", `/api/projects/${ids.project}/seasons`, { number: 1 })).json().season.id;
  ids.ep1 = (await call(A, "POST", `/api/seasons/${season}/episodes`, { number: 1, title: "E1" })).json().episode.id;
  ids.ep2 = (await call(A, "POST", `/api/seasons/${season}/episodes`, { number: 2, title: "E2" })).json().episode.id;
  ids.project2 = (await call(A, "POST", "/api/projects", { name: "Autre projet" })).json().project.id;
});
afterAll(async () => { await env.close(); });

// =============================================================== parcours nominaux

describe("parcours nominal (image synchrone, vidéo et voix asynchrones)", () => {
  it("image : en attente → préparation → en cours → terminé ; résultat dans l'Asset Vault ; coûts estimé et réel SIMULÉS", async () => {
    const res = await create(A, ids.img, "simulated-image/image-free", "au soleil");
    expect(res.statusCode).toBe(201);
    const g = res.json().generation;
    expect(g).toMatchObject({ status: "queued", simulated: true, estimated: { amount: 0.04, nature: "simulated" }, attemptCount: 0, prompt: "Image de Yasmine au soleil" });
    const r = await settle(g.id);
    expect(r.status).toBe("succeeded");
    expect(await events(g.id)).toEqual(["∅>queued", "queued>preparing", "preparing>running", "running>succeeded"]);
    const d = (await call(A, "GET", `/api/generations/${g.id}`)).json().generation;
    expect(d.attempts).toEqual([expect.objectContaining({ attemptNo: 1, status: "succeeded" })]);
    expect(d.costs.map((c: { type: string; nature: string; amount: number; source: string }) => `${c.type}:${c.nature}:${c.amount}:${c.source}`))
      .toEqual(["estimated:simulated:0.04:published", "actual:simulated:0.04:reported"]);
    expect(d.results).toHaveLength(1);
    const asset = (await call(A, "GET", `/api/assets/${d.results[0].assetId}`)).json();
    expect(JSON.stringify(asset)).toContain("simulated-image/image-free");
    const file = await call(A, "GET", `/api/assets/${d.results[0].assetId}/versions/1/file`);
    expect(file.statusCode).toBe(200);
    expect(file.rawPayload.subarray(1, 4).toString()).toBe("PNG");
    expect(execs(g.id)).toMatchObject({ executions: 1, submitCalls: 1 });
  });

  it("vidéo asynchrone (5 interrogations) : vrai MP4 d'1 s rangé en vidéo", async () => {
    const g = (await create(A, ids.vid, "simulated-media/video-free", "[[polls:5]]")).json().generation;
    expect(g.estimated.amount).toBe(0.25); // 5 s × 0,05 € simulés
    const r = await settle(g.id);
    expect(r.status).toBe("succeeded");
    const d = (await call(A, "GET", `/api/generations/${g.id}`)).json().generation;
    expect(d.results[0]).toMatchObject({ mimeType: "video/mp4", kind: "video" });
    const v = (await env.pool.query("select duration_ms, width from asset_versions where asset_id = $1", [d.results[0].assetId])).rows[0];
    expect(v).toMatchObject({ width: 16 });
    expect(Math.round(v.duration_ms / 100)).toBe(10);
    expect(execs(g.id).executions).toBe(1);
  });

  it("voix : vrai WAV rangé en audio (avec la fiche vocale du personnage, phase 4.6)", async () => {
    const voiceId = (await call(A, "POST", `/api/characters/${ids.char}/voices`, { name: "Voix" })).json().item.id;
    const ver = (await call(A, "POST", `/api/characters/${ids.char}/voices/${voiceId}/versions`, { model: "simulated-media/voice-free", voiceKey: "sim-fr-a" })).json().voice.versions[0].id;
    await call(A, "POST", `/api/characters/${ids.char}/voices/${voiceId}/versions/${ver}/validate`, { makeCurrent: true });
    const g = (await create(A, ids.voice, "simulated-media/voice-free", "bonjour", { voice: { voiceId } })).json().generation;
    expect((await settle(g.id)).status).toBe("succeeded");
    expect((await call(A, "GET", `/api/generations/${g.id}`)).json().generation.results[0]).toMatchObject({ mimeType: "audio/wav", kind: "audio" });
  });
});

// =============================================================== idempotence

describe("idempotence des opérations critiques", () => {
  it("même clé, même demande → la même génération (aucun doublon) ; même clé, autre demande → 409", async () => {
    const key = randomUUID();
    const body = { templateId: ids.img, model: "simulated-image/image-free", characterId: ids.char, inputs: { s: "idem" }, idempotencyKey: key };
    const r1 = await call(A, "POST", "/api/generations", body);
    const r2 = await call(A, "POST", "/api/generations", body);
    expect(r1.statusCode).toBe(201);
    expect(r2.statusCode).toBe(200);
    expect(r2.json()).toMatchObject({ replay: true, generation: { id: r1.json().generation.id } });
    expect((await call(A, "POST", "/api/generations", { ...body, inputs: { s: "autre" } })).json().error).toBe("idempotency_conflict");
    expect((await env.pool.query("select count(*)::int as n from generation_requests where idempotency_key = $1", [key])).rows[0].n).toBe(1);
  });

  it("double clic simultané (10 envois en parallèle, même clé) → une seule génération, un seul coût estimé", async () => {
    const key = randomUUID();
    const body = { templateId: ids.img, model: "simulated-image/image-free", characterId: ids.char, inputs: { s: "rafale" }, idempotencyKey: key };
    const rs = await Promise.all(Array.from({ length: 10 }, () => call(A, "POST", "/api/generations", body)));
    expect(rs.map((r) => r.statusCode).sort()).toEqual([200, 200, 200, 200, 200, 200, 200, 200, 200, 201]);
    expect(new Set(rs.map((r) => r.json().generation.id)).size).toBe(1);
    const id = rs[0]!.json().generation.id;
    expect((await env.pool.query("select count(*)::int as n from cost_records where request_id = $1", [id])).rows[0].n).toBe(1);
  });

  it("annuler deux fois ne fait rien de plus ; relancer deux fois en parallèle → une seule relance", async () => {
    const g = (await create(A, ids.img, "simulated-image/image-free", "a annuler")).json().generation;
    expect((await call(A, "POST", `/api/generations/${g.id}/cancel`)).json().generation.status).toBe("cancelled");
    expect((await call(A, "POST", `/api/generations/${g.id}/cancel`)).json().generation.status).toBe("cancelled");
    expect(await events(g.id)).toEqual(["∅>queued", "queued>cancelled"]);
    expect(execs(g.id).executions).toBe(0);

    const f = (await create(A, ids.img, "simulated-image/image-free", "[[fail:content_refused]] relance")).json().generation;
    await settle(f.id);
    const rs = await Promise.all([call(A, "POST", `/api/generations/${f.id}/retry`), call(A, "POST", `/api/generations/${f.id}/retry`)]);
    expect(rs.map((r) => r.statusCode).sort()).toEqual([200, 409]);
    expect((await row(f.id)).manual_retries).toBe(1);
  });
});

// =============================================================== erreurs temporaires et définitives

describe("erreurs temporaires et définitives", () => {
  it("panne temporaire 2 fois puis succès : 3 tentatives, délais progressifs, un seul coût réel", async () => {
    const g = (await create(A, ids.img, "simulated-image/image-free", "[[fail:provider_5xx:2]] tenace")).json().generation;
    const r = await settle(g.id);
    expect(r.status).toBe("succeeded");
    expect(r.attempt_count).toBe(3);
    expect(await events(g.id)).toEqual([
      "∅>queued", "queued>preparing", "preparing>queued", "queued>preparing", "preparing>queued", "queued>preparing", "preparing>running", "running>succeeded",
    ]);
    const reasons = (await env.pool.query("select reason from generation_events where request_id = $1 and to_status = 'queued' and from_status is not null", [g.id])).rows.map((x) => x.reason);
    expect(reasons).toEqual(["erreur temporaire (provider_5xx) : nouvel essai dans 0 s", "erreur temporaire (provider_5xx) : nouvel essai dans 0 s"]);
    expect(await counts(g.id)).toMatchObject({ results: 1, actual_costs: 1, attempts: 3 });
    expect(execs(g.id).executions).toBe(3); // 3 vraies tentatives distinctes, chacune exécutée une seule fois
  });

  it("erreur définitive (contenu refusé) : échec immédiat, aucun nouvel essai", async () => {
    const g = (await create(A, ids.img, "simulated-image/image-free", "[[fail:content_refused]] définitif")).json().generation;
    const r = await settle(g.id);
    expect(r).toMatchObject({ status: "failed", attempt_count: 1, last_error_code: "content_refused" });
    expect(await counts(g.id)).toMatchObject({ results: 0, actual_costs: 0, attempts: 1 });
  });

  it("panne permanente : essais épuisés (3) puis échec", async () => {
    const g = (await create(A, ids.img, "simulated-image/image-free", "[[fail:provider_5xx]] toujours")).json().generation;
    expect(await settle(g.id)).toMatchObject({ status: "failed", attempt_count: 3, last_error_code: "provider_5xx" });
    expect((await env.pool.query("select reason from generation_events where request_id = $1 order by created_at desc limit 1", [g.id])).rows[0].reason)
      .toBe("essais épuisés (provider_5xx)");
  });

  it("limitation de débit : le délai imposé par le fournisseur (1 s) est respecté", async () => {
    const g = (await create(A, ids.img, "simulated-image/image-free", "[[fail:rate_limited:1]] débit")).json().generation;
    const e = engine();
    await e.drain();
    const r = await row(g.id);
    expect(r.status).toBe("queued");
    expect(new Date(r.next_run_at).getTime() - Date.now()).toBeGreaterThan(800);
    expect((await settle(g.id, e, 4000)).status).toBe("succeeded");
  });

  it("réponse incomplète (aucun fichier) et fichier corrompu : rejetés, rien d'enregistré dans l'Asset Vault", async () => {
    const a = (await create(A, ids.img, "simulated-image/image-free", "[[incomplete]]")).json().generation;
    const b = (await create(A, ids.img, "simulated-image/image-free", "[[corrupt]]")).json().generation;
    expect(await settle(a.id)).toMatchObject({ status: "failed", last_error_code: "incomplete_result", attempt_count: 3 });
    expect(await settle(b.id)).toMatchObject({ status: "failed", last_error_code: "invalid_result", attempt_count: 3 });
    // Phase 4.4 (changement justifié) : le fournisseur a répondu « terminé », la génération a donc eu lieu et a pu être
    // facturée → un coût PRÉSUMÉ par tentative (ici simulé, jamais une dépense réelle). Toujours rien dans l'Asset Vault.
    expect(await counts(a.id)).toMatchObject({ results: 0, assets: 0, actual_costs: 3 });
    expect(await counts(b.id)).toMatchObject({ results: 0, assets: 0, actual_costs: 3 });
    const src = (await env.pool.query("select distinct source, nature from cost_records where request_id in ($1, $2) and type = 'actual'", [a.id, b.id])).rows;
    expect(src).toEqual([{ source: "presumed", nature: "simulated" }]);
  });

  it("échec pendant l'interrogation d'une tâche asynchrone", async () => {
    const g = (await create(A, ids.vid, "simulated-media/video-free", "[[poll_fail:content_refused]]")).json().generation;
    expect(await settle(g.id)).toMatchObject({ status: "failed", last_error_code: "content_refused" });
  });

  it("clé du fournisseur révoquée : la génération échoue à la préparation, sans rien envoyer ; l'autre fournisseur continue", async () => {
    const img = (await create(A, ids.img, "simulated-image/image-free", "avant révocation")).json().generation;
    const vid = (await create(A, ids.vid, "simulated-media/video-free", "autre fournisseur")).json().generation;
    const acc = (await call(A, "GET", "/api/providers")).json().adapters.find((x: { id: string }) => x.id === "simulated-image").account.id;
    await call(A, "POST", `/api/provider-accounts/${acc}/revoke`, { confirm: true });
    expect(await settle(img.id)).toMatchObject({ status: "failed", last_error_code: "provider_blocked" });
    expect(execs(img.id).executions).toBe(0);
    expect((await settle(vid.id)).status).toBe("succeeded");
    // Nouvelle demande refusée tout de suite ; clé rétablie pour la suite.
    expect((await create(A, ids.img, "simulated-image/image-free", "x")).json().error).toBe("provider_blocked");
    await call(A, "POST", `/api/provider-accounts/${acc}/credentials`, { apiKey: "fake_ok_A-simulated-image-654321" });
  });
});

// =============================================================== délais et tâches bloquées

describe("délais d'expiration et tâches bloquées", () => {
  it("soumission trop lente : réponse inconnue → nouvel envoi avec la MÊME clé (1 seule exécution chez le fournisseur)", async () => {
    const g = (await create(A, ids.img, "simulated-image/image-free", "[[slow:600]] lent")).json().generation;
    const e = engine();
    await e.drain();
    const r = await row(g.id);
    expect(r).toMatchObject({ status: "preparing", last_error_code: "timeout" });
    expect((await settle(g.id, e)).status).toBe("succeeded");
    expect(execs(g.id)).toMatchObject({ executions: 1, submitCalls: 2 });
    expect(await counts(g.id)).toMatchObject({ attempts: 1, results: 1, actual_costs: 1 });
  });

  it("tâche bloquée chez le fournisseur : abandonnée après le délai, annulée chez lui, nouvel essai, puis échec", async () => {
    const g = (await create(A, ids.vid, "simulated-media/video-free", "[[hang]]")).json().generation;
    const r = await settle(g.id, engine(), 9000);
    expect(r).toMatchObject({ status: "failed", last_error_code: "timeout", attempt_count: 3 });
    const at = (await env.pool.query("select status, error_code from generation_attempts where request_id = $1 order by attempt_no", [g.id])).rows;
    expect(at).toEqual(Array(3).fill({ status: "abandoned", error_code: "timeout" }));
    expect(execs(g.id)).toMatchObject({ executions: 3, cancelled: 3 }); // chaque tâche bloquée a été annulée chez le fournisseur
    expect(await counts(g.id)).toMatchObject({ actual_costs: 0 });
  });

  it("échéance globale dépassée : échec « deadline », tâche distante annulée", async () => {
    const g = (await create(A, ids.vid, "simulated-media/video-free", "[[polls:50]] longue")).json().generation;
    const e = engine();
    await e.drain();
    expect((await row(g.id)).status).toBe("running");
    await env.pool.query("update generation_requests set deadline_at = now() - interval '1 second' where id = $1", [g.id]);
    expect(await settle(g.id, e)).toMatchObject({ status: "failed", last_error_code: "deadline" });
    expect(execs(g.id).cancelled).toBe(1);
  });

  it("annulation pendant l'exécution : le moteur annule la tâche distante puis passe à « annulé »", async () => {
    const g = (await create(A, ids.vid, "simulated-media/video-free", "[[polls:50]] à annuler")).json().generation;
    const e = engine();
    await e.drain();
    expect((await row(g.id)).status).toBe("running");
    const c = await call(A, "POST", `/api/generations/${g.id}/cancel`);
    expect(c.json().generation).toMatchObject({ status: "running", cancelRequested: true });
    expect((await settle(g.id, e)).status).toBe("cancelled");
    expect(execs(g.id).cancelled).toBe(1);
    expect(await events(g.id)).toEqual(["∅>queued", "queued>preparing", "preparing>running", "running>cancelled"]);
  });
});

// =============================================================== interruptions à chaque étape

const POINTS: FaultPoint[] = ["after_claim", "after_attempt_created", "after_submit", "after_submit_recorded", "after_poll_done", "before_finalize_commit", "after_finalize_commit"];

describe("arrêt brutal du travailleur à chaque étape, reprise par un autre : aucun doublon, aucune perte", () => {
  for (const [label, tpl, model, s] of [
    ["image synchrone", "img", "simulated-image/image-free", "crash"],
    ["vidéo asynchrone", "vid", "simulated-media/video-free", "[[polls:3]] crash"],
  ] as const) {
    for (const point of POINTS) {
      if (label === "image synchrone" && (point === "after_submit_recorded" || point === "after_poll_done")) continue; // étapes propres à l'asynchrone
      it(`${label} — arrêt ${point}`, async () => {
        const g = (await create(A, ids[tpl]!, model, `${s} ${point}`)).json().generation;
        let crashed = false;
        const dying = engine({ fault: (p, req) => { if (p === point && req.id === g.id && !crashed) { crashed = true; throw new SimulatedCrash(p); } } });
        // La « mort » du processus : l'arrêt simulé remonte hors du moteur, rien n'est nettoyé.
        for (let i = 0; i < 50 && !crashed; i++) {
          try { await dying.drain(); } catch (e) { if (!(e instanceof SimulatedCrash)) throw e; }
          await sleep(15);
        }
        expect(crashed).toBe(true);
        // Le travailleur est « mort » sans rien nettoyer. Un autre reprend (après expiration du bail si besoin).
        const r = await settle(g.id, engine());
        expect(r.status).toBe("succeeded");
        expect(await counts(g.id)).toMatchObject({ results: 1, actual_costs: 1, attempts: 1, assets: 1 });
        expect(execs(g.id).executions).toBe(1);
        const ev = await events(g.id);
        expect(ev.filter((x) => x.endsWith(">succeeded"))).toHaveLength(1);
        expect(ev.at(-1)).toBe("running>succeeded");
      });
    }
  }

  it("travailleur « zombie » : figé après l'envoi, il perd son bail ; un autre termine ; à son réveil il n'écrit RIEN", async () => {
    const g = (await create(A, ids.img, "simulated-image/image-free", "zombie")).json().generation;
    let release!: () => void;
    const frozen = new Promise<void>((r) => { release = r; });
    let paused = false;
    const zombie = engine({ workerId: "zombie", fault: async (p, req) => { if (p === "after_submit" && req.id === g.id && !paused) { paused = true; await frozen; } } });
    const zombieStep = zombie.drain();
    for (let i = 0; i < 300 && !paused; i++) await sleep(10);
    expect(paused).toBe(true);
    await sleep(450); // bail du zombie expiré
    const r = await settle(g.id, engine({ workerId: "sauveteur" }));
    expect(r.status).toBe("succeeded");
    release();
    await zombieStep; // il se réveille et tente de finaliser : la garde de bail l'en empêche
    expect(await counts(g.id)).toMatchObject({ results: 1, actual_costs: 1, attempts: 1, assets: 1 });
    expect(execs(g.id)).toMatchObject({ executions: 1, submitCalls: 2 });
    expect((await events(g.id)).filter((x) => x.endsWith(">succeeded"))).toHaveLength(1);
  });

  it("deux travailleurs en parallèle sur 12 demandes : chacune traitée une seule fois", async () => {
    const gs = await Promise.all(Array.from({ length: 12 }, (_, i) => create(A, ids.img, "simulated-image/image-free", `parallèle ${i}`)));
    const list = gs.map((r) => r.json().generation.id as string);
    const [e1, e2] = [engine({ workerId: "w1" }), engine({ workerId: "w2" })];
    await Promise.all([e1.drain(), e2.drain(), e1.drain(), e2.drain()]);
    for (const id of list) {
      expect((await row(id)).status).toBe("succeeded");
      expect(await counts(id)).toMatchObject({ results: 1, actual_costs: 1, attempts: 1 });
      expect(execs(id).executions).toBe(1);
    }
  });
});

// =============================================================== budgets et coûts

describe("budgets : utilisateur, projet, épisode ; réel ≠ simulé", () => {
  it("budget SIMULÉ du compte : 2 images passent, la 3e est bloquée (409) ; confirmation explicite tracée", async () => {
    const b = await call(A, "POST", "/api/budgets", { scope: "user", period: "month", nature: "simulated", limitAmount: 0.04 * 0 + 50 });
    expect(b.statusCode).toBe(201);
    ids.userBudget = b.json().budget.id;
    // On ramène le plafond juste au-dessus de la consommation simulée actuelle + 2 images.
    const cur = (await call(A, "GET", "/api/budgets")).json().items.find((x: { id: string }) => x.id === ids.userBudget);
    // 4.4 bis : « dépensé » n'inclut plus le présumé, affiché à part mais toujours compté dans le plafond.
    const limit = Math.round((cur.spent + cur.presumed + cur.committed + 0.08 + 0.001) * 1e6) / 1e6;
    await call(A, "PATCH", `/api/budgets/${ids.userBudget}`, { limitAmount: limit });
    expect((await create(A, ids.img, "simulated-image/image-free", "budget 1")).statusCode).toBe(201);
    expect((await create(A, ids.img, "simulated-image/image-free", "budget 2")).statusCode).toBe(201);
    const third = await create(A, ids.img, "simulated-image/image-free", "budget 3");
    expect(third.statusCode).toBe(409);
    expect(third.json()).toMatchObject({ error: "budget_exceeded", budgets: [expect.objectContaining({ scope: "user", nature: "simulated", exceeded: true })] });
    expect(third.json().message).toMatch(/Budget du compte \(simulé\) dépassé/);
    const forced = await create(A, ids.img, "simulated-image/image-free", "budget 3", { confirmBudgetOverride: true });
    expect(forced.statusCode).toBe(201);
    expect(forced.json().generation.budgetOverride).toBe(true);
    expect((await env.pool.query("select count(*)::int as n from budget_overrides where request_id = $1", [forced.json().generation.id])).rows[0].n).toBe(1);
    await call(A, "POST", `/api/budgets/${ids.userBudget}/archive`);
  });

  it("estimation (sans rien créer) : coût, nature et état des budgets", async () => {
    const before = (await env.pool.query("select count(*)::int as n from generation_requests")).rows[0].n;
    const e = (await call(A, "POST", "/api/generations/estimate", { templateId: ids.vid, model: "simulated-media/video-free", inputs: { s: "x" } })).json();
    expect(e).toMatchObject({ simulated: true, nature: "simulated", estimate: { amount: 0.25, unit: "second", quantity: 5 }, blocked: false });
    expect((await env.pool.query("select count(*)::int as n from generation_requests")).rows[0].n).toBe(before);
  });

  it("un budget RÉEL ignore totalement les coûts simulés (jamais comptés comme dépense)", async () => {
    const b = (await call(A, "POST", "/api/budgets", { scope: "user", period: "total", nature: "real", limitAmount: 0.01 })).json().budget;
    expect(b).toMatchObject({ spent: 0, committed: 0 });
    const g = await create(A, ids.img, "simulated-image/image-free", "réel ignore simulé");
    expect(g.statusCode).toBe(201);   // 0,04 € simulé > 0,01 € réel, mais ce n'est pas une dépense réelle
    await settle(g.json().generation.id);
    const after = (await call(A, "GET", "/api/budgets")).json().items.find((x: { id: string }) => x.id === b.id);
    expect(after).toMatchObject({ spent: 0, committed: 0 });
    const sum = (await call(A, "GET", "/api/costs/summary")).json().items;
    expect(sum.find((x: { nature: string }) => x.nature === "real")).toMatchObject({ actual: 0, estimatedOpen: 0 });
    expect(sum.find((x: { nature: string }) => x.nature === "simulated").actual).toBeGreaterThan(0);
    await call(A, "POST", `/api/budgets/${b.id}/archive`);
  });

  it("budgets par projet et par épisode : seules les générations de la cible comptent", async () => {
    const sceneFor = async (episodeId: string) => {
      const seq = (await call(A, "POST", `/api/episodes/${episodeId}/sequences`, { title: "S" })).json().sequence.id;
      return (await call(A, "POST", `/api/sequences/${seq}/scenes`, { title: "Sc" })).json().scene.id;
    };
    await call(A, "POST", `/api/characters/${ids.char}/projects`, { projectId: ids.project });
    await call(A, "POST", `/api/episodes/${ids.ep1}/characters`, { characterId: ids.char });
    const s1 = await sceneFor(ids.ep1);
    await call(A, "POST", `/api/scenes/${s1}/characters`, { characterId: ids.char });
    const ep1Budget = (await call(A, "POST", "/api/budgets", { scope: "episode", episodeId: ids.ep1, period: "total", nature: "simulated", limitAmount: 0.05 })).json().budget;
    const projBudget = (await call(A, "POST", "/api/budgets", { scope: "project", projectId: ids.project, period: "total", nature: "simulated", limitAmount: 0.10 })).json().budget;
    // E1 : 1re image OK (0,04), 2e bloquée par l'épisode (0,08 > 0,05).
    expect((await create(A, ids.img, "simulated-image/image-free", "ep1 a", { sceneId: s1 })).statusCode).toBe(201);
    const blocked = await create(A, ids.img, "simulated-image/image-free", "ep1 b", { sceneId: s1 });
    expect(blocked.json()).toMatchObject({ error: "budget_exceeded", budgets: [expect.objectContaining({ scope: "episode", targetName: "E1" })] });
    // E2 (même projet) : passe l'épisode, compte pour le projet : 0,04 + 0,04 = 0,08 ≤ 0,10 ; la suivante dépasse le projet.
    expect((await create(A, ids.img, "simulated-image/image-free", "ep2 a", { episodeId: ids.ep2 })).statusCode).toBe(201);
    const projBlocked = await create(A, ids.img, "simulated-image/image-free", "ep2 b", { episodeId: ids.ep2 });
    expect(projBlocked.json().budgets).toEqual([expect.objectContaining({ scope: "project", targetName: "Série" })]);
    // Un autre projet n'est pas concerné.
    expect((await create(A, ids.img, "simulated-image/image-free", "autre projet", { projectId: ids.project2 })).statusCode).toBe(201);
    // Résumé des coûts par projet / épisode
    const byEp = (await call(A, "GET", `/api/costs/summary?episodeId=${ids.ep1}`)).json().items.find((x: { nature: string }) => x.nature === "simulated");
    expect(byEp.estimatedOpen).toBeCloseTo(0.04, 6);
    for (const b of [ep1Budget, projBudget]) await call(A, "POST", `/api/budgets/${b.id}/archive`);
  });

  it("prix non communiqué sous un budget : jamais pris pour 0 → confirmation obligatoire ; sans budget : autorisé", async () => {
    expect((await create(A, ids.img, "simulated-image/image-unpriced", "sans budget")).statusCode).toBe(201);
    const b = (await call(A, "POST", "/api/budgets", { scope: "user", period: "month", nature: "simulated", limitAmount: 1000 })).json().budget;
    const r = await create(A, ids.img, "simulated-image/image-unpriced", "prix inconnu");
    expect(r.json()).toMatchObject({ error: "budget_exceeded", budgets: [expect.objectContaining({ unknownCost: true })] });
    expect(r.json().message).toMatch(/Prix non communiqué/);
    const ok = await create(A, ids.img, "simulated-image/image-unpriced", "prix inconnu", { confirmBudgetOverride: true });
    expect(ok.json().generation.estimated.amount).toBeNull();
    const done = await settle(ok.json().generation.id);
    expect(done.status).toBe("succeeded");
    const actual = (await env.pool.query("select amount, source from cost_records where request_id = $1 and type = 'actual'", [ok.json().generation.id])).rows[0];
    expect(actual).toEqual({ amount: null, source: "unknown" }); // aucun prix inventé
    await call(A, "POST", `/api/budgets/${b.id}/archive`);
  });

  it("budget revérifié au lancement réel : abaissé entre-temps → échec sans rien envoyer au fournisseur", async () => {
    const b = (await call(A, "POST", "/api/budgets", { scope: "project", projectId: ids.project2, period: "total", nature: "simulated", limitAmount: 100 })).json().budget;
    const g = (await create(A, ids.img, "simulated-image/image-free", "rechecked", { projectId: ids.project2 })).json().generation;
    await call(A, "PATCH", `/api/budgets/${b.id}`, { limitAmount: 0.01 });
    expect(await settle(g.id)).toMatchObject({ status: "failed", last_error_code: "budget_exceeded" });
    expect(execs(g.id).executions).toBe(0);
    await call(A, "POST", `/api/budgets/${b.id}/archive`);
  });

  it("10 lancements simultanés sous un budget qui en permet 2 : exactement 2 acceptés (verrou)", async () => {
    const b = (await call(A, "POST", "/api/budgets", { scope: "episode", episodeId: ids.ep2, period: "month", nature: "simulated", limitAmount: 1 })).json().budget;
    const cur = (await call(A, "GET", "/api/budgets")).json().items.find((x: { id: string }) => x.id === b.id);
    await call(A, "PATCH", `/api/budgets/${b.id}`, { limitAmount: Math.round((cur.spent + cur.presumed + cur.committed + 0.08 + 0.001) * 1e6) / 1e6 });
    const rs = await Promise.all(Array.from({ length: 10 }, (_, i) => create(A, ids.img, "simulated-image/image-free", `course ${i}`, { episodeId: ids.ep2 })));
    expect(rs.filter((r) => r.statusCode === 201)).toHaveLength(2);
    expect(rs.filter((r) => r.statusCode === 409)).toHaveLength(8);
    await call(A, "POST", `/api/budgets/${b.id}/archive`);
  });

  it("journal des coûts et historique des états : ni modifiables ni supprimables", async () => {
    await expect(env.pool.query("update cost_records set amount = 0")).rejects.toMatchObject({ code: "42501" });
    await expect(env.pool.query("delete from cost_records")).rejects.toMatchObject({ code: "42501" });
    await expect(env.pool.query("truncate cost_records cascade")).rejects.toMatchObject({ code: "42501" });
    await expect(env.pool.query("update generation_events set reason = 'falsifié'")).rejects.toMatchObject({ code: "42501" });
    await expect(env.pool.query("delete from generation_events")).rejects.toMatchObject({ code: "42501" });
  });

  it("la base refuse toute transition d'état non prévue et tout second coût réel pour une même tentative", async () => {
    const g = (await create(A, ids.img, "simulated-image/image-free", "transitions")).json().generation;
    await settle(g.id);
    await expect(env.pool.query("update generation_requests set status = 'queued', finished_at = null where id = $1", [g.id]))
      .rejects.toMatchObject({ code: "23514", constraint: "generation_status_transition" });
    await expect(env.pool.query("update generation_requests set status = 'running', finished_at = null where id = $1", [g.id]))
      .rejects.toMatchObject({ code: "23514" });
    const c = (await env.pool.query("select * from cost_records where request_id = $1 and type = 'actual'", [g.id])).rows[0];
    await expect(env.pool.query(`insert into cost_records (owner_id, request_id, attempt_id, adapter_id, model_id, type, nature, amount, source)
      values ($1, $2, $3, 'x', 'y', 'actual', 'simulated', 1, 'reported')`, [c.owner_id, c.request_id, c.attempt_id])).rejects.toMatchObject({ code: "23505" });
  });
});

// =============================================================== sécurité

describe("sécurité : isolation et aucune donnée interne exposée", () => {
  it("B ne voit, n'annule, ne relance aucune génération de A ; ne lit pas ses résultats ; ne peut pas utiliser ses fiches", async () => {
    const g = (await create(A, ids.img, "simulated-image/image-free", "privé")).json().generation;
    await settle(g.id);
    const d = (await call(A, "GET", `/api/generations/${g.id}`)).json().generation;
    for (const [m, u] of [["GET", `/api/generations/${g.id}`], ["POST", `/api/generations/${g.id}/cancel`], ["POST", `/api/generations/${g.id}/retry`]] as const) {
      expect((await call(B, m, u, m === "POST" ? {} : undefined)).statusCode).toBe(404);
    }
    expect((await call(B, "GET", `/api/assets/${d.results[0].assetId}/versions/1/file`)).statusCode).toBe(404);
    expect((await call(B, "GET", "/api/generations")).body).not.toContain(g.id);
    // Le modèle de A, le personnage de A, l'épisode de A : refusés à B (404, rien n'est révélé).
    expect((await call(B, "POST", "/api/generations", { templateId: ids.img, model: "simulated-image/image-free", inputs: { s: "x" }, idempotencyKey: randomUUID() })).statusCode).toBe(404);
    expect((await call(B, "POST", "/api/generations", { templateId: ids.imgB, model: "simulated-image/image-free", characterId: ids.char, inputs: { s: "x" }, idempotencyKey: randomUUID() })).statusCode).toBe(404);
    expect((await call(B, "POST", "/api/generations", { templateId: ids.imgB, model: "simulated-image/image-free", characterId: ids.charB, episodeId: ids.ep1, inputs: { s: "x" }, idempotencyKey: randomUUID() })).statusCode).toBe(404);
    expect((await call(B, "POST", "/api/budgets", { scope: "project", projectId: ids.project, period: "month", nature: "real", limitAmount: 1 })).statusCode).toBe(404);
    expect((await call(B, "GET", `/api/costs/summary?projectId=${ids.project}`)).statusCode).toBe(404);
  });

  it("aucune donnée interne dans les réponses (bail, travailleur, clé de soumission, tâche du fournisseur)", async () => {
    const g = (await create(A, ids.vid, "simulated-media/video-free", "[[polls:2]] interne")).json().generation;
    await settle(g.id);
    const body = JSON.stringify((await call(A, "GET", `/api/generations/${g.id}`)).json()) + (await call(A, "GET", "/api/generations")).body;
    const attempt = (await env.pool.query("select submit_key, remote_job_id, worker_id from generation_attempts where request_id = $1", [g.id])).rows[0];
    for (const secret of [attempt.submit_key, attempt.remote_job_id, attempt.worker_id, "lease", "worker-", "sim-", "submitKey", "remoteJobId", "idempotency"]) {
      expect(body, secret).not.toContain(secret);
    }
  });

  it("le moteur revérifie la propriété des références : une version de fichier de B glissée dans une demande de A → refus", async () => {
    const bAsset = await upload(env.app, B, "face.png");
    const bVersion = (await env.pool.query("select id from asset_versions where asset_id = $1", [bAsset])).rows[0].id;
    const g = (await create(A, ids.img, "simulated-image/image-free", "référence piégée")).json().generation;
    await env.pool.query("update generation_requests set reference_asset_version_ids = $2 where id = $1", [g.id, JSON.stringify([bVersion])]);
    expect(await settle(g.id)).toMatchObject({ status: "failed", last_error_code: "reference_unavailable" });
    expect(execs(g.id).executions).toBe(0);
  });
});
