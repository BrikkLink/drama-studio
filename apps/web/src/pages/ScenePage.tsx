/**
 * Phase 4.10 — production d'une scène : plan présenté → confirmé → étapes par plan et par scène, chacune avec son
 * résultat à valider (vidéo / audio lus ici), refaire une étape, export final. Téléphone d'abord.
 */
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate, useParams } from "react-router";
import { ArrowLeft, Check, Download, Pause, Play, RotateCcw, Upload, X } from "lucide-react";
import { PRODUCTION_STATUS_LABELS, PRODUCTION_TASK_STATUS_LABELS, PROVIDED_KINDS, type ProductionTaskKind } from "@drama/shared";
import { api, errorMessage, fileUrl } from "../lib/api";
import { AssetPicker } from "../components/AssetPicker";
import { ErrorText } from "../components/ui";
import { CoherenceVerdict } from "../components/CoherencePanel";

type Res = { id: string; version: number; status: string; origin: string; note: string | null; asset: null | { id: string; version: number; durationMs: number | null; kind: string } };
interface Task { coherence: null | { status: string; verdict: "ok" | "drift" | null; scores: { palette: number; light: number; structure: number } | null; findings: string[] }; id: string; key: string; kind: ProductionTaskKind; label: string; shotId: string | null; status: keyof typeof PRODUCTION_TASK_STATUS_LABELS; stale: boolean; attempts: number; lastErrorMessage: string | null; active: Res | null; candidate: Res | null; history: Res[] }
interface Detail { production: { id: string; title: string; status: keyof typeof PRODUCTION_STATUS_LABELS; warnings: string[]; settings: { format: { aspect: string; resolution: number } } }; tasks: Task[]; cost: { estimated: number; note: string } }
interface Plan { shots: Array<{ id: string; title: string }>; tasks: Array<{ key: string; label: string }>; warnings: string[] }
const ORIGIN = { provided: "fourni", line_audio: "audio de la réplique", media_job: "worker média", lipsync_track: "piste labiale" } as Record<string, string>;
const tone = (s: Task["status"]) => ({ validated: "bg-emerald-500/20 text-emerald-100", awaiting_validation: "bg-brand/30 text-cream", needs_input: "bg-amber-400/20 text-amber-100", failed: "bg-red-500/25 text-red-100", running: "bg-sky-600/30 text-sky-100", queued: "bg-sky-600/20 text-sky-100" } as Record<string, string>)[s] ?? "bg-line text-muted";

export function ScenePage() {
  const { id = "" } = useParams();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [error, setError] = useState<string | null>(null);
  const list = useQuery({ queryKey: ["productions", id], queryFn: () => api.get<{ items: Array<{ id: string; status: string; title: string }> }>(`/api/scenes/${id}/productions`) });
  const current = list.data?.items.find((p) => p.status !== "canceled") ?? null;
  const plan = useQuery({ queryKey: ["production-plan", id], queryFn: () => api.get<Plan>(`/api/scenes/${id}/production-plan`), enabled: list.isSuccess && !current });
  const detail = useQuery({
    queryKey: ["production", current?.id], enabled: !!current, queryFn: () => api.get<Detail>(`/api/productions/${current!.id}`),
    refetchInterval: (q) => (q.state.data?.production.status === "running" && q.state.data.tasks.some((t) => ["queued", "running", "blocked"].includes(t.status) || (t.status === "awaiting_validation" && t.kind === "video" && (!t.coherence || ["pending", "running"].includes(t.coherence.status)))) ? 1500 : false),
  });
  const run = async (fn: () => Promise<unknown>) => {
    setError(null);
    try { await fn(); await qc.invalidateQueries({ queryKey: ["productions", id] }); await qc.invalidateQueries({ queryKey: ["production"] }); } catch (e) { setError(errorMessage(e)); }
  };
  const d = detail.data;
  const shotIds = d ? [...new Set(d.tasks.map((t) => t.shotId).filter(Boolean) as string[])] : [];

  return (
    <>
      <button onClick={() => navigate(-1)} className="mb-3 inline-flex min-h-11 items-center gap-2 text-muted"><ArrowLeft size={20} />Retour</button>
      <h1 className="text-2xl font-bold">Production de la scène</h1>
      <div className="my-3"><ErrorText error={error} /></div>

      {!current && plan.data && (
        <section className="card space-y-3" aria-labelledby="plan-title">
          <h2 id="plan-title" className="text-lg font-semibold">Plan de production ({plan.data.tasks.length} étapes, {plan.data.shots.length} plan{plan.data.shots.length > 1 ? "s" : ""})</h2>
          <ol className="list-decimal space-y-1 pl-6 text-sm">{plan.data.tasks.map((t) => <li key={t.key}>{t.label}</li>)}</ol>
          {plan.data.warnings.map((w, i) => <p key={i} className="rounded-lg bg-amber-400/10 p-2 text-sm text-amber-100">{w}</p>)}
          <p className="text-sm text-muted">Coût estimé : <b>0 €</b>. Traitements locaux (FFmpeg) ; les vidéos des plans sont fournies par toi depuis l'Asset Vault (la génération automatique viendra au jalon « premier plan réel », sur ton accord).</p>
          <p className="text-sm text-muted">Format de sortie : vertical 9:16, 1080 × 1920, sous-titres incrustés tirés des dialogues.</p>
          <button className="btn-primary min-h-12 w-full" disabled={!plan.data.shots.length} onClick={() => void run(async () => {
            const r = await api.post<Detail>(`/api/scenes/${id}/productions`, {});
            await api.post(`/api/productions/${r.production.id}/confirm`);
          })}><Check size={20} />Confirmer et lancer la production</button>
        </section>
      )}

      {d && (
        <>
          <div className="mb-4 flex flex-wrap items-center gap-2">
            <span className="rounded-md bg-line px-2 py-1 text-sm" data-testid="production-status">{PRODUCTION_STATUS_LABELS[d.production.status]}</span>
            <span className="text-sm text-muted">{d.tasks.filter((t) => t.status === "validated" && !t.stale).length} / {d.tasks.length} étapes validées · coût {d.cost.estimated} €</span>
            {d.production.status === "running" && <button className="btn-ghost min-h-11 text-sm" onClick={() => void run(() => api.post(`/api/productions/${d.production.id}/pause`))}><Pause size={18} />Pause</button>}
            {d.production.status === "paused" && <button className="btn-ghost min-h-11 text-sm" onClick={() => void run(() => api.post(`/api/productions/${d.production.id}/resume`))}><Play size={18} />Reprendre</button>}
            {d.tasks.some((t) => (t.kind === "mix" || t.kind === "video") && t.active) && <button className="btn-ghost min-h-11 text-sm" onClick={() => void run(async () => { const r = await api.post<{ timeline: { id: string } }>(`/api/productions/${d.production.id}/timeline`); navigate(`/timelines/${r.timeline.id}`); })}>Ouvrir dans Final Cut</button>}
            {["running", "paused"].includes(d.production.status) && <button className="btn-ghost min-h-11 text-sm" onClick={() => { if (window.confirm("Annuler cette production ? Les fichiers déjà produits restent dans l'Asset Vault.")) void run(() => api.post(`/api/productions/${d.production.id}/cancel`)); }}><X size={18} />Annuler</button>}
          </div>
          {shotIds.map((sid, i) => (
            <section key={sid} className="card mb-4 space-y-2" aria-label={`Plan ${i + 1}`}>
              <h2 className="text-lg font-semibold">Plan {i + 1}</h2>
              {d.tasks.filter((t) => t.shotId === sid).map((t) => <TaskRow key={t.id} t={t} run={run} />)}
            </section>
          ))}
          <section className="card mb-4 space-y-2" aria-label="Scène">
            <h2 className="text-lg font-semibold">Scène</h2>
            {d.tasks.filter((t) => !t.shotId).map((t) => <TaskRow key={t.id} t={t} run={run} />)}
          </section>
        </>
      )}
    </>
  );
}

function TaskRow({ t, run }: { t: Task; run: (fn: () => Promise<unknown>) => Promise<void> }) {
  const [picking, setPicking] = useState(false);
  const provided = PROVIDED_KINDS.includes(t.kind);
  const show = t.candidate ?? t.active;
  return (
    <div className="rounded-xl border border-line p-3 text-sm" data-testid="task" data-key={t.key}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="font-medium">{t.label}</p>
        <span className={`rounded-md px-2 py-1 text-xs ${tone(t.status)}`}>{PRODUCTION_TASK_STATUS_LABELS[t.status]}{t.stale ? " · à refaire" : ""}</span>
      </div>
      {t.lastErrorMessage && t.status !== "validated" && <p className="mt-1 text-amber-200">{t.lastErrorMessage}</p>}
      {show?.asset && (
        <div className="mt-2">
          {show.asset.kind === "video"
            ? <video controls preload="metadata" className="max-h-72 w-full rounded-lg bg-black" src={fileUrl(show.asset.id, show.asset.version)} aria-label={`Résultat : ${t.label}`} />
            : <audio controls preload="metadata" className="w-full" src={fileUrl(show.asset.id, show.asset.version)} aria-label={`Résultat : ${t.label}`} />}
          <p className="mt-1 text-xs text-muted">{t.candidate ? "Nouveau résultat à valider" : "Résultat actif"} · v{show.version} · {ORIGIN[show.origin] ?? show.origin}{t.history.length > 1 ? ` · ${t.history.length - 1} version(s) précédente(s) conservée(s)` : ""}</p>
        </div>
      )}
      {!show?.asset && show && <p className="mt-1 text-xs text-muted">{show.note}</p>}
      {t.coherence && t.candidate && (t.coherence.verdict && t.coherence.scores
        ? <CoherenceVerdict r={{ verdict: t.coherence.verdict, scores: t.coherence.scores, findings: t.coherence.findings }} />
        : <p className="mt-1 text-xs text-muted">Contrôle de cohérence en cours…</p>)}
      <div className="mt-2 flex flex-wrap gap-2">
        {provided && ["needs_input", "awaiting_validation", "validated", "failed"].includes(t.status) && (
          <button className="btn-ghost min-h-11 text-sm" onClick={() => setPicking(true)}><Upload size={18} />{t.active || t.candidate ? "Remplacer" : t.kind === "video" ? "Fournir la vidéo" : "Fournir l'audio"}</button>
        )}
        {t.status === "awaiting_validation" && <button className="btn-primary min-h-11 text-sm" onClick={() => void run(() => api.post(`/api/production-tasks/${t.id}/validate`))}><Check size={18} />{t.kind === "render" ? "Valider l'export" : "Valider"}</button>}
        {t.status === "awaiting_validation" && <button className="btn-ghost min-h-11 text-sm" onClick={() => void run(() => api.post(`/api/production-tasks/${t.id}/reject`))}><X size={18} />Rejeter</button>}
        {!provided && t.kind !== "lipsync" && ["validated", "failed"].includes(t.status) && <button className="btn-ghost min-h-11 text-sm" onClick={() => void run(() => api.post(`/api/production-tasks/${t.id}/redo`))}><RotateCcw size={18} />Refaire</button>}
        {t.kind === "render" && t.status === "validated" && t.active?.asset && <a className="btn-primary min-h-11 text-sm" href={fileUrl(t.active.asset.id, t.active.asset.version)} download><Download size={18} />Télécharger la vidéo</a>}
      </div>
      {picking && <AssetPicker kind={t.kind === "video" ? "video" : "audio"} title={t.label} onClose={() => setPicking(false)}
        onPick={async (assetId) => { await run(() => api.post(`/api/production-tasks/${t.id}/provide`, { asset: { assetId } })); }} />}
    </div>
  );
}
