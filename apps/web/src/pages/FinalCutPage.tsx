/**
 * Phase 7 — Final Cut : liste des timelines et éditeur multipiste (vidéo, dialogues, musique, bruitages, ambiance,
 * sous-titres). Placement recalculé en direct (même fonction que le serveur). Aperçu 720p et export par FFmpeg :
 * ce sont de vrais fichiers, lus ici. Utilisable au téléphone, plus confortable sur PC.
 */
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate, useParams } from "react-router";
import { ArrowDown, ArrowLeft, ArrowUp, Download, Eye, Film, History, Music, Plus, Save, Trash2, Upload, X } from "lucide-react";
import {
  AUDIO_TRACKS, AUDIO_TRACK_LABELS, MEDIA_JOB_STATUS_LABELS, TRANSITIONS, TRANSITION_LABELS, layoutTimeline,
  type AudioTrack, type QcReport, type TimelineData, type TimelineLayout,
} from "@drama/shared";
import { api, errorMessage, fileUrl } from "../lib/api";
import { AssetPicker } from "../components/AssetPicker";
import { PageHeader } from "../components/PageHeader";
import { ErrorText, Sheet } from "../components/ui";

const s = (ms: number) => `${(ms / 1000).toFixed(1).replace(".", ",")} s`;
const toMs = (v: string) => Math.max(0, Math.round(Number(v.replace(",", ".")) * 1000) || 0);
const newId = () => `c${Date.now().toString(36)}${Math.floor(Math.random() * 1000)}`;

export function FinalCutPage() {
  const nav = useNavigate();
  const list = useQuery({ queryKey: ["timelines"], queryFn: () => api.get<{ items: Array<{ id: string; title: string; revision: number; clips: number; updatedAt: string }> }>("/api/timelines") });
  const projects = useQuery({ queryKey: ["projects"], queryFn: () => api.get<{ items: Array<{ id: string; name: string }> }>("/api/projects") });
  const [projectId, setProjectId] = useState("");
  const [title, setTitle] = useState("");
  const [error, setError] = useState<string | null>(null);
  return (
    <>
      <PageHeader title="Final Cut" subtitle="Montage multipiste et export de tes vidéos." />
      <section className="card mb-4 space-y-3" aria-labelledby="new-tl">
        <h2 id="new-tl" className="text-lg font-semibold">Nouvelle timeline</h2>
        <p className="text-sm text-muted">Astuce : depuis une production terminée, « Ouvrir dans Final Cut » remplit la timeline toute seule (plans + sous-titres).</p>
        <div className="grid gap-3 sm:grid-cols-2">
          <div><label className="label" htmlFor="tl-project">Projet</label>
            <select id="tl-project" className="input" value={projectId} onChange={(e) => setProjectId(e.target.value)}>
              <option value="">Choisir…</option>{projects.data?.items.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select></div>
          <div><label className="label" htmlFor="tl-title">Titre</label><input id="tl-title" className="input" maxLength={200} value={title} onChange={(e) => setTitle(e.target.value)} placeholder="ex. Épisode 1 — montage" /></div>
        </div>
        <button className="btn-primary min-h-12 w-full" disabled={!projectId || !title.trim()} onClick={() => void (async () => {
          setError(null);
          try { const d = await api.post<{ timeline: { id: string } }>("/api/timelines", { projectId, title: title.trim() }); nav(`/timelines/${d.timeline.id}`); } catch (e) { setError(errorMessage(e)); }
        })()}><Plus size={18} />Créer</button>
        <ErrorText error={error} />
      </section>
      <ul className="space-y-2">
        {list.data?.items.map((t) => (
          <li key={t.id}><Link to={`/timelines/${t.id}`} className="card flex min-h-14 items-center justify-between gap-2 hover:border-brand">
            <span className="font-medium">{t.title}</span><span className="text-sm text-muted">{t.clips} clip(s) · révision {t.revision}</span></Link></li>
        ))}
        {list.data?.items.length === 0 && <p className="text-muted">Aucune timeline pour l'instant.</p>}
      </ul>
    </>
  );
}

interface Detail {
  timeline: { id: string; title: string; projectId: string; revision: number; data: TimelineData };
  layout: TimelineLayout; names: Record<string, string>; durations: Record<string, number | null>;
  exports: Array<{ id: string; revision: number; preview: boolean; createdAt: string; job: { id: string; status: keyof typeof MEDIA_JOB_STATUS_LABELS; output: null | { id: string; version: number }; result: null | { qc?: QcReport; warnings?: string[] }; lastErrorMessage: string | null } }>;
}
type Pick = null | { type: "video" } | { type: "audio"; track: AudioTrack } | { type: "revisions" };

export function TimelinePage() {
  const { id = "" } = useParams();
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: ["timeline", id], queryFn: () => api.get<Detail>(`/api/timelines/${id}`),
    refetchInterval: (x) => (x.state.data?.exports.some((e) => ["pending", "running"].includes(e.job.status)) ? 2000 : false),
  });
  const [data, setData] = useState<TimelineData | null>(null);
  const [title, setTitle] = useState("");
  const [names, setNames] = useState<Record<string, string>>({});
  const [durations, setDurations] = useState<Record<string, number | null>>({});
  const [dirty, setDirty] = useState(false);
  const [pick, setPick] = useState<Pick>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!q.data || dirty) return;
    setData(structuredClone(q.data.timeline.data)); setTitle(q.data.timeline.title);
    setNames(q.data.names); setDurations(q.data.durations);
  }, [q.data, dirty]);
  const layout = useMemo(() => (data ? layoutTimeline(data, durations) : null), [data, durations]);
  if (q.isLoading || !data || !layout) return <p className="text-muted">Chargement…</p>;
  if (q.isError || !q.data) return <p className="card text-red-300">Timeline introuvable.</p>;
  const edit = (fn: (d: TimelineData) => void) => { setDirty(true); setData((d) => { const n = structuredClone(d!); fn(n); return n; }); };
  const total = Math.max(layout.totalMs, 1);
  const addAsset = async (assetId: string, name: string, kind: "video" | "audio", track?: AudioTrack) => {
    const a = await api.get<{ versions: Array<{ version: number; durationMs: number | null }> }>(`/api/assets/${assetId}`);
    const v = a.versions.reduce((x, y) => (y.version > x.version ? y : x));
    setNames((n) => ({ ...n, [assetId]: name })); setDurations((d) => ({ ...d, [`${assetId}:${v.version}`]: v.durationMs }));
    edit((d) => {
      if (kind === "video") d.video.push({ id: newId(), source: { assetId, version: v.version }, transition: { type: "cut", durationMs: 0 }, gainDb: 0, muted: false });
      else d.audio.push({ id: newId(), track: track!, source: { assetId, version: v.version }, startMs: 0, gainDb: track === "music" ? -6 : 0, fadeInMs: track === "music" ? 500 : 0, fadeOutMs: track === "music" ? 800 : 0 });
    });
  };
  const save = async () => {
    setError(null);
    try { await api.put(`/api/timelines/${id}`, { data, title, baseRevision: q.data!.timeline.revision }); setDirty(false); await qc.invalidateQueries({ queryKey: ["timeline", id] }); } catch (e) { setError(errorMessage(e)); }
  };
  const render = async (preview: boolean) => {
    setError(null);
    try { await api.post(`/api/timelines/${id}/render`, { preview }); await qc.invalidateQueries({ queryKey: ["timeline", id] }); } catch (e) { setError(errorMessage(e)); }
  };
  const lane = (label: string, items: Array<{ start: number; end: number; text: string }>, color: string) => (
    <div className="mb-1 flex items-center gap-2" key={label}>
      <span className="w-20 shrink-0 text-xs text-muted">{label}</span>
      <div className="relative h-8 flex-1 overflow-hidden rounded bg-ink">
        {items.map((x, i) => <div key={i} title={`${x.text} · ${s(x.start)} → ${s(x.end)}`} className={`absolute inset-y-1 overflow-hidden rounded px-1 text-[11px] leading-6 whitespace-nowrap text-cream ${color}`}
          style={{ left: `${(x.start / total) * 100}%`, width: `max(4px, ${((x.end - x.start) / total) * 100}%)` }}>{x.text}</div>)}
      </div>
    </div>
  );
  const nameOf = (assetId: string) => names[assetId] ?? "?";

  return (
    <>
      <Link to="/final-cut" className="mb-3 inline-flex min-h-11 items-center gap-2 text-muted"><ArrowLeft size={20} />Final Cut</Link>
      <input aria-label="Titre de la timeline" className="input mb-2 text-xl font-bold" value={title} maxLength={200} onChange={(e) => { setTitle(e.target.value); setDirty(true); }} />
      <p className="mb-3 text-sm text-muted" data-testid="tl-summary">Durée {s(layout.totalMs)} · {data.video.length} clip(s) vidéo · {data.audio.length} clip(s) audio · révision {q.data.timeline.revision}{dirty ? " · modifications non enregistrées" : ""}</p>
      <div className="mb-4 grid grid-cols-2 gap-2 sm:flex sm:flex-wrap">
        <button className="btn-primary min-h-12" disabled={!dirty} onClick={() => void save()}><Save size={18} />Enregistrer</button>
        <button className="btn-ghost min-h-12" disabled={dirty || !data.video.length} onClick={() => void render(true)}><Eye size={18} />Aperçu rapide</button>
        <button className="btn-ghost min-h-12" disabled={dirty || !data.video.length} onClick={() => void render(false)}><Film size={18} />Exporter</button>
        <button className="btn-ghost min-h-12" onClick={() => setPick({ type: "revisions" })}><History size={18} />Révisions</button>
      </div>
      <ErrorText error={error} />
      {[...layout.problems, ...layout.video.flatMap((c) => c.problems), ...layout.audio.flatMap((c) => c.problems)].map((p, i) => <p key={i} className="mb-1 rounded-lg bg-amber-400/10 p-2 text-sm text-amber-100">{p}</p>)}

      <section className="card mb-4" aria-label="Vue d'ensemble">
        {lane("Vidéo", layout.video.map((c, i) => ({ start: c.startMs, end: c.endMs, text: `${i + 1}. ${nameOf(data.video[i]!.source.assetId)}` })), "bg-brand")}
        {AUDIO_TRACKS.map((t) => lane(AUDIO_TRACK_LABELS[t], layout.audio.filter((c) => c.track === t).map((c) => ({ start: c.startMs, end: c.endMs, text: nameOf(data.audio.find((a) => a.id === c.id)!.source.assetId) })), t === "music" ? "bg-violet-700" : t === "dialogue" ? "bg-sky-700" : t === "sfx" ? "bg-teal-700" : "bg-zinc-600"))}
        {lane("Sous-titres", data.subtitles.map((c) => ({ start: c.startMs, end: c.endMs, text: c.text })), "bg-zinc-700")}
      </section>

      <Block title="Format et son">
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          <Sel label="Format" value={data.format.aspect} opts={[["9:16", "Vertical 9:16"], ["16:9", "Horizontal 16:9"], ["1:1", "Carré"]]} on={(v) => edit((d) => { d.format.aspect = v as TimelineData["format"]["aspect"]; })} />
          <Sel label="Résolution" value={String(data.format.resolution)} opts={[["720", "720p"], ["1080", "1080p"], ["2160", "4K"]]} on={(v) => edit((d) => { d.format.resolution = Number(v) as 720 | 1080 | 2160; })} />
          <Sel label="Images / s" value={String(data.format.fps)} opts={[["24", "24"], ["25", "25"], ["30", "30"]]} on={(v) => edit((d) => { d.format.fps = Number(v) as 24 | 25 | 30; })} />
          <Sel label="Codec" value={data.format.codec} opts={[["h264", "H.264"], ["h265", "H.265"]]} on={(v) => edit((d) => { d.format.codec = v as "h264" | "h265"; })} />
        </div>
        <Check label="Baisser la musique pendant les dialogues" checked={data.ducking.enabled} on={(v) => edit((d) => { d.ducking.enabled = v; })} />
        <Check label="Normaliser le volume (EBU R128)" checked={data.loudnessNormalize} on={(v) => edit((d) => { d.loudnessNormalize = v; })} />
        <Check label="Incruster les sous-titres (sinon piste séparée)" checked={data.burnSubtitles} on={(v) => edit((d) => { d.burnSubtitles = v; })} />
      </Block>

      <Block title="Piste vidéo">
        {data.video.map((c, i) => (
          <div key={c.id} className="rounded-xl border border-line p-3" data-testid="video-clip">
            <div className="flex items-center justify-between gap-2">
              <p className="min-w-0 truncate font-medium">{i + 1}. {nameOf(c.source.assetId)} <span className="text-sm text-muted">· {s(layout.video[i]?.durationMs ?? 0)}</span></p>
              <div className="flex shrink-0">
                <Icon label="Monter" onClick={() => edit((d) => { if (i > 0) [d.video[i - 1], d.video[i]] = [d.video[i]!, d.video[i - 1]!]; })}><ArrowUp size={18} /></Icon>
                <Icon label="Descendre" onClick={() => edit((d) => { if (i < d.video.length - 1) [d.video[i + 1], d.video[i]] = [d.video[i]!, d.video[i + 1]!]; })}><ArrowDown size={18} /></Icon>
                <Icon label="Retirer le clip" onClick={() => edit((d) => { d.video.splice(i, 1); })}><Trash2 size={18} /></Icon>
              </div>
            </div>
            <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-5">
              <Num label="Début (s)" value={(c.inMs ?? 0) / 1000} on={(v) => edit((d) => { d.video[i]!.inMs = toMs(v); })} />
              <Num label="Fin (s)" value={c.outMs !== undefined ? c.outMs / 1000 : ""} on={(v) => edit((d) => { d.video[i]!.outMs = v ? toMs(v) : undefined; })} />
              {i > 0 && <Sel label="Transition" value={c.transition.type} opts={TRANSITIONS.map((t) => [t, TRANSITION_LABELS[t]])} on={(v) => edit((d) => { d.video[i]!.transition = { type: v as "cut", durationMs: v === "cut" ? 0 : d.video[i]!.transition.durationMs || 500 }; })} />}
              {i > 0 && c.transition.type !== "cut" && <Num label="Durée (s)" value={c.transition.durationMs / 1000} on={(v) => edit((d) => { d.video[i]!.transition.durationMs = Math.min(3000, toMs(v)); })} />}
              <Num label="Volume (dB)" value={c.gainDb} on={(v) => edit((d) => { d.video[i]!.gainDb = Math.max(-40, Math.min(12, Number(v.replace(",", ".")) || 0)); })} />
            </div>
            <Check label="Couper le son de ce clip" checked={c.muted} on={(v) => edit((d) => { d.video[i]!.muted = v; })} />
          </div>
        ))}
        <button className="btn-ghost min-h-12 w-full" onClick={() => setPick({ type: "video" })}><Upload size={18} />Ajouter un clip vidéo</button>
      </Block>

      <Block title="Pistes audio">
        {data.audio.map((c, i) => (
          <div key={c.id} className="rounded-xl border border-line p-3" data-testid="audio-clip">
            <div className="flex items-center justify-between gap-2">
              <p className="min-w-0 truncate font-medium"><Music size={16} className="mr-1 inline" />{nameOf(c.source.assetId)} <span className="text-sm text-muted">· {AUDIO_TRACK_LABELS[c.track]}</span></p>
              <Icon label="Retirer le son" onClick={() => edit((d) => { d.audio.splice(i, 1); })}><Trash2 size={18} /></Icon>
            </div>
            <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-6">
              <Num label="Placé à (s)" value={c.startMs / 1000} on={(v) => edit((d) => { d.audio[i]!.startMs = toMs(v); })} />
              <Num label="Début (s)" value={(c.inMs ?? 0) / 1000} on={(v) => edit((d) => { d.audio[i]!.inMs = toMs(v); })} />
              <Num label="Fin (s)" value={c.outMs !== undefined ? c.outMs / 1000 : ""} on={(v) => edit((d) => { d.audio[i]!.outMs = v ? toMs(v) : undefined; })} />
              <Num label="Volume (dB)" value={c.gainDb} on={(v) => edit((d) => { d.audio[i]!.gainDb = Math.max(-40, Math.min(12, Number(v.replace(",", ".")) || 0)); })} />
              <Num label="Fondu entrée (s)" value={c.fadeInMs / 1000} on={(v) => edit((d) => { d.audio[i]!.fadeInMs = Math.min(10000, toMs(v)); })} />
              <Num label="Fondu sortie (s)" value={c.fadeOutMs / 1000} on={(v) => edit((d) => { d.audio[i]!.fadeOutMs = Math.min(10000, toMs(v)); })} />
            </div>
          </div>
        ))}
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          {AUDIO_TRACKS.map((t) => <button key={t} className="btn-ghost min-h-12 text-sm" onClick={() => setPick({ type: "audio", track: t })}><Plus size={16} />{AUDIO_TRACK_LABELS[t]}</button>)}
        </div>
      </Block>

      <Block title="Sous-titres">
        {data.subtitles.map((c, i) => (
          <div key={`${i}:${c.startMs}:${c.text}`} className="grid grid-cols-[4.5rem_4.5rem_1fr_auto] gap-2">
            <input aria-label="Début du sous-titre (s)" className="input px-2" inputMode="decimal" defaultValue={c.startMs / 1000} onBlur={(e) => edit((d) => { d.subtitles[i]!.startMs = toMs(e.target.value); })} />
            <input aria-label="Fin du sous-titre (s)" className="input px-2" inputMode="decimal" defaultValue={c.endMs / 1000} onBlur={(e) => edit((d) => { d.subtitles[i]!.endMs = toMs(e.target.value); })} />
            <input aria-label="Texte du sous-titre" className="input" maxLength={300} defaultValue={c.text} onBlur={(e) => edit((d) => { d.subtitles[i]!.text = e.target.value.trim() || d.subtitles[i]!.text; })} />
            <Icon label="Retirer le sous-titre" onClick={() => edit((d) => { d.subtitles.splice(i, 1); })}><X size={18} /></Icon>
          </div>
        ))}
        <button className="btn-ghost min-h-12 w-full text-sm" onClick={() => edit((d) => { const last = d.subtitles[d.subtitles.length - 1]; const st = last ? last.endMs : 0; d.subtitles.push({ startMs: st, endMs: st + 2000, text: "Nouveau sous-titre" }); })}><Plus size={16} />Sous-titre</button>
      </Block>

      <Block title="Aperçus et exports">
        {q.data.exports.length === 0 && <p className="text-sm text-muted">Enregistre puis lance un aperçu (720p, rapide) ou l'export final.</p>}
        {q.data.exports.map((e) => (
          <div key={e.id} className="rounded-xl border border-line p-3 text-sm" data-testid="export">
            <p className="font-medium">{e.preview ? "Aperçu 720p" : "Export final"} · révision {e.revision} · {MEDIA_JOB_STATUS_LABELS[e.job.status]}{e.job.result?.qc ? (e.job.result.qc.ok ? " · contrôle OK" : " · anomalies") : ""}</p>
            {e.job.lastErrorMessage && e.job.status !== "completed" && <p className="text-amber-200">{e.job.lastErrorMessage}</p>}
            {e.job.result?.warnings?.map((w, i) => <p key={i} className="text-amber-200">{w}</p>)}
            {e.job.output && (
              <>
                <video controls preload="metadata" className="mt-2 max-h-96 w-full rounded-lg bg-black" src={fileUrl(e.job.output.id, e.job.output.version)} aria-label={e.preview ? "Aperçu" : "Export final"} />
                <a className="btn-primary mt-2 min-h-11 text-sm" href={fileUrl(e.job.output.id, e.job.output.version)} download><Download size={18} />Télécharger</a>
              </>
            )}
          </div>
        ))}
      </Block>

      {pick?.type === "video" && <AssetPicker kind="video" title="Clip vidéo" onClose={() => setPick(null)} onPick={(aid, n) => addAsset(aid, n, "video")} />}
      {pick?.type === "audio" && <AssetPicker kind="audio" title={AUDIO_TRACK_LABELS[pick.track]} onClose={() => setPick(null)} onPick={(aid, n) => addAsset(aid, n, "audio", pick.track)} />}
      {pick?.type === "revisions" && <Revisions id={id} onClose={() => setPick(null)} onRestored={() => { setDirty(false); void qc.invalidateQueries({ queryKey: ["timeline", id] }); }} />}
    </>
  );
}

function Revisions({ id, onClose, onRestored }: { id: string; onClose: () => void; onRestored: () => void }) {
  const q = useQuery({ queryKey: ["timeline-revs", id], queryFn: () => api.get<{ items: Array<{ revision: number; title: string; clips: number; createdAt: string }> }>(`/api/timelines/${id}/revisions`) });
  const [error, setError] = useState<string | null>(null);
  return (
    <Sheet title="Révisions" onClose={onClose}>
      <p className="mb-3 text-sm text-muted">Chaque enregistrement est conservé. Restaurer crée une nouvelle révision.</p>
      <ul className="space-y-2">{q.data?.items.map((r, i) => (
        <li key={r.revision} className="flex items-center justify-between gap-2 rounded-xl border border-line p-3 text-sm">
          <span>Révision {r.revision} · {r.clips} clip(s) · {new Date(r.createdAt).toLocaleString("fr-BE")}</span>
          {i > 0 && <button className="btn-ghost min-h-11 text-sm" onClick={() => void api.post(`/api/timelines/${id}/restore`, { revision: r.revision }).then(() => { onRestored(); onClose(); }, (e) => setError(errorMessage(e)))}>Restaurer</button>}
        </li>
      ))}</ul>
      <ErrorText error={error} />
    </Sheet>
  );
}

const Block = ({ title, children }: { title: string; children: ReactNode }) => (
  <section className="card mb-4 space-y-3" aria-label={title}><h2 className="text-lg font-semibold">{title}</h2>{children}</section>
);
const Icon = ({ label, onClick, children }: { label: string; onClick: () => void; children: ReactNode }) => (
  <button aria-label={label} title={label} onClick={onClick} className="flex min-h-11 min-w-11 items-center justify-center rounded-lg text-muted hover:bg-ink hover:text-cream">{children}</button>
);
function Sel({ label, value, opts, on }: { label: string; value: string; opts: Array<[string, string]> | string[][]; on: (v: string) => void }) {
  const idv = `sel-${label.replace(/\W/g, "")}`;
  return <div><label className="label" htmlFor={idv}>{label}</label><select id={idv} aria-label={label} className="input" value={value} onChange={(e) => on(e.target.value)}>{opts.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></div>;
}
function Num({ label, value, on }: { label: string; value: number | string; on: (v: string) => void }) {
  return <div><span className="label">{label}</span><input aria-label={label} className="input px-2" inputMode="decimal" defaultValue={String(value).replace(".", ",")} onBlur={(e) => on(e.target.value)} /></div>;
}
function Check({ label, checked, on }: { label: string; checked: boolean; on: (v: boolean) => void }) {
  return <label className="flex min-h-12 items-center gap-2 text-sm"><input type="checkbox" className="h-6 w-6 accent-[#c8501e]" checked={checked} onChange={(e) => on(e.target.checked)} />{label}</label>;
}
