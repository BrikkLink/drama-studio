/**
 * Budgets (phase 4.3).
 *  - Un budget a une NATURE : « real » ne compte que des coûts réels, « simulated » que des coûts simulés.
 *    Un coût simulé n'est donc JAMAIS compté comme une dépense réelle (et inversement).
 *  - Dépensé = coûts constatés (publiés, rapportés ou confirmés) de la période et de la portée.
 *  - Présumé = exécutions sans résultat exploitable (peut-être facturées) : séparé du dépensé, compté dans le plafond.
 *  - Engagé  = estimations des générations encore ouvertes (en attente, préparation, en cours).
 *  - Projeté = dépensé + engagé + coût estimé de la nouvelle demande.
 *  - Prix inconnu (non communiqué) sous un budget actif : jamais pris pour 0 → confirmation explicite requise.
 *  - Les lignes de budget sont verrouillées (FOR UPDATE) : deux demandes simultanées ne peuvent pas dépasser ensemble.
 *  - Phase 4.4 : un budget a une DEVISE. Seuls les coûts de cette devise sont additionnés (jamais de conversion inventée) ;
 *    une demande chiffrée dans une autre devise est traitée comme un prix inconnu → confirmation explicite.
 *  - Phase 4.4 : une demande en « résultat inconnu » non résolue reste ENGAGÉE (elle a peut-être été facturée).
 *  - Phase 4.5 bis : une annulation dont la tâche distante est encore OBSERVÉE (ou d'issue inconnue) reste engagée.
 *    Dépensé = coûts constatés − remboursements CONFIRMÉS. Un remboursement « inconnu » n'est jamais déduit :
 *    il est montré à part (refundPending) et le plafond compte le coût entier.
 */
import { sql, type Database } from "@drama/database";
import type { BudgetCheck, CostNature } from "@drama/shared";

type Tx = Parameters<Parameters<Database["transaction"]>[0]>[0];
const n = (v: unknown) => (v === null || v === undefined ? 0 : Number(v));
/** Demandes dont le coût est encore engagé : ouvertes, ou en « résultat inconnu » non résolu. */
export const OPEN = sql`(r.status in ('queued','preparing','running')
  or (r.status in ('failed','cancelled') and r.outcome_unknown and r.unknown_resolution is null)
  or (r.status = 'cancelled' and r.cancel_state = 'watching'))`;
/** Remboursement en attente de confirmation (état « inconnu », aucun état final). */
export const REFUND_PENDING = sql`exists (select 1 from refund_records f where f.cost_record_id = c.id and f.status = 'unknown')
  and not exists (select 1 from refund_records f where f.cost_record_id = c.id and f.status in ('confirmed','refused'))`;

export interface BudgetTarget { projectId: string | null; episodeId: string | null }

/** Budgets applicables à une demande, avec dépensé / engagé / projeté. À appeler dans une transaction. */
export async function evaluateBudgets(
  tx: Tx | Database, ownerId: string, target: BudgetTarget, nature: CostNature, requested: number | null,
  opts: { lock?: boolean; excludeRequestId?: string; currency?: string } = {},
): Promise<BudgetCheck[]> {
  const rows = (await tx.execute<{
    id: string; scope: BudgetCheck["scope"]; period: BudgetCheck["period"]; nature: CostNature; limit_amount: string;
    project_id: string | null; episode_id: string | null; target_name: string | null; currency: string;
  }>(sql`
    select b.id, b.scope, b.period, b.nature, b.limit_amount, b.project_id, b.episode_id, b.currency,
           coalesce(p.name, e.title) as target_name
    from budgets b left join projects p on p.id = b.project_id left join episodes e on e.id = b.episode_id
    where b.owner_id = ${ownerId} and b.archived_at is null and b.nature = ${nature}
      and (b.scope = 'user'
        or (b.scope = 'project' and b.project_id = ${target.projectId}::uuid)
        or (b.scope = 'episode' and b.episode_id = ${target.episodeId}::uuid))
    order by b.scope, b.created_at
    ${opts.lock ? sql`for update of b` : sql``}`)).rows;

  const out: BudgetCheck[] = [];
  for (const b of rows) {
    const periodStart = b.period === "month" ? sql`date_trunc('month', now() at time zone 'UTC') at time zone 'UTC'` : sql`'-infinity'::timestamptz`;
    const scopeCost = b.scope === "user" ? sql`true` : b.scope === "project" ? sql`c.project_id = ${b.project_id}::uuid` : sql`c.episode_id = ${b.episode_id}::uuid`;
    const scopeReq = b.scope === "user" ? sql`true` : b.scope === "project" ? sql`r.project_id = ${b.project_id}::uuid` : sql`r.episode_id = ${b.episode_id}::uuid`;
    const [agg] = (await tx.execute<{ spent: string | null; refunded: string | null; refund_pending: string | null; presumed: string | null; committed: string | null; unknown_open: number }>(sql`
      select
        (select sum(c.amount) from cost_records c
          where c.owner_id = ${ownerId} and c.type = 'actual' and c.source <> 'presumed' and c.nature = ${nature} and c.currency = ${b.currency} and c.created_at >= ${periodStart} and ${scopeCost}) as spent,
        (select sum(f.amount) from refund_records f join cost_records c on c.id = f.cost_record_id
          where f.owner_id = ${ownerId} and f.status = 'confirmed' and c.nature = ${nature} and c.currency = ${b.currency} and c.created_at >= ${periodStart} and ${scopeCost}) as refunded,
        (select sum(c.amount) from cost_records c
          where c.owner_id = ${ownerId} and c.type = 'actual' and c.nature = ${nature} and c.currency = ${b.currency} and c.created_at >= ${periodStart} and ${scopeCost} and ${REFUND_PENDING}) as refund_pending,
        (select sum(c.amount) from cost_records c
          where c.owner_id = ${ownerId} and c.type = 'actual' and c.source = 'presumed' and c.nature = ${nature} and c.currency = ${b.currency} and c.created_at >= ${periodStart} and ${scopeCost}) as presumed,
        (select sum(c.amount) from cost_records c join generation_requests r on r.id = c.request_id
          where c.owner_id = ${ownerId} and c.type = 'estimated' and c.nature = ${nature} and c.currency = ${b.currency} and ${OPEN}
            and r.created_at >= ${periodStart} and ${scopeReq} ${opts.excludeRequestId ? sql`and r.id <> ${opts.excludeRequestId}::uuid` : sql``}) as committed,
        (select count(*)::int from cost_records c join generation_requests r on r.id = c.request_id
          where c.owner_id = ${ownerId} and c.type = 'estimated' and c.nature = ${nature} and (c.amount is null or c.currency <> ${b.currency})
            and ${OPEN} and ${scopeReq}) as unknown_open`)).rows;
    // Seuls les remboursements CONFIRMÉS réduisent le dépensé.
    const refunded = n(agg?.refunded);
    const refundPending = n(agg?.refund_pending);
    const spent = Math.round((n(agg?.spent) - refunded) * 1e10) / 1e10;
    // Présumé (exécuté sans résultat, peut avoir été facturé) : affiché À PART, mais compté par prudence dans le plafond.
    const presumed = n(agg?.presumed);
    const committed = n(agg?.committed);
    const limit = Number(b.limit_amount);
    const currencyMismatch = requested !== null && (opts.currency ?? "EUR") !== b.currency;
    const unknownCost = requested === null || currencyMismatch;
    const projected = unknownCost ? null : Math.round((spent + presumed + committed + requested) * 1e10) / 1e10;
    out.push({
      budgetId: b.id, scope: b.scope, period: b.period, nature: b.nature, targetName: b.target_name,
      limit, spent, refunded, refundPending, presumed, committed, requested, projected, unknownCost, currency: b.currency, currencyMismatch,
      exceeded: unknownCost || (projected !== null && projected > limit + 1e-9),
    });
  }
  return out;
}

/** Message clair pour l'utilisateur. */
export function budgetMessage(checks: BudgetCheck[]): string {
  const bad = checks.filter((c) => c.exceeded);
  return bad.map((c) => {
    const where = c.scope === "user" ? "du compte" : c.scope === "project" ? `du projet « ${c.targetName ?? "?"} »` : `de l'épisode « ${c.targetName ?? "?"} »`;
    const kind = c.nature === "simulated" ? " (simulé)" : "";
    const cur = c.currency === "USD" ? "$" : "€";
    if (c.currencyMismatch) return `Coût exprimé dans une autre devise que le budget ${where}${kind} (${c.currency}) : aucune conversion n'est inventée, confirmation requise`;
    return c.unknownCost
      ? `Prix non communiqué par le fournisseur : impossible de vérifier le budget ${where}${kind} (plafond ${c.limit.toFixed(2)} ${cur})`
      : `Budget ${where}${kind} dépassé : ${c.projected!.toFixed(2)} ${cur} prévus pour un plafond de ${c.limit.toFixed(2)} ${cur}`;
  }).join(" · ");
}
