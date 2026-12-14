/**
 * Phase 4.11 — cohérence de la série : jeu de référence (images / vidéos validées), seuils, contrôle d'une vidéo.
 * Honnête sur ce qui est mesuré : couleurs, lumière, structure — pas la ressemblance d'un visage.
 */
import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Film, Plus, Save, X } from "lucide-react";
import { COHERENCE_NOTICE, type CoherenceReport, type CoherenceThresholds } from "@drama/shared";
import { api, errorMessage, fileUrl } from "../lib/api";
import { AssetPicker } from "./AssetPicker";
import { ErrorText } from "./ui";

type Ref = { assetId: string; version: number; name: string; kind: string; from?: string; archived?: boolean };
interface Profile { profile: null | { version: number; thresholds: CoherenceThresholds; autoCheck: boolean; references: Ref[] }; suggestions: Ref[]; defaults: CoherenceThresholds }
const pct = (n: number) => `${Math.round(n * 100)} %`;

export function CoherenceVerdict({ r }: { r: Pick<CoherenceReport, "verdict" | "scores" | "findings"> }) {
  return (
    <div className="mt-2 rounded-lg border border-line p-2 text-xs" data-testid="coherence">
      <p className={r.verdict === "ok" ? "text-emerald-200" : "text-amber-200"}><b>Cohérence : {r.verdict === "ok" ? "conforme à la série" : "dérive possible"}</b> · palette {pct(r.scores.palette)} · lumière {pct(r.scores.light)} · structure {pct(r.scores.structure)}</p>
      {r.findings.map((f, i) => <p key={i} className="text-amber-200">{f}</p>)}
      <p className="mt-1 text-muted">{COHERENCE_NOTICE}</p>
    </div>
  );
}

export function CoherencePanel({ projectId }: { projectId: string }) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["coherence", projectId], queryFn: () => api.get<Profile>(`/api/projects/${projectId}/coherence-profile`) });
  const [refs, setRefs] = useState<Ref[]>([]);
  const [th, setTh] = useState<CoherenceThresholds>({ palette: 0.55, light: 0.7, structure: 0 });
  const [auto, setAuto] = useState(true);
  const [picking, setPicking] = useState<null | "ref" | "check">(null);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [jobId, setJobId] = useState<string | null>(null);
  useEffect(() => {
    if (!q.data) return;
    setRefs(q.data.profile?.references.filter((r) => !r.archived) ?? []);
    setTh(q.data.profile?.thresholds ?? q.data.defaults);
    setAuto(q.data.profile?.autoCheck ?? true);
  }, [q.data]);
  const job = useQuery({
    queryKey: ["coherence-job", jobId], enabled: !!jobId, queryFn: () => api.get<{ job: { status: string; result: null | { coherence?: CoherenceReport }; lastErrorMessage: string | null } }>(`/api/media-jobs/${jobId}`),
    refetchInterval: (x) => (x.state.data && ["pending", "running"].includes(x.state.data.job.status) ? 1200 : false),
  });
  const add = (r: Ref) => setRefs((x) => (x.some((y) => y.assetId === r.assetId) || x.length >= 12 ? x : [...x, r]));
  const save = async () => {
    setError(null); setSaved(false);
    try { await api.put(`/api/projects/${projectId}/coherence-profile`, { references: refs.map((r) => ({ assetId: r.assetId, version: r.version })), thresholds: th, autoCheck: auto }); setSaved(true); await qc.invalidateQueries({ queryKey: ["coherence", projectId] }); } catch (e) { setError(errorMessage(e)); }
  };
  const slider = (k: keyof CoherenceThresholds, label: string) => (
    <div>
      <label className="label" htmlFor={`th-${k}`}>{label} : seuil {pct(th[k])}</label>
      <input id={`th-${k}`} type="range" min={0} max={1} step={0.05} value={th[k]} onChange={(e) => setTh((t) => ({ ...t, [k]: Number(e.target.value) }))} className="h-12 w-full accent-[#c8501e]" />
    </div>
  );
  const sugg = q.data?.suggestions.filter((s) => !refs.some((r) => r.assetId === s.assetId)) ?? [];

  return (
    <section className="card mb-4 space-y-3" aria-labelledby="coh-title">
      <h2 id="coh-title" className="text-lg font-semibold">Cohérence de la série</h2>
      <p className="text-sm text-muted">Jeu de référence : les images qui définissent le style de la série. Chaque vidéo peut être comparée à ce jeu (couleurs, lumière, structure). {COHERENCE_NOTICE}</p>
      {q.data?.profile && <p className="text-xs text-muted">Profil version {q.data.profile.version}</p>}
      <ul className="grid grid-cols-3 gap-2 sm:grid-cols-6" aria-label="Jeu de référence">
        {refs.map((r) => (
          <li key={r.assetId} className="relative">
            {r.kind === "image" ? <img src={fileUrl(r.assetId, r.version)} alt={r.name} className="aspect-square w-full rounded-lg object-cover" /> : <span className="flex aspect-square w-full items-center justify-center rounded-lg bg-ink"><Film className="text-brand-2" /></span>}
            <button aria-label={`Retirer ${r.name}`} className="absolute right-1 top-1 rounded-full bg-black/70 p-1" onClick={() => setRefs((x) => x.filter((y) => y.assetId !== r.assetId))}><X size={14} /></button>
          </li>
        ))}
      </ul>
      {sugg.length > 0 && (
        <div className="space-y-1">
          <p className="label">Suggestions (références validées)</p>
          <div className="flex flex-wrap gap-2">{sugg.map((s) => <button key={s.assetId} className="btn-ghost min-h-11 text-sm" onClick={() => add(s)}><Plus size={16} />{s.from || s.name}</button>)}</div>
        </div>
      )}
      <button className="btn-ghost min-h-12 w-full text-sm" onClick={() => setPicking("ref")}><Plus size={18} />Ajouter une image de référence</button>
      <div className="grid gap-3 sm:grid-cols-3">{slider("palette", "Palette")}{slider("light", "Lumière")}{slider("structure", "Structure")}</div>
      <label className="flex min-h-12 items-center gap-2 text-sm"><input type="checkbox" className="h-6 w-6 accent-[#c8501e]" checked={auto} onChange={(e) => setAuto(e.target.checked)} />Contrôler automatiquement chaque vidéo fournie en production</label>
      <button className="btn-primary min-h-12 w-full" disabled={!refs.length} onClick={() => void save()}><Save size={18} />Enregistrer le profil</button>
      {saved && <p className="text-sm text-emerald-200">Profil enregistré.</p>}
      {q.data?.profile && <button className="btn-ghost min-h-12 w-full text-sm" onClick={() => setPicking("check")}><Film size={18} />Contrôler une vidéo</button>}
      {job.data && (["pending", "running"].includes(job.data.job.status) ? <p className="text-sm text-muted">Contrôle en cours…</p>
        : job.data.job.result?.coherence ? <CoherenceVerdict r={job.data.job.result.coherence} /> : <p className="text-sm text-amber-200">{job.data.job.lastErrorMessage}</p>)}
      <ErrorText error={error} />
      {picking === "ref" && <AssetPicker kind="image" title="Image de référence" onClose={() => setPicking(null)} onPick={async (id, name) => {
        const a = await api.get<{ versions: Array<{ version: number }> }>(`/api/assets/${id}`);
        add({ assetId: id, version: Math.max(...a.versions.map((v) => v.version)), name, kind: "image" });
      }} />}
      {picking === "check" && <AssetPicker kind="video" title="Vidéo à contrôler" onClose={() => setPicking(null)} onPick={async (id) => {
        try { const r = await api.post<{ job: { id: string } }>(`/api/assets/${id}/coherence-check`, { projectId }); setJobId(r.job.id); } catch (e) { setError(errorMessage(e)); }
      }} />}
    </section>
  );
}
