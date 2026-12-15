import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useParams } from "react-router";
import { AlertTriangle, ArrowLeft, Ban, Download, RotateCcw } from "lucide-react";
import {
  CANCEL_STATE_LABELS, GENERATION_STATUSES, GENERATION_STATUS_LABELS, TERMINAL_STATUSES,
  type GenerationCostInfo, type GenerationDetail, type GenerationInfo, type GenerationStatus,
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
      <Link to="/production/media" className="btn-ghost mb-4 min-h-12 w-full sm:w-auto">Worker média : contrôler, découper, poser les voix, assembler, exporter</Link>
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
                {g.outcomeUnknown && !g.unknownResolution && <UnknownBadge />}
                {g.cancelState === "watching" && <span className="shrink-0 rounded-md bg-amber-500/20 px-2 py-1 text-xs font-semibold text-amber-200">Annulée · observée</span>}
                <span>{g.adapterId}/{g.modelId}</span>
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
    // Rafraîchi aussi pendant l'observation d'une tâche distante après annulation.
    refetchInterval: (s) => (s.state.data && (isOpen(s.state.data.generation.status) || s.state.data.generation.cancelState === "watching") ? 2000 : false),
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

  const resolve = useMutation({
    mutationFn: (body: Record<string, unknown>) => api.post<{ generation: GenerationDetail }>(`/api/generations/${id}/resolve-unknown`, body),
    onMutate: () => { setError(null); setOverBudget(null); },
    onSuccess: refresh,
    onError: (e) => (e instanceof ApiError && e.code === "budget_exceeded" ? setOverBudget(e.message) : setError(errorMessage(e))),
  });

  if (q.isError) return <><BackLink /><ErrorText error={errorMessage(q.error)} /></>;
  const g = q.data?.generation;
  if (!g) return <BackLink />;
  const actuals = g.costs.filter((c) => c.type === "actual");
  const unresolved = g.outcomeUnknown && !g.unknownResolution;
  const cancelled = g.status === "cancelled";

  return (
    <>
      <BackLink />
      <PageHeader title={g.templateName ?? "Génération"} subtitle={`${g.modelId} · créée le ${when(g.createdAt)}`} />
      <div className="grid items-start gap-3 lg:grid-cols-2">
        <section className="card space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            <GenerationStatusBadge status={g.status} />
            {g.simulated && <SimulatedBadge />}
            {unresolved && <UnknownBadge />}
            {g.cancelRequested && isOpen(g.status) && <span className="text-sm text-amber-300">Annulation demandée…</span>}
          </div>
          {g.simulated && <p className="text-sm text-muted">Fournisseur simulé : aucun appel externe, aucun crédit consommé.</p>}
          <dl className="grid grid-cols-2 gap-2 text-sm">
            <dt className="text-muted">Tentatives</dt><dd>{g.attemptCount} / {g.maxAttempts}</dd>
            {g.voice && <><dt className="text-muted">Voix</dt><dd data-testid="voice-summary">version {g.voice.version} · {g.voice.voiceKey} · {g.voice.language}{g.voice.draft ? " · essai d'un brouillon" : ""}</dd></>}
            {g.video && <><dt className="text-muted">Vidéo</dt><dd data-testid="video-summary">{[g.video.aspect_ratio && g.referencesSent === 0 ? g.video.aspect_ratio : null, g.video.duration_sec ? `${g.video.duration_sec} s` : null, g.video.resolution,
              g.referencesSent > 0 ? "depuis une image de référence" : "depuis le texte"].filter(Boolean).join(" · ")}</dd></>}
            <dt className="text-muted">Coût estimé</dt><dd>{formatMoney(g.estimated.amount, g.estimated.nature, g.estimated.currency)}</dd>
            <dt className="text-muted">Coût constaté</dt>
            <dd data-testid="actual-cost">{actuals.length === 0 ? "—" : actuals.map((c, i) => (
              <span key={i} className="block">{formatMoney(c.amount, c.nature, c.currency)}{SOURCE_LABELS[c.source] ? ` · ${SOURCE_LABELS[c.source]}` : ""}{actuals.length > 1 && c.attemptNo ? ` (tentative ${c.attemptNo})` : ""}</span>
            ))}</dd>
            {actuals.some((c) => c.refund) && <><dt className="text-muted">Coût net</dt>
              <dd data-testid="net-cost">{formatMoney(Math.round(actuals.reduce((t, c) => t + (c.net ?? 0), 0) * 1e10) / 1e10, g.estimated.nature, actuals[0]!.currency)}</dd></>}
            {g.budgetOverride && <><dt className="text-muted">Budget</dt><dd className="text-amber-300">dépassement confirmé</dd></>}
          </dl>
          {cancelled && g.cancelState && (
            <p className={`flex gap-2 rounded-xl p-3 text-sm ${g.cancelState === "before_submit" || g.cancelState === "remote_cancelled" ? "bg-ink text-muted" : "bg-amber-500/10 text-amber-200"}`} data-testid="cancel-state">
              <Ban size={18} className="shrink-0" />{CANCEL_STATE_LABELS[g.cancelState]}</p>
          )}
          {unresolved && cancelled && (
            <div className="space-y-2 rounded-xl border border-amber-400/60 bg-amber-500/10 p-3" data-testid="unknown-outcome">
              <p className="flex gap-2 font-semibold text-amber-200"><AlertTriangle size={20} className="shrink-0" />Issue inconnue après l'annulation</p>
              <p className="text-sm">Le studio n'a pas pu savoir si le fournisseur a terminé la tâche (et l'a facturée). Vérifie dans ton compte chez lui, puis indique ce que tu as vu. Une génération annulée n'est jamais relancée d'ici.</p>
              <div className="grid gap-2 sm:grid-cols-2">
                <button className="btn-ghost" disabled={resolve.isPending} onClick={() => resolve.mutate({ decision: "not_executed" })}>Rien n'a tourné</button>
                <button className="btn-ghost" disabled={resolve.isPending} onClick={() => resolve.mutate({ decision: "executed" })}>Ça a tourné (facturé)</button>
              </div>
            </div>
          )}
          {unresolved && !cancelled && (
            <div className="space-y-2 rounded-xl border border-amber-400/60 bg-amber-500/10 p-3" data-testid="unknown-outcome">
              <p className="flex gap-2 font-semibold text-amber-200"><AlertTriangle size={20} className="shrink-0" />Résultat inconnu</p>
              <p className="text-sm">La réponse du fournisseur s'est perdue et il ne protège pas contre les doublons : la génération a peut-être eu lieu (et été facturée). Rien n'est relancé tout seul. Vérifie dans ton compte chez le fournisseur, puis choisis :</p>
              <div className="grid gap-2 sm:grid-cols-3">
                <button className="btn-ghost" disabled={resolve.isPending} onClick={() => resolve.mutate({ decision: "not_executed" })}>Rien n'a tourné</button>
                <button className="btn-ghost" disabled={resolve.isPending} onClick={() => resolve.mutate({ decision: "executed" })}>Ça a tourné (perdu)</button>
                <button className="btn-primary" disabled={resolve.isPending} onClick={() => {
                  if (confirm("Relancer peut créer un DOUBLON payant si la première génération a bien eu lieu. Le coût présumé de la première sera compté. Relancer quand même ?")) {
                    resolve.mutate({ decision: "resubmit", acknowledgeDuplicateRisk: true, ...(overBudget ? { confirmBudgetOverride: true } : {}) });
                  }
                }}>{overBudget ? "Relancer (dépasser le budget)" : "Relancer quand même"}</button>
              </div>
            </div>
          )}
          {g.unknownResolution && <p className="text-sm text-muted" data-testid="unknown-resolution">Résultat inconnu tranché : {RESOLUTION_LABELS[g.unknownResolution]}.</p>}
          {g.lastErrorMessage && g.status !== "succeeded" && !unresolved && (
            <p className="flex gap-2 rounded-xl bg-red-500/15 p-3 text-sm text-red-300"><AlertTriangle size={18} className="shrink-0" />{g.lastErrorMessage}</p>
          )}
          {overBudget && <p role="alert" className="rounded-xl bg-red-500/15 p-3 text-sm text-red-300">{overBudget}</p>}
          <ErrorText error={error} />
          <div className="grid grid-cols-2 gap-2">
            <button className="btn-ghost" disabled={!isOpen(g.status) || g.cancelRequested || cancel.isPending}
              onClick={() => { if (confirm("Annuler cette génération ? Si le fournisseur ne permet pas d'annuler, sa tâche peut quand même se terminer et être facturée : le studio continuera de la suivre pour te le dire.")) cancel.mutate(); }}><Ban size={20} />Annuler</button>
            {overBudget
              ? <button className="btn-primary" disabled={retry.isPending} onClick={() => retry.mutate(true)}>Dépasser le budget</button>
              : <button className="btn-primary" disabled={g.status !== "failed" || unresolved || retry.isPending} onClick={() => retry.mutate(false)}><RotateCcw size={20} />Relancer</button>}
          </div>
          {actuals.length > 0 && <Refunds costs={actuals} onDone={refresh} />}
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
                  <div className="flex items-center justify-between gap-2 px-3 py-2">
                    <Link to="/assets" className="text-sm text-muted">Enregistré dans l'Asset Vault (à valider)</Link>
                    <a href={src} download className="btn-ghost min-h-11 shrink-0 px-4 text-sm"><Download size={17} />Télécharger</a>
                  </div>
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
/**
 * Remboursements (phase 4.5 bis) : coût initial, remboursement (inconnu / confirmé / aucun), coût net.
 * Un remboursement n'est déduit QUE lorsque tu l'as constaté dans le relevé du fournisseur.
 */
function Refunds({ costs, onDone }: { costs: GenerationCostInfo[]; onDone: (r: { generation: GenerationDetail }) => void }) {
  const [open, setOpen] = useState<string | null>(null);
  const [amount, setAmount] = useState("");
  const [error, setError] = useState<string | null>(null);
  const declare = useMutation({
    mutationFn: ({ costId, body }: { costId: string; body: Record<string, unknown> }) => api.post<{ generation: GenerationDetail }>(`/api/costs/${costId}/refund`, body),
    onMutate: () => setError(null),
    onSuccess: (r) => { setOpen(null); setAmount(""); onDone(r); },
    onError: (e) => setError(errorMessage(e)),
  });
  const rows = costs.filter((c) => c.amount !== null && (c.refund || c.source === "reported" || c.source === "confirmed"));
  if (!rows.length) return null;
  return (
    <div className="space-y-2" data-testid="refunds">
      <h2 className="pt-2 font-semibold">Remboursements</h2>
      {rows.map((c) => {
        const st = c.refund?.status;
        return (
          <div key={c.id} className="space-y-2 rounded-xl border border-line p-3 text-sm" data-testid="refund-row">
            <p>Coût initial {formatMoney(c.amount, c.nature, c.currency)}{c.attemptNo ? ` · tentative ${c.attemptNo}` : ""}</p>
            <p data-testid="refund-status" className={st === "unknown" ? "text-amber-300" : "text-muted"}>
              {st === "unknown" ? "Remboursement inconnu : possible mais pas confirmé, rien n'est déduit"
                : st === "confirmed" ? `Remboursement confirmé : ${formatMoney(c.refund!.amount, c.nature, c.currency)}`
                : st === "refused" ? "Aucun remboursement (constaté)" : "Aucun remboursement attendu"}
            </p>
            <p className="font-semibold">Coût net {formatMoney(c.net, c.nature, c.currency)}</p>
            {(st === undefined || st === "unknown") && (open === c.id ? (
              <form className="grid gap-2" onSubmit={(e) => { e.preventDefault(); declare.mutate({ costId: c.id, body: { decision: "confirmed", amount: Number(amount.replace(",", ".")) } }); }}>
                <label className="grid gap-1">Montant remboursé, lu dans le relevé ({c.currency})
                  <input className="input" inputMode="decimal" required value={amount} onChange={(e) => setAmount(e.target.value)} aria-label="Montant remboursé" />
                </label>
                <div className="grid grid-cols-2 gap-2">
                  <button type="button" className="btn-ghost" onClick={() => setOpen(null)}>Fermer</button>
                  <button className="btn-primary" disabled={declare.isPending}>Enregistrer</button>
                </div>
              </form>
            ) : (
              <div className="grid grid-cols-2 gap-2">
                <button className="btn-ghost" onClick={() => { setOpen(c.id); setAmount(""); }}>Remboursement constaté…</button>
                <button className="btn-ghost" disabled={declare.isPending} onClick={() => { if (confirm("Confirmer qu'aucun remboursement n'apparaît dans le relevé ? Ce choix est définitif.")) declare.mutate({ costId: c.id, body: { decision: "refused" } }); }}>Aucun remboursement</button>
              </div>
            ))}
          </div>
        );
      })}
      <ErrorText error={error} />
    </div>
  );
}

const SOURCE_LABELS: Record<string, string> = { presumed: "présumé (exécutée sans résultat)", confirmed: "confirmé par toi", unknown: "" };
const RESOLUTION_LABELS = { not_executed: "rien n'a tourné (aucun coût)", executed: "a tourné sans résultat (coût confirmé)", resubmitted: "relancée malgré le risque de doublon" } as const;
const UnknownBadge = () => <span className="shrink-0 rounded-md bg-amber-500/20 px-2 py-1 text-xs font-semibold text-amber-200">Résultat inconnu</span>;
const ATTEMPT_LABELS = { submitting: "envoi", running: "en cours", succeeded: "réussie", failed: "échouée", abandoned: "abandonnée" } as const;
const BackLink = () => <Link to="/production" className="mb-3 inline-flex min-h-12 items-center gap-2 text-muted"><ArrowLeft size={20} />Production Room</Link>;
