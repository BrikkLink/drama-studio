import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useParams } from "react-router";
import { AlertTriangle, ArrowLeft, Ban, RotateCcw } from "lucide-react";
import {
  GENERATION_STATUSES, GENERATION_STATUS_LABELS, TERMINAL_STATUSES, type GenerationDetail, type GenerationInfo, type GenerationStatus,
} from "@drama/shared";
import { ApiError, api, errorMessage, fileUrl } from "../lib/api";
import { PageHeader } from "../components/PageHeader";
import { ErrorText } from "../components/ui";
import { GenerationStatusBadge, SimulatedBadge, formatMoney } from "../components/generation";

const isOpen = (s: GenerationStatus) => !TERMINAL_STATUSES.includes(s);
const when = (iso: string) => new Date(iso).toLocaleString("fr-BE", { dateStyle: "short", timeStyle: "medium" });

/** Production Room : file des générations. Rafraîchie toutes les 3 s tant qu'une tâche est ouverte. */
export function ProductionPage() {
  const [status, setStatus] = useState<GenerationStatus | "">("");
  const list = useQuery({
    queryKey: ["generations", status],
    queryFn: () => api.get<{ items: GenerationInfo[] }>(`/api/generations${status ? `?status=${status}` : ""}`),
    refetchInterval: (q) => (q.state.data?.items.some((g) => isOpen(g.status)) ? 3000 : false),
  });
  return (
    <>
      <PageHeader title="Production Room" subtitle="Les générations lancées, leur état et leur coût." />
      <div className="mb-3">
        <label className="label" htmlFor="gen-filter">Filtrer par état</label>
        <select id="gen-filter" className="input" value={status} onChange={(e) => setStatus(e.target.value as GenerationStatus | "")}>
          <option value="">Tous les états</option>
          {GENERATION_STATUSES.map((s) => <option key={s} value={s}>{GENERATION_STATUS_LABELS[s]}</option>)}
        </select>
      </div>
      {list.isError && <ErrorText error={errorMessage(list.error)} />}
      {list.data?.items.length === 0 && (
        <p className="card text-muted">Aucune génération. Lance-en une depuis l'Aperçu d'un prompt (Prompt Factory).</p>
      )}
      <ul className="grid gap-3 lg:grid-cols-2" data-testid="generation-list">
        {list.data?.items.map((g) => (
          <li key={g.id}>
            <Link to={`/production/${g.id}`} className="card flex h-full flex-col gap-2 hover:border-brand">
              <div className="flex items-start justify-between gap-2">
                <p className="font-semibold">{g.templateName ?? "Prompt supprimé"}{g.templateVersion ? ` · v${g.templateVersion}` : ""}</p>
                <GenerationStatusBadge status={g.status} />
              </div>
              <p className="line-clamp-2 text-sm text-muted">{g.prompt}</p>
              <div className="mt-auto flex flex-wrap items-center gap-2 text-sm text-muted">
                {g.simulated && <SimulatedBadge />}
                <span>{g.modelId}</span>
                <span>· {formatMoney(g.estimated.amount, g.estimated.nature, g.estimated.currency)}</span>
                <span>· {when(g.createdAt)}</span>
              </div>
            </Link>
          </li>
        ))}
      </ul>
    </>
  );
}

export function GenerationPage() {
  const { id = "" } = useParams();
  const qc = useQueryClient();
  const [error, setError] = useState<string | null>(null);
  const [overBudget, setOverBudget] = useState<string | null>(null);
  const q = useQuery({
    queryKey: ["generation", id],
    queryFn: () => api.get<{ generation: GenerationDetail }>(`/api/generations/${id}`),
    refetchInterval: (s) => (s.state.data && isOpen(s.state.data.generation.status) ? 2000 : false),
  });
  const refresh = (r: { generation: GenerationDetail }) => {
    qc.setQueryData(["generation", id], r);
    void qc.invalidateQueries({ queryKey: ["generations"] });
  };
  const cancel = useMutation({
    mutationFn: () => api.post<{ generation: GenerationDetail }>(`/api/generations/${id}/cancel`),
    onMutate: () => setError(null), onSuccess: refresh, onError: (e) => setError(errorMessage(e)),
  });
  const retry = useMutation({
    mutationFn: (confirmBudgetOverride: boolean) => api.post<{ generation: GenerationDetail }>(`/api/generations/${id}/retry`, { confirmBudgetOverride }),
    onMutate: () => { setError(null); setOverBudget(null); },
    onSuccess: refresh,
    onError: (e) => (e instanceof ApiError && e.code === "budget_exceeded" ? setOverBudget(e.message) : setError(errorMessage(e))),
  });

  if (q.isError) return <><BackLink /><ErrorText error={errorMessage(q.error)} /></>;
  const g = q.data?.generation;
  if (!g) return <BackLink />;
  const actual = g.costs.find((c) => c.type === "actual");

  return (
    <>
      <BackLink />
      <PageHeader title={g.templateName ?? "Génération"} subtitle={`${g.modelId} · créée le ${when(g.createdAt)}`} />
      <div className="grid items-start gap-3 lg:grid-cols-2">
        <section className="card space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            <GenerationStatusBadge status={g.status} />
            {g.simulated && <SimulatedBadge />}
            {g.cancelRequested && isOpen(g.status) && <span className="text-sm text-amber-300">Annulation demandée…</span>}
          </div>
          {g.simulated && <p className="text-sm text-muted">Fournisseur simulé : aucun appel externe, aucun crédit consommé.</p>}
          <dl className="grid grid-cols-2 gap-2 text-sm">
            <dt className="text-muted">Tentatives</dt><dd>{g.attemptCount} / {g.maxAttempts}</dd>
            <dt className="text-muted">Coût estimé</dt><dd>{formatMoney(g.estimated.amount, g.estimated.nature, g.estimated.currency)}</dd>
            <dt className="text-muted">Coût constaté</dt><dd data-testid="actual-cost">{actual ? formatMoney(actual.amount, actual.nature, actual.currency) : "—"}</dd>
            {g.budgetOverride && <><dt className="text-muted">Budget</dt><dd className="text-amber-300">dépassement confirmé</dd></>}
          </dl>
          {g.lastErrorMessage && g.status !== "succeeded" && (
            <p className="flex gap-2 rounded-xl bg-red-500/15 p-3 text-sm text-red-300"><AlertTriangle size={18} className="shrink-0" />{g.lastErrorMessage}</p>
          )}
          {overBudget && <p role="alert" className="rounded-xl bg-red-500/15 p-3 text-sm text-red-300">{overBudget}</p>}
          <ErrorText error={error} />
          <div className="grid grid-cols-2 gap-2">
            <button className="btn-ghost" disabled={!isOpen(g.status) || g.cancelRequested || cancel.isPending}
              onClick={() => { if (confirm("Annuler cette génération ?")) cancel.mutate(); }}><Ban size={20} />Annuler</button>
            {overBudget
              ? <button className="btn-primary" disabled={retry.isPending} onClick={() => retry.mutate(true)}>Dépasser le budget</button>
              : <button className="btn-primary" disabled={g.status !== "failed" || retry.isPending} onClick={() => retry.mutate(false)}><RotateCcw size={20} />Relancer</button>}
          </div>
          <h2 className="pt-2 font-semibold">Prompt envoyé</h2>
          <pre className="whitespace-pre-wrap break-words rounded-xl border border-line bg-ink p-3 font-mono text-sm">{g.prompt}</pre>
        </section>

        <div className="space-y-3">
          <section className="card space-y-3" aria-live="polite">
            <h2 className="font-semibold">Résultat</h2>
            {g.results.length === 0 && <p className="text-sm text-muted">{isOpen(g.status) ? "En cours de production…" : "Aucun résultat."}</p>}
            {g.results.map((r) => {
              const src = fileUrl(r.assetId, r.assetVersion);
              return (
                <div key={r.position} data-testid="generation-result" className="overflow-hidden rounded-xl border border-line">
                  {r.kind === "image" && <img src={src} alt={`Résultat ${r.position + 1}`} className="w-full" />}
                  {r.kind === "video" && <video src={src} controls playsInline className="w-full" />}
                  {r.kind === "audio" && <audio src={src} controls className="w-full" />}
                  <Link to="/assets" className="block px-3 py-2 text-sm text-muted">Enregistré dans l'Asset Vault (à valider)</Link>
                </div>
              );
            })}
          </section>
          <section className="card space-y-2">
            <h2 className="font-semibold">Historique</h2>
            <ol className="space-y-2 text-sm" data-testid="generation-events">
              {g.events.map((e, i) => (
                <li key={i} className="rounded-xl border border-line p-2">
                  <p><span className="text-muted">{e.fromStatus ? GENERATION_STATUS_LABELS[e.fromStatus] : "Création"} →</span> <strong>{GENERATION_STATUS_LABELS[e.toStatus]}</strong>
                    {e.attemptNo ? <span className="text-muted"> · tentative {e.attemptNo}</span> : null}</p>
                  <p className="text-xs text-muted">{when(e.at)} · {e.actor === "user" ? "toi" : e.actor === "system" ? "système" : "moteur"}{e.reason ? ` · ${e.reason}` : ""}</p>
                </li>
              ))}
            </ol>
          </section>
          {g.attempts.length > 0 && (
            <section className="card space-y-2">
              <h2 className="font-semibold">Tentatives</h2>
              <ul className="space-y-2 text-sm">
                {g.attempts.map((a) => (
                  <li key={a.attemptNo} className="rounded-xl border border-line p-2">
                    <p><strong>#{a.attemptNo}</strong> · {ATTEMPT_LABELS[a.status]}</p>
                    {a.errorMessage && <p className="text-red-300">{a.errorMessage}{a.retryable === false ? " (définitif)" : a.retryable ? " (temporaire)" : ""}</p>}
                  </li>
                ))}
              </ul>
            </section>
          )}
        </div>
      </div>
    </>
  );
}
const ATTEMPT_LABELS = { submitting: "envoi", running: "en cours", succeeded: "réussie", failed: "échouée", abandoned: "abandonnée" } as const;
const BackLink = () => <Link to="/production" className="mb-3 inline-flex min-h-12 items-center gap-2 text-muted"><ArrowLeft size={20} />Production Room</Link>;
