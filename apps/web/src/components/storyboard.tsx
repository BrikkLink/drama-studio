/**
 * Phase 4.7 — storyboard dans la page épisode : plans de chaque scène (cartes réordonnables), continuité, export JSON et PDF.
 */
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "react-router";
import { AlertTriangle, ArrowDown, ArrowUp, Clapperboard, Download, Lock, MessageSquareQuote } from "lucide-react";
import { SHOT_SIZE_LABELS, SHOT_STATUS_LABELS, type ContinuityWarning, type ShotInfo } from "@drama/shared";
import { api, errorMessage } from "../lib/api";
import { ErrorText, Sheet } from "./ui";

const sec = (ms: number) => `${(ms / 1000).toFixed(1).replace(".", ",")} s`;

export function ScenePlans({ sceneId }: { sceneId: string }) {
  const qc = useQueryClient();
  const nav = useNavigate();
  const [error, setError] = useState<string | null>(null);
  const { data } = useQuery({ queryKey: ["shots", sceneId], queryFn: () => api.get<{ shots: ShotInfo[] }>(`/api/scenes/${sceneId}/shots`) });
  const shots = data?.shots ?? [];
  const run = async (fn: () => Promise<unknown>) => {
    setError(null);
    try { await fn(); await qc.invalidateQueries({ queryKey: ["shots", sceneId] }); void qc.invalidateQueries({ queryKey: ["continuity"] }); } catch (e) { setError(errorMessage(e)); }
  };
  const move = (i: number, d: number) => {
    const ids = shots.map((s) => s.id); const j = i + d;
    if (j < 0 || j >= ids.length) return;
    [ids[i], ids[j]] = [ids[j]!, ids[i]!];
    void run(() => api.post(`/api/scenes/${sceneId}/shots/order`, { ids }));
  };
  return (
    <div className="space-y-2">
      <ErrorText error={error} />
      {shots.length > 0 && (
        <ol className="space-y-2">
          {shots.map((s, i) => {
            const lines = s.beats.filter((b) => b.kind === "line").length;
            return (
              <li key={s.id} className="flex items-stretch gap-1 rounded-xl bg-ink">
                <Link to={`/shots/${s.id}`} className="min-w-0 flex-1 rounded-xl p-3 hover:bg-panel">
                  <p className="font-medium">
                    <span className="text-muted">Plan {i + 1} · </span>{s.title}
                    {s.status === "locked" && <Lock size={16} className="ml-2 inline text-brand-2" aria-label="Verrouillé" />}
                  </p>
                  <p className="text-xs text-muted">
                    {SHOT_SIZE_LABELS[s.shotSize]} · {sec(s.durationMs)} · {s.characters.map((c) => c.name).join(", ") || "aucun personnage"}
                    {" · "}{s.beats.length} temps de jeu{lines ? <> · <MessageSquareQuote size={12} className="inline" /> {lines}</> : null}
                    {s.status !== "locked" ? ` · ${SHOT_STATUS_LABELS[s.status]}` : ""}
                  </p>
                </Link>
                <div className="flex flex-col">
                  <button aria-label={`Monter le plan ${s.title}`} disabled={i === 0} onClick={() => move(i, -1)} className="flex min-h-11 min-w-11 items-center justify-center text-muted disabled:opacity-30"><ArrowUp size={20} /></button>
                  <button aria-label={`Descendre le plan ${s.title}`} disabled={i === shots.length - 1} onClick={() => move(i, 1)} className="flex min-h-11 min-w-11 items-center justify-center text-muted disabled:opacity-30"><ArrowDown size={20} /></button>
                </div>
              </li>
            );
          })}
        </ol>
      )}
      <button className="btn-ghost min-h-11 w-full text-sm" onClick={async () => {
        const title = window.prompt("Titre du plan", `Plan ${shots.length + 1}`);
        if (!title?.trim()) return;
        setError(null);
        try {
          const r = await api.post<{ shot: ShotInfo }>(`/api/scenes/${sceneId}/shots`, { title: title.trim() });
          await qc.invalidateQueries({ queryKey: ["shots", sceneId] });
          nav(`/shots/${r.shot.id}`);
        } catch (e) { setError(errorMessage(e)); }
      }}><Clapperboard size={18} />Nouveau plan{shots.length ? " (reprend la continuité du précédent)" : ""}</button>
    </div>
  );
}

export function EpisodeStoryboardTools({ episodeId }: { episodeId: string }) {
  const [open, setOpen] = useState(false);
  const { data } = useQuery({ queryKey: ["continuity", episodeId], queryFn: () => api.get<{ shots: number; warnings: ContinuityWarning[] }>(`/api/episodes/${episodeId}/continuity`) });
  const serious = data?.warnings.filter((w) => w.level !== "info").length ?? 0;
  return (
    <div className="mb-4 grid grid-cols-2 gap-2">
      <button className={`btn-ghost min-h-12 ${serious ? "text-amber-300" : ""}`} onClick={() => setOpen(true)}>
        <AlertTriangle size={20} />Continuité{data ? ` (${serious})` : ""}
      </button>
      <a className="btn-ghost min-h-12" href={`/api/episodes/${episodeId}/storyboard`} download><Download size={20} />Exporter (JSON)</a>
      <a className="btn-ghost min-h-12" href={`/api/episodes/${episodeId}/storyboard.pdf`} download><Download size={20} />Exporter (PDF)</a>
      {open && (
        <Sheet title="Contrôle de continuité" onClose={() => setOpen(false)}>
          {!data?.warnings.length && <p className="text-muted">{data?.shots ? "Aucune remarque." : "Aucun plan dans cet épisode."}</p>}
          <ul className="space-y-2">
            {data?.warnings.map((w, i) => (
              <li key={i}>
                <Link to={`/shots/${w.shotId}`} className={`block rounded-xl border p-3 text-sm ${w.level === "error" ? "border-red-400/60 text-red-200" : w.level === "warning" ? "border-amber-400/50 text-amber-100" : "border-line text-muted"}`}>
                  {w.message}
                </Link>
              </li>
            ))}
          </ul>
          <p className="mt-3 text-xs text-muted">Une rupture voulue se note dans le plan (« changement voulu ») et n'est alors plus signalée.</p>
        </Sheet>
      )}
    </div>
  );
}

