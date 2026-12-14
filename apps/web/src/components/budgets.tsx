/** Budgets et résumé des coûts (Réglages). Réel et simulé sont toujours affichés séparément, jamais additionnés. */
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Archive, Pencil, Plus, Wallet } from "lucide-react";
import {
  BUDGET_PERIOD_LABELS, BUDGET_SCOPE_LABELS, COST_NATURE_LABELS, type BudgetPeriod, type BudgetScope, type CostNature, type CostSummary,
} from "@drama/shared";
import { api, errorMessage } from "../lib/api";
import { ErrorText, Sheet } from "./ui";
import { SimulatedBadge, formatMoney } from "./generation";

interface BudgetView {
  id: string; scope: BudgetScope; projectId: string | null; episodeId: string | null; period: BudgetPeriod; nature: CostNature;
  limitAmount: number; currency: string; targetName: string | null; spent: number; refunded: number; refundPending: number; presumed: number; committed: number;
}
type Named = { id: string; name: string };

export function CostsAndBudgets() {
  const qc = useQueryClient();
  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState<BudgetView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const costs = useQuery({ queryKey: ["costs"], queryFn: () => api.get<{ items: CostSummary[] }>("/api/costs/summary") });
  const budgets = useQuery({ queryKey: ["budgets"], queryFn: () => api.get<{ items: BudgetView[] }>("/api/budgets") });
  const done = () => { void qc.invalidateQueries({ queryKey: ["budgets"] }); setCreating(false); setEditing(null); };
  const archive = useMutation({
    mutationFn: (id: string) => api.post(`/api/budgets/${id}/archive`), onSuccess: done, onError: (e) => setError(errorMessage(e)),
  });

  return (
    <>
      <section className="card space-y-3" data-testid="cost-summary">
        <h2 className="flex items-center gap-2 font-semibold"><Wallet size={20} className="text-brand-2" />Coûts des générations</h2>
        <div className="grid gap-2 sm:grid-cols-2">
          {costs.data?.items.map((c) => (
            <div key={`${c.nature}-${c.currency}`} className="rounded-xl border border-line p-3">
              <div className="flex items-center justify-between gap-2">
                <p className="font-medium">{c.nature === "real" ? "Dépenses réelles" : "Simulations"} · {c.currency}</p>
                {c.nature === "simulated" && <SimulatedBadge />}
              </div>
              <p className="text-2xl font-bold" data-testid="cost-net">{formatMoney(c.net, c.nature, c.currency)}</p>
              {(c.refunded > 0 || c.refundPending > 0) && (
                <p className="text-sm text-muted" data-testid="cost-refunds">Coût initial {formatMoney(c.actual, c.nature, c.currency)}
                  {c.refunded > 0 ? ` − remboursé (confirmé) ${formatMoney(c.refunded, c.nature, c.currency)}` : ""}</p>
              )}
              {c.refundPending > 0 && <p className="text-sm text-amber-300" data-testid="refund-pending">Remboursement inconnu (non déduit) sur {formatMoney(c.refundPending, c.nature, c.currency)} de coûts</p>}
              <p className="text-sm text-muted">Engagé (en cours) : {formatMoney(c.estimatedOpen, c.nature, c.currency)}</p>
              {c.presumed > 0 && <p className="text-sm text-amber-300" data-testid="presumed">+ présumé, à part (exécuté sans résultat) : {formatMoney(c.presumed, c.nature, c.currency)}</p>}
              {c.unresolvedUnknown > 0 && <p className="text-sm text-amber-300">{c.unresolvedUnknown} « résultat inconnu » à trancher (coût engagé)</p>}
              {c.unknownCount > 0 && <p className="text-sm text-amber-300">{c.unknownCount} coût(s) non communiqué(s) par le fournisseur</p>}
              {c.nature === "simulated" && <p className="text-xs text-muted">Aucune somme n'a été dépensée.</p>}
            </div>
          ))}
        </div>
      </section>

      <section className="card space-y-3">
        <h2 className="font-semibold">Budgets</h2>
        <p className="text-sm text-muted">Une génération qui dépasserait un plafond est bloquée, sauf confirmation explicite. Un budget simulé ne compte que les simulations ; un budget réel, que les vraies dépenses.</p>
        <ul className="space-y-2" data-testid="budget-list">
          {budgets.data?.items.map((b) => {
            const used = b.spent + b.presumed + b.committed;
            const pct = Math.min(100, Math.round((used / b.limitAmount) * 100));
            return (
              <li key={b.id} className="rounded-xl border border-line p-3">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <p className="font-medium">{b.scope === "user" ? "Tout le compte" : `${BUDGET_SCOPE_LABELS[b.scope]} « ${b.targetName ?? "?"} »`}</p>
                    <p className="text-xs text-muted">{BUDGET_PERIOD_LABELS[b.period]} · {COST_NATURE_LABELS[b.nature]} · {b.currency}</p>
                  </div>
                  <div className="flex shrink-0 gap-1">
                    <button aria-label="Modifier le plafond" className="rounded-lg p-3 text-muted hover:text-cream" onClick={() => setEditing(b)}><Pencil size={20} /></button>
                    <button aria-label="Archiver le budget" className="rounded-lg p-3 text-muted hover:text-red-300"
                      onClick={() => { if (confirm("Archiver ce budget ? Il ne bloquera plus rien (l'historique des coûts est conservé).")) archive.mutate(b.id); }}><Archive size={20} /></button>
                  </div>
                </div>
                <div className="mt-2 h-3 overflow-hidden rounded-full bg-line" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}>
                  <div className={`h-full ${pct >= 100 ? "bg-red-400" : "bg-brand"}`} style={{ width: `${pct}%` }} />
                </div>
                <p className="mt-1 text-sm">{used.toFixed(2)} / {b.limitAmount.toFixed(2)} {b.currency === "USD" ? "$" : "€"} <span className="text-muted">(dépensé {b.spent.toFixed(2)}{b.refunded > 0 ? ` après ${b.refunded.toFixed(2)} remboursés` : ""}{b.presumed > 0 ? ` · présumé ${b.presumed.toFixed(2)}` : ""} · engagé {b.committed.toFixed(2)}{b.refundPending > 0 ? ` · remboursement inconnu ${b.refundPending.toFixed(2)}, non déduit` : ""})</span></p>
              </li>
            );
          })}
        </ul>
        {budgets.data?.items.length === 0 && <p className="text-sm">Aucun budget.</p>}
        <ErrorText error={error} />
        <button className="btn-ghost w-full" onClick={() => setCreating(true)}><Plus size={20} />Ajouter un budget</button>
      </section>
      {creating && <BudgetSheet onClose={() => setCreating(false)} onDone={done} />}
      {editing && <BudgetSheet budget={editing} onClose={() => setEditing(null)} onDone={done} />}
    </>
  );
}

function BudgetSheet({ budget, onClose, onDone }: { budget?: BudgetView; onClose: () => void; onDone: () => void }) {
  const [scope, setScope] = useState<BudgetScope>("user");
  const [projectId, setProjectId] = useState("");
  const [episodeId, setEpisodeId] = useState("");
  const [error, setError] = useState<string | null>(null);
  const projects = useQuery({ queryKey: ["projects"], enabled: !budget, queryFn: () => api.get<{ items: Named[] }>("/api/projects") });
  const project = useQuery({ queryKey: ["project", projectId], enabled: !budget && Boolean(projectId) && scope === "episode",
    queryFn: () => api.get<{ seasons: Array<{ number: number; episodes: Array<{ id: string; number: number; title: string }> }> }>(`/api/projects/${projectId}`) });
  const save = useMutation({
    mutationFn: (f: FormData) => {
      const limitAmount = String(f.get("limit") ?? "").replace(",", ".");
      if (budget) return api.patch(`/api/budgets/${budget.id}`, { limitAmount });
      return api.post("/api/budgets", {
        scope, period: f.get("period"), nature: f.get("nature"), currency: f.get("currency"), limitAmount,
        projectId: scope === "project" ? projectId : undefined, episodeId: scope === "episode" ? episodeId : undefined,
      });
    },
    onMutate: () => setError(null), onSuccess: onDone, onError: (e) => setError(errorMessage(e)),
  });
  const episodes = project.data?.seasons.flatMap((s) => s.episodes.map((e) => ({ id: e.id, name: `S${s.number} · É${e.number} — ${e.title}` })));

  return (
    <Sheet title={budget ? "Modifier le plafond" : "Nouveau budget"} onClose={onClose}>
      <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); save.mutate(new FormData(e.currentTarget)); }}>
        {!budget && (
          <>
            <div>
              <label className="label" htmlFor="b-scope">Portée</label>
              <select id="b-scope" className="input" value={scope} onChange={(e) => setScope(e.target.value as BudgetScope)}>
                {(Object.keys(BUDGET_SCOPE_LABELS) as BudgetScope[]).map((s) => <option key={s} value={s}>{BUDGET_SCOPE_LABELS[s]}</option>)}
              </select>
            </div>
            {scope !== "user" && (
              <div>
                <label className="label" htmlFor="b-project">Projet</label>
                <select id="b-project" className="input" required value={projectId} onChange={(e) => { setProjectId(e.target.value); setEpisodeId(""); }}>
                  <option value="">— Choisir —</option>
                  {projects.data?.items.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                </select>
              </div>
            )}
            {scope === "episode" && (
              <div>
                <label className="label" htmlFor="b-episode">Épisode</label>
                <select id="b-episode" className="input" required value={episodeId} disabled={!projectId} onChange={(e) => setEpisodeId(e.target.value)}>
                  <option value="">— Choisir —</option>
                  {episodes?.map((e) => <option key={e.id} value={e.id}>{e.name}</option>)}
                </select>
              </div>
            )}
            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <label className="label" htmlFor="b-period">Période</label>
                <select id="b-period" name="period" className="input" defaultValue="month">
                  {(Object.keys(BUDGET_PERIOD_LABELS) as BudgetPeriod[]).map((p) => <option key={p} value={p}>{BUDGET_PERIOD_LABELS[p]}</option>)}
                </select>
              </div>
              <div>
                <label className="label" htmlFor="b-nature">Nature</label>
                <select id="b-nature" name="nature" className="input" defaultValue="real">
                  <option value="real">Réel (vraies dépenses)</option>
                  <option value="simulated">Simulé (essais, aucune dépense)</option>
                </select>
              </div>
            </div>
          </>
        )}
        {!budget && (
          <div>
            <label className="label" htmlFor="b-currency">Devise</label>
            <select id="b-currency" name="currency" className="input" defaultValue="EUR">
              <option value="EUR">Euro (€)</option>
              <option value="USD">Dollar ($) — tarifs publiés en dollars</option>
            </select>
            <p className="mt-1 text-xs text-muted">Seuls les coûts dans cette devise sont comptés : aucune conversion n'est inventée.</p>
          </div>
        )}
        <div>
          <label className="label" htmlFor="b-limit">Plafond ({budget?.currency === "USD" ? "$" : budget ? "€" : "€ ou $"})</label>
          <input id="b-limit" name="limit" className="input" inputMode="decimal" required pattern="\d{1,8}([.,]\d{1,6})?" defaultValue={budget?.limitAmount ?? ""} />
        </div>
        <ErrorText error={error} />
        <button className="btn-primary w-full" disabled={save.isPending}>Enregistrer</button>
      </form>
    </Sheet>
  );
}
