/** Composants communs aux écrans de génération (même rendu sur le S26 et sur Chrome PC). */
import { useState } from "react";
import { useNavigate } from "react-router";
import { AlertTriangle, FlaskConical, Play } from "lucide-react";
import {
  COST_NATURE_LABELS, GENERATION_STATUS_LABELS, type BudgetCheck, type CostNature, type GenerationDetail, type GenerationStatus,
} from "@drama/shared";
import { ApiError, api, errorMessage } from "../lib/api";
import { ErrorText } from "./ui";

const STATUS_CLS: Record<GenerationStatus, string> = {
  queued: "bg-line text-muted", preparing: "bg-sky-500/20 text-sky-300", running: "bg-amber-500/20 text-amber-300",
  succeeded: "bg-emerald-500/20 text-emerald-300", failed: "bg-red-500/20 text-red-300", cancelled: "bg-line text-muted",
};
export function GenerationStatusBadge({ status }: { status: GenerationStatus }) {
  return <span data-testid="generation-status" className={`shrink-0 rounded-md px-2 py-1 text-xs font-semibold ${STATUS_CLS[status]}`}>{GENERATION_STATUS_LABELS[status]}</span>;
}
export function SimulatedBadge() {
  return <span className="inline-flex shrink-0 items-center gap-1 rounded-md bg-line px-2 py-1 text-xs font-semibold"><FlaskConical size={14} />SIMULÉ</span>;
}
export const formatMoney = (amount: number | null, nature: CostNature, currency = "EUR") =>
  amount === null ? "prix non communiqué" : `${amount.toLocaleString("fr-BE", { style: "currency", currency, minimumFractionDigits: 2, maximumFractionDigits: 4 })}${nature === "simulated" ? " (simulé)" : ""}`;

interface Estimate {
  simulated: boolean; nature: CostNature; estimate: { amount: number; currency: string; unit: string; quantity: number } | null;
  budgets: BudgetCheck[]; blocked: boolean; message: string | null; warnings: string[];
}

/** Lancer une génération depuis un aperçu complet : estimation, budgets, confirmation. Une clé par intention (pas de doublon). */
export function LaunchGeneration({ context }: { context: Record<string, unknown> }) {
  const navigate = useNavigate();
  const [est, setEst] = useState<Estimate | null>(null);
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [overBudget, setOverBudget] = useState<string | null>(null);

  const estimate = async () => {
    setError(null); setOverBudget(null); setBusy(true);
    try {
      setEst(await api.post<Estimate>("/api/generations/estimate", context));
      setKey(crypto.randomUUID()); // une clé pour CETTE intention de lancement : un double appui ne crée rien de plus
    } catch (e) { setError(errorMessage(e)); } finally { setBusy(false); }
  };
  const launch = async (confirmBudgetOverride = false) => {
    setError(null); setBusy(true);
    try {
      const r = await api.post<{ generation: GenerationDetail }>("/api/generations", { ...context, idempotencyKey: key, confirmBudgetOverride });
      navigate(`/production/${r.generation.id}`);
    } catch (e) {
      if (e instanceof ApiError && e.code === "budget_exceeded") setOverBudget(e.message);
      else setError(errorMessage(e));
    } finally { setBusy(false); }
  };

  if (!est) return (
    <>
      <button className="btn-primary w-full" disabled={busy} onClick={() => void estimate()}><Play size={20} />Lancer la génération…</button>
      <ErrorText error={error} />
    </>
  );
  return (
    <div className="space-y-3 rounded-xl border border-brand p-3" data-testid="launch-panel">
      <div className="flex items-center justify-between gap-2">
        <p className="font-semibold">Coût estimé : {formatMoney(est.estimate?.amount ?? null, est.nature, est.estimate?.currency)}</p>
        {est.simulated && <SimulatedBadge />}
      </div>
      {est.simulated
        ? <p className="text-sm text-muted">Fournisseur simulé : aucun appel externe, aucun crédit consommé, aucune dépense réelle.</p>
        : <p className="text-sm text-amber-200">Fournisseur réel : cette génération peut consommer des crédits ou être facturée.</p>}
      {est.budgets.map((b) => (
        <p key={b.budgetId} className={`text-sm ${b.exceeded ? "text-red-300" : "text-muted"}`}>
          Budget {b.scope === "user" ? "du compte" : b.scope === "project" ? `projet « ${b.targetName} »` : `épisode « ${b.targetName} »`} ({COST_NATURE_LABELS[b.nature].toLowerCase()}) :
          {" "}{b.currencyMismatch ? `devise différente (${est.estimate?.currency} ≠ ${b.currency}), confirmation requise` : `${b.projected === null ? "?" : b.projected.toFixed(2)} / ${b.limit.toFixed(2)} ${b.currency === "USD" ? "$" : "€"}`}
        </p>
      ))}
      {overBudget && (
        <p role="alert" className="flex gap-2 rounded-xl bg-red-500/15 p-3 text-sm text-red-300"><AlertTriangle size={18} className="shrink-0" />{overBudget}</p>
      )}
      <ErrorText error={error} />
      <div className="grid grid-cols-2 gap-2">
        <button className="btn-ghost" disabled={busy} onClick={() => { setEst(null); setOverBudget(null); }}>Annuler</button>
        {overBudget
          ? <button className="btn-primary" disabled={busy} onClick={() => void launch(true)}>Dépasser le budget</button>
          : <button className="btn-primary" disabled={busy} onClick={() => void launch(false)}><Play size={20} />Confirmer</button>}
      </div>
    </div>
  );
}
