/**
 * Phase 4.5 bis — annulation précise et comptabilité des remboursements, avec le fournisseur SIMULÉ
 * (aucun service contacté, aucun crédit). Logique commune à tous les fournisseurs :
 *  - issues d'annulation : avant envoi · annulée chez le fournisseur (confirmé) · observation · terminée malgré
 *    l'annulation · échouée après l'annulation · issue inconnue ;
 *  - remboursements : « inconnu » jamais déduit, seul un remboursement CONFIRMÉ réduit le coût net et le budget ;
 *    garde-fous de la base (montant ≤ coût, même devise, état final définitif, ajout seul) ; isolation des comptes.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { GenerationEngine } from "../src/lib/engine.js";
import { caller, register, setupTestEnv, type TestEnv } from "./helpers.js";

let env: TestEnv;
let call: ReturnType<typeof caller>;
let A = ""; let B = "";
const ids: Record<string, string> = {};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const MODEL = "simulated-media/video-free";

function engine(opts: Partial<ConstructorParameters<typeof GenerationEngine>[0]> = {}) {
  const ctx = env.app.dramaContext;
  return new GenerationEngine({
    db: ctx.db, providers: ctx.providers, storage: ctx.storage, importer: ctx.importer,
    leaseMs: 400, pollMs: 10, backoffMs: [20, 40, 60], submitTimeoutMs: 250, attemptTimeoutMs: 3000, ...opts,
  });
}
const row = async (id: string) => (await env.pool.query("select * from generation_requests where id = $1", [id])).rows[0];
async function until(id: string, cond: (r: Record<string, unknown>) => boolean, e = engine(), ms = 10000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    await e.step();
    const r = await row(id);
    if (cond(r)) return r;
    await sleep(10);
  }
  throw new Error(`état attendu non atteint : ${JSON.stringify(await row(id))}`);
}
async function launch(s: string, cookie = A) {
  const r = await call(cookie, "POST", "/api/generations", {
    templateId: cookie === A ? ids.tpl : ids.tplB, model: MODEL, characterId: cookie === A ? ids.char : ids.charB, inputs: { s },
    video: { duration_sec: 2, video_mode: "text" }, idempotencyKey: randomUUID(), confirmBudgetOverride: true,
  });
  if (r.statusCode !== 201) throw new Error(r.body);
  return r.json().generation.id as string;
}
const detail = async (id: string, cookie = A) => (await call(cookie, "GET", `/api/generations/${id}`)).json().generation;
const actualCost = async (id: string) => (await detail(id)).costs.find((c: { type: string }) => c.type === "actual");

beforeAll(async () => {
  env = await setupTestEnv({ GENERATION_RATE_LIMIT_PER_MIN: "100000", RATE_LIMIT_PER_MIN: "100000" });
  call = caller(env.app);
  A = await register(env.app, "a@example.com");
  B = await register(env.app, "b@example.com");
  for (const [cookie, who] of [[A, "A"], [B, "B"]] as const) {
    const r = await call(cookie, "POST", "/api/provider-accounts", { adapterId: "simulated-media", apiKey: `fake_ok_${who}-media-123456` });
    if (r.statusCode !== 201) throw new Error(r.body);
  }
  ids.char = (await call(A, "POST", "/api/characters", { name: "Yasmine" })).json().character.id;
  ids.charB = (await call(B, "POST", "/api/characters", { name: "Bob" })).json().character.id;
  ids.tpl = (await call(A, "POST", "/api/prompts", { name: "v", category: "walk", body: "Vidéo {{input.s}}", compatibleModels: [MODEL] })).json().template.id;
  ids.tplB = (await call(B, "POST", "/api/prompts", { name: "v", category: "walk", body: "Vidéo B {{input.s}}", compatibleModels: [MODEL] })).json().template.id;
});
afterAll(async () => { await env.close(); });

// =============================================================== annulation

describe("annulation : issue précise chez le fournisseur", () => {
  it("annulation CONFIRMÉE par le fournisseur après débit : « remote_cancelled », débit gardé, remboursement « inconnu » (jamais déduit)", async () => {
    const id = await launch("[[charge:0.5]] [[polls:8]] annulée");
    await until(id, (r) => r.status === "running");
    await call(A, "POST", `/api/generations/${id}/cancel`);
    const r = await until(id, (x) => x.status === "cancelled");
    expect(r).toMatchObject({ cancel_state: "remote_cancelled", watch_until: null });
    const c = await actualCost(id);
    expect(c).toMatchObject({ amount: 0.5, source: "reported", nature: "simulated", net: 0.5, refund: { status: "unknown", amount: null, source: "simulated" } });
    expect(await detail(id)).toMatchObject({ cancelState: "remote_cancelled" });
  });

  it("annulation NON confirmée puis tâche terminée : « watching » → « completed_after_cancel », résultat gardé en brouillon, aucun remboursement attendu", async () => {
    const id = await launch("[[charge:0.3]] [[polls:4]] [[nocancel]] terminée quand même");
    await until(id, (r) => r.status === "running");
    await call(A, "POST", `/api/generations/${id}/cancel`);
    expect(await until(id, (x) => x.status === "cancelled")).toMatchObject({ cancel_state: "watching" });
    // Pendant l'observation, le coût reste ENGAGÉ dans le résumé.
    const open = (await call(A, "GET", "/api/costs/summary")).json().items.find((x: { nature: string }) => x.nature === "simulated");
    expect(open.estimatedOpen).toBeGreaterThan(0);
    const r = await until(id, (x) => x.cancel_state !== "watching");
    expect(r.cancel_state).toBe("completed_after_cancel");
    const d = await detail(id);
    expect(d.results).toHaveLength(1);
    expect(d.costs.find((c: { type: string }) => c.type === "actual")).toMatchObject({ amount: 0.3, source: "reported", refund: null, net: 0.3 });
  });

  it("annulation NON confirmée puis échec chez le fournisseur : « failed_after_cancel », débit gardé, remboursement « inconnu »", async () => {
    const id = await launch("[[charge:0.2]] [[polls:6]] [[nocancel]] [[after_cancel:failed]] échec après annulation");
    await until(id, (r) => r.status === "running");
    await call(A, "POST", `/api/generations/${id}/cancel`);
    const r = await until(id, (x) => x.status === "cancelled" && x.cancel_state !== "watching");
    expect(r.cancel_state).toBe("failed_after_cancel");
    expect(await actualCost(id)).toMatchObject({ amount: 0.2, refund: { status: "unknown" } });
  });

  it("tâche bloquée SANS annulation possible : au délai, « résultat inconnu » sans relance (jamais deux exécutions)", async () => {
    const id = await launch("[[hang]] [[nocancel]] bloquée");
    const r = await until(id, (x) => x.status === "failed", engine({ attemptTimeoutMs: 150 }));
    expect(r).toMatchObject({ last_error_code: "unknown_outcome", outcome_unknown: true, attempt_count: 1 });
  });

  it("tâche bloquée AVEC annulation confirmée : abandonnée puis nouvel essai (comportement inchangé)", async () => {
    const id = await launch("[[hang]] bloquée annulable");
    const r = await until(id, (x) => x.attempt_count >= 2 || x.status === "failed", engine({ attemptTimeoutMs: 150 }));
    expect(r.outcome_unknown).toBe(false);
  });
});

// =============================================================== remboursements

describe("remboursements : jamais acquis sans confirmation", () => {
  let gen = ""; let costId = "";
  beforeAll(async () => {
    gen = await launch("[[charge:0.5]] [[polls:3]] [[poll_fail:provider_5xx]] remboursable");
    await until(gen, (r) => r.status === "failed" || (r.attempt_count as number) >= 1 && r.status === "queued");
    costId = (await actualCost(gen)).id;
  });

  it("échec après débit : coût initial 0,5, remboursement « inconnu », net = 0,5 ; budget et résumé n'en déduisent RIEN", async () => {
    expect(await actualCost(gen)).toMatchObject({ amount: 0.5, net: 0.5, refund: { status: "unknown" } });
    const b = (await call(A, "POST", "/api/budgets", { scope: "user", period: "total", nature: "simulated", limitAmount: 1000 })).json().budget;
    ids.budget = b.id;
    const view = (await call(A, "GET", "/api/budgets")).json().items.find((x: { id: string }) => x.id === b.id);
    expect(view.refunded).toBe(0);
    expect(view.refundPending).toBeGreaterThanOrEqual(0.5);
    const sum = (await call(A, "GET", "/api/costs/summary")).json().items.find((x: { nature: string }) => x.nature === "simulated");
    expect(sum.refunded).toBe(0);
    expect(sum.net).toBe(sum.actual);
  });

  it("refus de saisie : montant supérieur au coût, coût estimé, champs manquants ou inconnus", async () => {
    expect((await call(A, "POST", `/api/costs/${costId}/refund`, { decision: "confirmed", amount: 0.6 })).json()).toMatchObject({ error: "refund_above_cost" });
    expect((await call(A, "POST", `/api/costs/${costId}/refund`, { decision: "confirmed" })).statusCode).toBe(400);
    expect((await call(A, "POST", `/api/costs/${costId}/refund`, { decision: "confirmed", amount: 0.1, currency: "USD" })).statusCode).toBe(400);
    const est = (await detail(gen)).costs.find((c: { type: string }) => c.type === "estimated");
    expect((await call(A, "POST", `/api/costs/${est.id}/refund`, { decision: "refused" })).json()).toMatchObject({ error: "not_refundable" });
  });

  it("isolation : un autre compte ne peut ni voir ni déclarer le remboursement (404)", async () => {
    expect((await call(B, "POST", `/api/costs/${costId}/refund`, { decision: "confirmed", amount: 0.1 })).statusCode).toBe(404);
    expect((await actualCost(gen)).refund.status).toBe("unknown");
  });

  it("remboursement CONFIRMÉ partiel (0,2) : net 0,3, budget « dépensé » réduit de 0,2 seulement maintenant ; puis état final définitif", async () => {
    const before = (await call(A, "GET", "/api/budgets")).json().items.find((x: { id: string }) => x.id === ids.budget);
    const r = await call(A, "POST", `/api/costs/${costId}/refund`, { decision: "confirmed", amount: 0.2, note: "vu dans le relevé" });
    expect(r.statusCode).toBe(200);
    const c = r.json().generation.costs.find((x: { id: string }) => x.id === costId);
    expect(c).toMatchObject({ amount: 0.5, net: 0.3, refund: { status: "confirmed", amount: 0.2, source: "user" } });
    expect(c.refund.history.map((h: { status: string }) => h.status)).toEqual(["unknown", "confirmed"]);
    const after = (await call(A, "GET", "/api/budgets")).json().items.find((x: { id: string }) => x.id === ids.budget);
    expect(Math.round((before.spent - after.spent) * 1e6) / 1e6).toBe(0.2);
    expect(after.refunded).toBeGreaterThanOrEqual(0.2);
    expect((await call(A, "POST", `/api/costs/${costId}/refund`, { decision: "refused" })).json()).toMatchObject({ error: "refund_final" });
    const ev = (await env.pool.query("select reason, actor from generation_events where request_id = $1 order by created_at desc limit 1", [gen])).rows[0];
    expect(ev).toMatchObject({ actor: "user" });
    expect(ev.reason).toContain("remboursement constaté");
  });

  it("« aucun remboursement » constaté : état final, rien n'est déduit", async () => {
    const g = await launch("[[charge:0.4]] [[polls:2]] [[poll_fail:provider_5xx]] non remboursée");
    await until(g, (r) => r.status === "failed" || r.status === "queued" && (r.attempt_count as number) >= 1);
    const c = await actualCost(g);
    const r = await call(A, "POST", `/api/costs/${c.id}/refund`, { decision: "refused" });
    expect(r.json().generation.costs.find((x: { id: string }) => x.id === c.id)).toMatchObject({ net: 0.4, refund: { status: "refused" } });
  });

  it("garde-fous de la base (écriture SQL directe) : au-dessus du coût, autre devise, après un état final, modification, suppression → refusés", async () => {
    const owner = (await env.pool.query("select owner_id, request_id, nature from cost_records where id = $1", [costId])).rows[0];
    const ins = (status: string, amount: string | null, currency = "EUR") => env.pool.query(
      "insert into refund_records (owner_id, request_id, cost_record_id, nature, status, amount, currency, source) values ($1,$2,$3,$4,$5,$6,$7,'user')",
      [owner.owner_id, owner.request_id, costId, owner.nature, status, amount, currency]);
    await expect(ins("confirmed", "0.1")).rejects.toThrow(/état final/);
    const g = await launch("[[charge:0.5]] [[polls:2]] [[poll_fail:provider_5xx]] garde-fous");
    await until(g, (r) => r.status === "failed" || r.status === "queued" && (r.attempt_count as number) >= 1);
    const c2 = (await actualCost(g)).id;
    const ins2 = (status: string, amount: string | null, currency = "EUR") => env.pool.query(
      "insert into refund_records (owner_id, request_id, cost_record_id, nature, status, amount, currency, source) values ($1,$2,$3,$4,$5,$6,$7,'user')",
      [owner.owner_id, g, c2, owner.nature, status, amount, currency]);
    await expect(ins2("confirmed", "0.6")).rejects.toThrow(/supérieur au coût/);
    await expect(ins2("confirmed", "0.1", "USD")).rejects.toThrow(/devise/);
    await expect(ins2("unknown", null)).rejects.toThrow(/déjà en attente/);
    await expect(ins2("confirmed", null)).rejects.toThrow(/refund_records_amount/);
    await expect(env.pool.query("update refund_records set amount = 0.01 where cost_record_id = $1", [costId])).rejects.toThrow(/ajout seul/);
    await expect(env.pool.query("delete from refund_records where cost_record_id = $1", [costId])).rejects.toThrow(/ajout seul/);
    // Un remboursement ne peut pas viser le coût d'un autre compte (clé étrangère composée).
    const other = (await env.pool.query("select id from users where id <> $1 limit 1", [owner.owner_id])).rows[0];
    await expect(env.pool.query(
      "insert into refund_records (owner_id, request_id, cost_record_id, nature, status, amount, currency, source) values ($1,$2,$3,$4,'unknown',null,'EUR','user')",
      [other.id, g, c2, owner.nature])).rejects.toThrow(/introuvable pour ce compte/);
  });

  it("annulations antérieures à cette phase (cancel_state vide) : toujours lisibles", async () => {
    const g = await launch("[[polls:50]] ancienne annulation");
    await env.pool.query("update generation_requests set status = 'cancelled', finished_at = now() where id = $1", [g]);
    expect(await detail(g)).toMatchObject({ status: "cancelled", cancelState: null });
  });
});
