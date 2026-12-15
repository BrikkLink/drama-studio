/**
 * Phase 4.9 — Worker média : contrôle technique, découpe, pose des répliques, assemblage, rendu final.
 * Le navigateur choisit seulement une opération de la liste fermée et des fichiers de l'Asset Vault ;
 * c'est le serveur qui construit la commande FFmpeg. Les résultats sont de VRAIS fichiers, visibles ici.
 * Téléphone d'abord : une colonne, grandes zones tactiles.
 */
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router";
import { ArrowDown, ArrowLeft, ArrowUp, Ban, Play, Plus, RotateCcw, X } from "lucide-react";
import { MEDIA_JOB_STATUS_LABELS, MEDIA_OP_LABELS, type MediaOpName, type QcReport } from "@drama/shared";
/** Opérations lancées depuis leur propre page (Final Cut, Sound Lab) : pas de formulaire ici. */
const DEDICATED = new Set<MediaOpName>(["render_timeline", "clean_audio"]);
import { api, errorMessage, fileUrl } from "../lib/api";
import { AssetPicker } from "../components/AssetPicker";
import { ErrorText } from "../components/ui";

interface Caps { ffmpeg: string | null; limits: { timeoutSec: number; maxMemoryMb: number; maxOutputMb: number; threads: number } }
export interface MediaJob {
  id: string; op: MediaOpName; label: string; status: keyof typeof MEDIA_JOB_STATUS_LABELS; attemptCount: number; maxAttempts: number;
  result: null | { qc?: QcReport; warnings?: string[] }; output: null | { id: string; version: number; duplicate: boolean };
  cancelRequested: boolean; lastErrorMessage: string | null; createdAt: string;
}
type Pick = { id: string; name: string };
const ACTIVE = new Set(["pending", "running"]);
const sec = (v: string | undefined) => Math.round(Number((v ?? "0").replace(",", ".")) * 1000);

export function MediaPage() {
  const qc = useQueryClient();
  const caps = useQuery({ queryKey: ["media-caps"], queryFn: () => api.get<Caps>("/api/media/capabilities") });
  const jobs = useQuery({
    queryKey: ["media-jobs"], queryFn: () => api.get<{ items: MediaJob[] }>("/api/media-jobs?limit=30"),
    refetchInterval: (q) => (q.state.data?.items.some((j) => ACTIVE.has(j.status)) ? 1500 : false),
  });
  const [op, setOp] = useState<MediaOpName>("check");
  const [error, setError] = useState<string | null>(null);
  const [key, setKey] = useState(() => crypto.randomUUID());
  const launch = async (spec: Record<string, unknown>) => {
    setError(null);
    try {
      await api.post("/api/media-jobs", { idempotencyKey: key, spec: { op, ...spec } });
      setKey(crypto.randomUUID());
      await qc.invalidateQueries({ queryKey: ["media-jobs"] });
    } catch (e) { setError(errorMessage(e)); }
  };
  const run = async (fn: () => Promise<unknown>) => { setError(null); try { await fn(); await qc.invalidateQueries({ queryKey: ["media-jobs"] }); } catch (e) { setError(errorMessage(e)); } };

  return (
    <>
      <Link to="/production" className="mb-3 inline-flex min-h-11 items-center gap-2 text-muted"><ArrowLeft size={20} />Production Room</Link>
      <h1 className="text-2xl font-bold">Worker média</h1>
      <p className="mt-1 text-sm text-muted">
        {caps.data?.ffmpeg ? <>FFmpeg en local ({caps.data.ffmpeg.replace("ffmpeg version ", "version ")}) · {caps.data.limits.threads} cœurs · {caps.data.limits.maxMemoryMb} Mo max · {Math.round(caps.data.limits.timeoutSec / 60)} min max par opération.</> : caps.isLoading ? "…" : <span className="text-red-300">FFmpeg introuvable sur ce serveur : aucune opération possible.</span>}
        {" "}Tes fichiers d'origine ne sont jamais modifiés : chaque résultat est un nouveau fichier dans l'Asset Vault.
      </p>

      <section className="card my-4 space-y-3" aria-labelledby="new-title">
        <h2 id="new-title" className="text-lg font-semibold">Nouvelle opération</h2>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-5" role="radiogroup" aria-label="Opération">
          {(Object.keys(MEDIA_OP_LABELS) as MediaOpName[]).filter((o) => !DEDICATED.has(o)).map((o) => (
            <button key={o} role="radio" aria-checked={op === o} className={`btn min-h-12 text-sm ${op === o ? "bg-brand text-cream" : "border border-line"}`} onClick={() => setOp(o)}>{MEDIA_OP_LABELS[o]}</button>
          ))}
        </div>
        <OpForm key={op} op={op} onLaunch={launch} />
        <ErrorText error={error} />
      </section>

      <section className="card mb-4 space-y-3" aria-labelledby="jobs-title">
        <h2 id="jobs-title" className="text-lg font-semibold">Tâches</h2>
        {jobs.data?.items.length === 0 && <p className="text-muted">Aucune tâche pour l'instant.</p>}
        <ul className="space-y-3">{jobs.data?.items.map((j) => <JobCard key={j.id} j={j} run={run} />)}</ul>
      </section>
    </>
  );
}

export function JobCard({ j, run }: { j: MediaJob; run: (fn: () => Promise<unknown>) => Promise<void> }) {
  const [open, setOpen] = useState(false);
  const q = j.result?.qc;
  const tone = j.status === "completed" ? (q && !q.ok ? "text-amber-200" : "text-emerald-200") : j.status === "failed" ? "text-red-300" : "text-cream";
  return (
    <li className="rounded-xl border border-line p-3 text-sm" data-testid="media-job">
      <p className="text-base font-medium">{j.label} · <span className={tone}>{MEDIA_JOB_STATUS_LABELS[j.status]}{j.status === "completed" && q ? (q.ok ? " · contrôle OK" : " · anomalies") : ""}</span></p>
      <p className="text-xs text-muted">tentative {j.attemptCount}/{j.maxAttempts} · {new Date(j.createdAt).toLocaleTimeString("fr-BE")}</p>
      {j.lastErrorMessage && j.status !== "completed" && <p className="mt-1 text-amber-200">{j.lastErrorMessage}</p>}
      {j.result?.warnings?.map((w, i) => <p key={i} className="mt-1 text-amber-200">{w}</p>)}
      {j.output && (
        <div className="mt-2">
          <video controls preload="metadata" className="max-h-80 w-full rounded-lg bg-black" src={fileUrl(j.output.id, j.output.version)} aria-label={`Résultat : ${j.label}`} />
          <p className="mt-1 text-xs text-muted">Nouveau fichier dans l'Asset Vault{j.output.duplicate ? " (identique à un fichier déjà présent : réutilisé)" : ""}.</p>
        </div>
      )}
      {q && (
        <>
          <button className="btn-ghost mt-2 min-h-11 text-sm" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? "Masquer le contrôle" : "Voir le contrôle technique"}</button>
          {open && (
            <div className="mt-2 space-y-1" data-testid="qc">
              <p className="text-xs text-muted">{q.info.video ? `${q.info.video.width}×${q.info.video.height} · ${q.info.video.codec} · ${q.info.video.fps ?? "?"} i/s` : "pas d'image"} · {q.info.audio ? `son ${q.info.audio.codec} ${q.info.audio.channels ?? "?"} canaux` : "pas de son"} · {q.info.durationMs !== null ? `${(q.info.durationMs / 1000).toFixed(2).replace(".", ",")} s` : "durée inconnue"}</p>
              {q.checks.map((c, i) => <p key={i} className={c.level === "error" ? "text-red-300" : c.level === "warning" ? "text-amber-200" : "text-emerald-200"}>{c.level === "ok" ? "✓" : c.level === "warning" ? "!" : "✗"} {c.message}</p>)}
            </div>
          )}
        </>
      )}
      <div className="mt-2 flex flex-wrap gap-2">
        {ACTIVE.has(j.status) && !j.cancelRequested && <button className="btn-ghost min-h-11 text-sm" onClick={() => void run(() => api.post(`/api/media-jobs/${j.id}/cancel`))}><Ban size={18} />Annuler</button>}
        {j.status === "failed" && <button className="btn-ghost min-h-11 text-sm" onClick={() => void run(() => api.post(`/api/media-jobs/${j.id}/retry`))}><RotateCcw size={18} />Relancer</button>}
      </div>
    </li>
  );
}

function Picker({ label, kind, value, onChange }: { label: string; kind: "video" | "audio"; value: Pick | null; onChange: (p: Pick) => void }) {
  const [open, setOpen] = useState(false);
  return (
    <div>
      <p className="label">{label}</p>
      <button className="btn-ghost min-h-12 w-full justify-start truncate text-left" onClick={() => setOpen(true)}>{value ? value.name : kind === "video" ? "Choisir une vidéo…" : "Choisir un audio…"}</button>
      {open && <AssetPicker kind={kind} title={label} onClose={() => setOpen(false)} onPick={(id, name) => onChange({ id, name })} />}
    </div>
  );
}

function FormatFields({ f, set }: { f: Record<string, string>; set: (k: string, v: string) => void }) {
  const sel = (k: string, label: string, opts: Array<[string, string]>) => (
    <div><label className="label" htmlFor={`fmt-${k}`}>{label}</label>
      <select id={`fmt-${k}`} className="input" value={f[k]} onChange={(e) => set(k, e.target.value)}>{opts.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></div>
  );
  return (
    <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
      {sel("aspect", "Format", [["9:16", "Vertical 9:16"], ["16:9", "Horizontal 16:9"], ["1:1", "Carré 1:1"]])}
      {sel("resolution", "Résolution", [["720", "720p"], ["1080", "1080p"], ["2160", "4K"]])}
      {sel("fps", "Images / s", [["24", "24"], ["25", "25"], ["30", "30"]])}
      {sel("codec", "Codec", [["h264", "H.264"], ["h265", "H.265"]])}
    </div>
  );
}

function OpForm({ op, onLaunch }: { op: MediaOpName; onLaunch: (spec: Record<string, unknown>) => Promise<void> }) {
  const [src, setSrc] = useState<Pick | null>(null);
  const [audio, setAudio] = useState<Pick | null>(null);
  const [clips, setClips] = useState<Pick[]>([]);
  const [v, setV] = useState<Record<string, string>>({ start: "0", end: "2", at: "0", aspect: "9:16", resolution: "1080", fps: "25", codec: "h264", expectAspect: "", audioRule: "any" });
  const [keep, setKeep] = useState(false);
  const [burn, setBurn] = useState(true);
  const [subs, setSubs] = useState<Array<{ start: string; end: string; text: string }>>([]);
  const set = (k: string, val: string) => setV((x) => ({ ...x, [k]: val }));
  const fmt = () => ({ aspect: v.aspect, resolution: Number(v.resolution), fps: Number(v.fps), codec: v.codec });
  const field = (k: string, label: string) => (
    <div><label className="label" htmlFor={`f-${k}`}>{label}</label><input id={`f-${k}`} className="input" inputMode="decimal" value={v[k]} onChange={(e) => set(k, e.target.value)} /></div>
  );
  const ref = (p: Pick | null) => (p ? { assetId: p.id } : null);
  let ready = false; let spec: Record<string, unknown> = {};
  if (op === "check") { ready = !!src; spec = { source: ref(src), expect: { ...(v.expectAspect ? { aspect: v.expectAspect } : {}), audio: v.audioRule } }; }
  if (op === "trim") { ready = !!src; spec = { source: ref(src), startMs: sec(v.start), endMs: sec(v.end) }; }
  if (op === "mix_lines") { ready = !!src && !!audio; spec = { video: ref(src), lines: [{ audio: ref(audio), atMs: sec(v.at) }], keepOriginalAudio: keep }; }
  if (op === "assemble") { ready = clips.length > 0; spec = { clips: clips.map((c) => ({ source: { assetId: c.id } })), format: fmt() }; }
  if (op === "render_final") { ready = !!src; spec = { source: ref(src), format: fmt(), subtitles: subs.filter((x) => x.text.trim()).map((x) => ({ startMs: sec(x.start), endMs: sec(x.end), text: x.text.trim() })), burnSubtitles: burn }; }
  const move = (i: number, d: number) => setClips((c) => { const n = [...c]; const j = i + d; if (j < 0 || j >= n.length) return c; [n[i], n[j]] = [n[j]!, n[i]!]; return n; });

  return (
    <div className="space-y-3">
      {op !== "assemble" && <Picker label={op === "trim" ? "Fichier à découper (vidéo ou audio)" : "Vidéo"} kind="video" value={src} onChange={setSrc} />}
      {op === "check" && (
        <div className="grid grid-cols-2 gap-3">
          <div><label className="label" htmlFor="f-ea">Format attendu</label><select id="f-ea" className="input" value={v.expectAspect} onChange={(e) => set("expectAspect", e.target.value)}><option value="">Peu importe</option><option value="9:16">9:16</option><option value="16:9">16:9</option><option value="1:1">1:1</option></select></div>
          <div><label className="label" htmlFor="f-ar">Son</label><select id="f-ar" className="input" value={v.audioRule} onChange={(e) => set("audioRule", e.target.value)}><option value="any">Peu importe</option><option value="required">Obligatoire</option><option value="forbidden">Interdit</option></select></div>
        </div>
      )}
      {op === "trim" && <div className="grid grid-cols-2 gap-3">{field("start", "Début (s)")}{field("end", "Fin (s)")}</div>}
      {op === "mix_lines" && (
        <>
          <Picker label="Réplique (audio)" kind="audio" value={audio} onChange={setAudio} />
          <div className="grid grid-cols-2 items-end gap-3">{field("at", "Placée à (s)")}
            <label className="flex min-h-12 items-center gap-2"><input type="checkbox" className="h-6 w-6 accent-[#c8501e]" checked={keep} onChange={(e) => setKeep(e.target.checked)} />Garder le son d'origine (baissé)</label></div>
        </>
      )}
      {op === "assemble" && (
        <div className="space-y-2">
          <p className="label">Clips, dans l'ordre</p>
          {clips.map((c, i) => (
            <div key={`${c.id}-${i}`} className="flex items-center gap-1 rounded-xl border border-line p-2" data-testid="clip">
              <span className="min-w-0 flex-1 truncate">{i + 1}. {c.name}</span>
              <button aria-label="Monter" className="btn-ghost min-h-11 px-3" onClick={() => move(i, -1)}><ArrowUp size={18} /></button>
              <button aria-label="Descendre" className="btn-ghost min-h-11 px-3" onClick={() => move(i, 1)}><ArrowDown size={18} /></button>
              <button aria-label="Retirer" className="btn-ghost min-h-11 px-3" onClick={() => setClips((x) => x.filter((_, k) => k !== i))}><X size={18} /></button>
            </div>
          ))}
          <Picker label="Ajouter un clip" kind="video" value={null} onChange={(p) => setClips((x) => [...x, p])} />
        </div>
      )}
      {(op === "assemble" || op === "render_final") && <FormatFields f={v} set={set} />}
      {op === "render_final" && (
        <div className="space-y-2">
          <p className="label">Sous-titres</p>
          {subs.map((x, i) => (
            <div key={i} className="grid grid-cols-[4.5rem_4.5rem_1fr_auto] gap-2">
              <input aria-label="Début (s)" className="input px-2" inputMode="decimal" value={x.start} onChange={(e) => setSubs((s) => s.map((y, k) => (k === i ? { ...y, start: e.target.value } : y)))} />
              <input aria-label="Fin (s)" className="input px-2" inputMode="decimal" value={x.end} onChange={(e) => setSubs((s) => s.map((y, k) => (k === i ? { ...y, end: e.target.value } : y)))} />
              <input aria-label="Texte du sous-titre" className="input" maxLength={300} value={x.text} onChange={(e) => setSubs((s) => s.map((y, k) => (k === i ? { ...y, text: e.target.value } : y)))} />
              <button aria-label="Retirer le sous-titre" className="btn-ghost min-h-12 px-3" onClick={() => setSubs((s) => s.filter((_, k) => k !== i))}><X size={18} /></button>
            </div>
          ))}
          <button className="btn-ghost min-h-12 text-sm" onClick={() => setSubs((s) => [...s, { start: s.length ? s[s.length - 1]!.end : "0", end: String(Number((s[s.length - 1]?.end ?? "0").replace(",", ".")) + 2), text: "" }])}><Plus size={18} />Sous-titre</button>
          <label className="flex min-h-12 items-center gap-2"><input type="checkbox" className="h-6 w-6 accent-[#c8501e]" checked={burn} onChange={(e) => setBurn(e.target.checked)} />Incruster dans l'image (sinon piste séparée)</label>
        </div>
      )}
      <button className="btn-primary min-h-12 w-full" disabled={!ready} onClick={() => void onLaunch(spec)}><Play size={18} />Lancer : {MEDIA_OP_LABELS[op]}</button>
    </div>
  );
}
