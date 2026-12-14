/**
 * Phase 4.8 — éditeur de performance d'un plan : répliques par personnage, pistes labiales (visèmes, ouverture de
 * bouche), réglages d'interprétation, directions de jeu, aperçu SCHÉMATIQUE, versions verrouillables et tâches de
 * lip sync (moteur simulé uniquement). Rien ici n'est une animation vidéo : c'est indiqué partout où ça compte.
 * Pensé d'abord pour le téléphone (une colonne, grandes zones tactiles), lisible sur PC.
 */
import { useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useParams } from "react-router";
import { ArrowLeft, Ban, Check, Lock, Pause, Play, Plus, RefreshCw, Settings2, Trash2, Wand2, X } from "lucide-react";
import {
  GAZE_DEFAULTS, GAZE_DEFAULT_LABELS, LIP_SYNC_LABELS, VISEME_LABELS, performanceAt,
  type CharacterPerformance, type LineTiming, type LipTrackData, type PerformanceData, type PerformanceDirections, type ShotInfo,
} from "@drama/shared";
import { api, errorMessage } from "../lib/api";
import { AssetPicker } from "../components/AssetPicker";
import { ErrorText, Sheet } from "../components/ui";

interface Track {
  id: string; beatId: string | null; characterId: string; version: number; status: "draft" | "validated" | "rejected"; durationMs: number;
  durationSource: "estimated" | "measured"; stale: boolean; data: LipTrackData;
}
interface Perf { id: string; version: number; status: "draft" | "validated" | "rejected"; stale: boolean; directions: PerformanceDirections; note: string | null; validatedAt: string | null; createdAt: string }
interface Job {
  id: string; trackId: string; engine: string; status: string; attemptCount: number; maxAttempts: number; simulated: boolean; outcomeUnknown: boolean;
  unknownResolution: string | null; cancelRequested: boolean; lastErrorMessage: string | null; createdAt: string;
  result: null | { notice: string; expectedSyncErrorMs: number; withinTolerance: boolean; visemeCount: number; durationSource: string; warnings: string[] };
}
interface Manifest { id: string; label: string; simulated: boolean; license: { code: string; weights: string; commercial: string }; why?: string; status?: string; deployment: string }
interface Overview {
  shot: ShotInfo; episodeId: string; live: PerformanceData; tracks: Track[]; performances: Perf[]; jobs: Job[];
  engines: { available: Manifest[]; candidates: Manifest[] };
}

const s = (ms: number) => `${(ms / 1000).toFixed(2).replace(".", ",")} s`;
const JOB_LABELS: Record<string, string> = { pending: "En attente", preparing: "Préparation", running: "En cours", completed: "Terminée", failed: "Échouée", canceled: "Annulée" };
const TRACK_LABELS = { draft: "Brouillon", validated: "Validée (figée)", rejected: "Rejetée" } as const;
const PERF_LABELS = { draft: "Brouillon", validated: "Verrouillée", rejected: "Rejetée" } as const;
const SCENARIOS: Array<[string, string]> = [["ok", "Réussite"], ["slow", "Lente"], ["fail_retry", "Échec puis reprise"], ["fail", "Refus définitif"], ["lost", "Réponse perdue"], ["garbage", "Résultat illisible"]];
const ACTIVE = new Set(["pending", "preparing", "running"]);

export function PerformancePage() {
  const { id = "" } = useParams();
  const qc = useQueryClient();
  const [error, setError] = useState<string | null>(null);
  const [lineSheet, setLineSheet] = useState<LineTiming | null>(null);
  const [openTrack, setOpenTrack] = useState<string | null>(null);
  const { data, isLoading, isError } = useQuery({
    queryKey: ["performance", id], queryFn: () => api.get<Overview>(`/api/shots/${id}/performance`),
    refetchInterval: (q) => (q.state.data?.jobs.some((j) => ACTIVE.has(j.status)) ? 1500 : false),
  });
  const run = async (fn: () => Promise<unknown>) => {
    setError(null);
    try { await fn(); await qc.invalidateQueries({ queryKey: ["performance", id] }); void qc.invalidateQueries({ queryKey: ["shot", id] }); return true; } catch (e) { setError(errorMessage(e)); return false; }
  };
  if (isLoading) return <p className="text-muted">Chargement…</p>;
  if (isError || !data) return <p className="card text-red-300">Plan introuvable.</p>;
  const { shot, live } = data;
  const locked = shot.status === "locked";
  const trackOf = (beatId: string) => data.tracks.find((t) => t.beatId === beatId && t.status !== "rejected") ?? null;
  const draft = data.performances.find((p) => p.status === "draft") ?? null;

  return (
    <>
      <Link to={`/shots/${id}`} className="mb-3 inline-flex min-h-11 items-center gap-2 text-muted"><ArrowLeft size={20} />Plan · {shot.title}</Link>
      <h1 className="text-2xl font-bold">Performance</h1>
      <p className="mt-1 rounded-xl border border-amber-400/40 bg-amber-400/10 p-3 text-sm text-amber-100" role="note">
        Aperçu schématique et données de synchronisation uniquement : aucune vidéo n'est animée ici. Seul le moteur de lip sync <b>simulé</b> est actif ; aucun moteur réel n'est appelé.
      </p>
      {locked && <p className="mt-2 text-sm text-muted">Le plan est verrouillé : les répliques ne sont plus modifiables, mais tu peux calculer et valider pistes et performances.</p>}
      <div className="my-3"><ErrorText error={error} /></div>

      <Issues live={live} />
      <Preview live={live} />
      <Timeline live={live} />

      <section className="card mb-4 space-y-3" aria-labelledby="lines-title">
        <h2 id="lines-title" className="text-lg font-semibold">Répliques ({live.dialogue.length})</h2>
        {live.dialogue.length === 0 && <p className="text-muted">Aucune réplique dans ce plan. Ajoute un temps de jeu « Réplique » depuis la page du plan.</p>}
        <ul className="space-y-3">
          {live.dialogue.map((d) => {
            const beat = shot.beats.find((b) => b.id === d.beatId)!;
            const t = trackOf(d.beatId);
            const l = beat.line!;
            return (
              <li key={d.beatId} className="rounded-xl border border-line p-3" data-testid="line">
                <p className="text-base font-medium">{d.name} <span className="text-sm text-muted">· {LIP_SYNC_LABELS[d.lipSync]}{d.visible ? "" : " · hors champ"}</span></p>
                <p className="mt-1">« {l.text} »</p>
                <div className="mt-2 flex flex-wrap gap-2 text-xs">
                  <Badge tone={d.speechSource === "measured" ? "ok" : "warn"}>{d.speechSource === "measured" ? "Durée mesurée" : "Durée estimée"} : {s(d.speechMs)}</Badge>
                  <Badge>{s(d.speechStartMs)} → {s(d.endMs)}</Badge>
                  {d.offsetMs !== 0 && <Badge tone={d.offsetStatus === "ok" ? "neutral" : "warn"}>Décalage {d.offsetMs > 0 ? "+" : ""}{d.offsetMs} ms{d.offsetStatus === "ok" ? "" : " (hors tolérance)"}</Badge>}
                  <Badge>{l.voiceVersionId ? `${l.voiceName ?? "Voix"} v${l.voiceVersion}` : "Aucune voix validée"}</Badge>
                  {l.audio && <Badge tone="ok">Audio v{l.audio.version}</Badge>}
                  {(l.rate !== 1 || l.articulation !== 1) && <Badge>Rythme ×{l.rate} · articulation ×{l.articulation}</Badge>}
                  {l.emotion && <Badge>Émotion : {l.emotion}</Badge>}
                  {d.interruptedBy && <Badge tone="warn">Coupé·e par {live.dialogue.find((x) => x.beatId === d.interruptedBy)?.name}</Badge>}
                  {d.continuesFromBeatId && <Badge>Suite d'un plan précédent</Badge>}
                  {d.overflowMs > 0 && <Badge tone="error">Dépasse le plan de {s(d.overflowMs)}</Badge>}
                </div>
                <p className="mt-2 text-sm">
                  Piste labiale : {t ? <><b>v{t.version} · {TRACK_LABELS[t.status]}</b>{t.stale && <span className="text-amber-300"> · obsolète (la réplique a changé)</span>}</> : <span className="text-muted">{d.mouthDriven ? "à calculer" : "non nécessaire (pas de bouche à l'image)"}</span>}
                </p>
                <div className="mt-2 grid grid-cols-2 gap-2 sm:flex sm:flex-wrap">
                  {!locked && <button className="btn-ghost min-h-12 text-sm" onClick={() => setLineSheet(d)}><Settings2 size={18} />Réglages</button>}
                  <button className="btn-ghost min-h-12 text-sm" onClick={() => void run(() => api.post(`/api/beats/${d.beatId}/lipsync-tracks`))}><Wand2 size={18} />{t ? "Recalculer la piste" : "Calculer la piste"}</button>
                  {t?.status === "draft" && !t.stale && <button className="btn-primary min-h-12 text-sm" onClick={() => void run(() => api.post(`/api/lipsync-tracks/${t.id}/validate`))}><Check size={18} />Valider la piste</button>}
                  {t?.status === "draft" && <button className="btn-ghost min-h-12 text-sm" onClick={() => void run(() => api.post(`/api/lipsync-tracks/${t.id}/reject`))}><X size={18} />Rejeter</button>}
                  {t && <button className="btn-ghost min-h-12 text-sm" aria-expanded={openTrack === t.id} onClick={() => setOpenTrack(openTrack === t.id ? null : t.id)}>{openTrack === t.id ? "Masquer les visèmes" : "Voir les visèmes"}</button>}
                </div>
                {t && openTrack === t.id && <TrackView track={t} />}
              </li>
            );
          })}
        </ul>
      </section>

      <Directions key={draft?.id ?? "none"} shot={shot} initial={live.directions} draft={draft} run={run} />
      <Versions perfs={data.performances} run={run} shotId={id} directions={live.directions} />
      <Jobs data={data} run={run} />
      <Engines engines={data.engines} />

      {lineSheet && <LineSheet d={lineSheet} line={shot.beats.find((b) => b.id === lineSheet.beatId)!.line!} onClose={() => setLineSheet(null)} run={run} />}
    </>
  );
}

function Badge({ tone = "neutral", children }: { tone?: "neutral" | "ok" | "warn" | "error"; children: ReactNode }) {
  const c = { neutral: "bg-line text-cream", ok: "bg-emerald-500/20 text-emerald-100", warn: "bg-amber-400/20 text-amber-100", error: "bg-red-500/25 text-red-100" }[tone];
  return <span className={`rounded-md px-2 py-1 ${c}`}>{children}</span>;
}

function Issues({ live }: { live: PerformanceData }) {
  if (!live.issues.length) return <p className="card mb-4 text-sm text-emerald-200">Aucun problème détecté sur ce plan.</p>;
  const order = { error: 0, warning: 1, info: 2 } as const;
  return (
    <section className="card mb-4" aria-labelledby="issues-title">
      <h2 id="issues-title" className="mb-2 text-lg font-semibold">Contrôles ({live.issues.length})</h2>
      <ul className="space-y-2 text-sm">
        {[...live.issues].sort((a, b) => order[a.level] - order[b.level]).map((i, k) => (
          <li key={k} className={`rounded-lg p-2 ${i.level === "error" ? "bg-red-500/15 text-red-100" : i.level === "warning" ? "bg-amber-400/10 text-amber-100" : "bg-line text-muted"}`}>
            <b>{i.level === "error" ? "Bloquant" : i.level === "warning" ? "Attention" : "Info"}</b> · {i.message}
          </li>
        ))}
      </ul>
    </section>
  );
}

/** Aperçu schématique : un visage simplifié par personnage, piloté par les données. Ce n'est pas un rendu. */
function Preview({ live }: { live: PerformanceData }) {
  const total = Math.max(live.shotMs, live.timelineMs, 1);
  const [t, setT] = useState(0);
  const [playing, setPlaying] = useState(false);
  const last = useRef<number | null>(null);
  useEffect(() => {
    if (!playing) { last.current = null; return; }
    let raf = 0;
    const step = (now: number) => {
      const dt = last.current === null ? 0 : now - last.current;
      last.current = now;
      setT((x) => { const n = x + dt; if (n >= total) { setPlaying(false); return total; } return n; });
      raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [playing, total]);
  return (
    <section className="card mb-4" aria-labelledby="preview-title">
      <div className="mb-2 flex items-center justify-between gap-2">
        <h2 id="preview-title" className="text-lg font-semibold">Aperçu schématique</h2>
        <span className="text-xs text-muted">schéma, pas une animation</span>
      </div>
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-4">
        {live.characters.map((c) => <Face key={c.characterId} c={c} t={t} />)}
        {live.characters.length === 0 && <p className="text-muted">Aucun personnage dans le plan.</p>}
      </div>
      <div className="mt-3 flex items-center gap-3">
        <button className="btn-primary min-h-12 min-w-12 px-3" aria-label={playing ? "Pause" : "Lecture"} onClick={() => { if (t >= total) setT(0); setPlaying(!playing); }}>{playing ? <Pause size={22} /> : <Play size={22} />}</button>
        <input aria-label="Position de lecture" type="range" min={0} max={total} step={10} value={Math.round(t)} onChange={(e) => { setPlaying(false); setT(Number(e.target.value)); }} className="h-12 w-full accent-[#c8501e]" />
        <span className="w-20 shrink-0 text-right text-sm tabular-nums" data-testid="preview-time">{s(t)}</span>
      </div>
    </section>
  );
}

function Face({ c, t }: { c: CharacterPerformance; t: number }) {
  const st = performanceAt(c, t);
  const rx = 13 - st.mouth.round * 6;
  const ry = Math.max(0.8, st.mouth.open * 9);
  const eye = st.blink ? 0.6 : 4;
  return (
    <div className={`rounded-xl border p-2 text-center ${st.speaking ? "border-brand" : "border-line"}`} data-testid="face">
      <svg viewBox="0 0 100 80" className="mx-auto h-24 w-full" role="img" aria-label={`${c.name}${c.visible ? "" : " (hors champ)"} : ${st.speaking ? "parle" : "silencieux"}`}>
        <ellipse cx="50" cy="40" rx="34" ry="36" fill="none" stroke={c.visible ? "#b3aca3" : "#555"} strokeWidth="2" strokeDasharray={c.visible ? undefined : "4 4"} />
        <ellipse cx="37" cy="32" rx="4" ry={eye} fill="#f5efe7" />
        <ellipse cx="63" cy="32" rx="4" ry={eye} fill="#f5efe7" />
        <ellipse cx="50" cy="56" rx={rx} ry={ry} fill={st.speaking ? "#e8692f" : "#b3aca3"} />
      </svg>
      <p className="text-sm font-medium">{c.name}</p>
      <p className="text-xs text-muted">{c.visible ? st.mouth.viseme !== "sil" && st.speaking ? VISEME_LABELS[st.mouth.viseme] : st.speaking ? "parle" : "—" : "hors champ"}</p>
      <p className="mt-1 min-h-8 text-xs text-muted">{[st.gaze && `regard : ${st.gaze}`, st.expression, st.gesture, st.micro, st.reaction].filter(Boolean).join(" · ")}</p>
    </div>
  );
}

function Timeline({ live }: { live: PerformanceData }) {
  const total = Math.max(live.shotMs, live.timelineMs, 1);
  const pct = (ms: number) => `${(ms / total) * 100}%`;
  const rows = (c: CharacterPerformance): Array<[string, Array<{ s: number; e: number; label: string }>, string]> => [
    ["Parole", c.speaking.map((x) => ({ s: x.startMs, e: x.endMs, label: "parle" })), "bg-brand"],
    ["Écoute", c.listening.map((x) => ({ s: x.startMs, e: x.endMs, label: `écoute ${live.characters.find((o) => o.characterId === x.speakerId)?.name ?? ""}` })), "bg-sky-700"],
    ["Regard", c.items.filter((i) => i.channel === "gaze").map((i) => ({ s: i.startMs, e: i.endMs, label: i.label })), "bg-zinc-600"],
    ["Gestes", c.items.filter((i) => ["gesture", "head", "movement", "reaction"].includes(i.channel)).map((i) => ({ s: i.startMs, e: i.endMs, label: i.label })), "bg-violet-700"],
    ["Visage", c.items.filter((i) => ["expression", "brows", "micro_expression"].includes(i.channel)).map((i) => ({ s: i.startMs, e: i.endMs, label: i.label })), "bg-teal-700"],
  ];
  return (
    <section className="card mb-4" aria-labelledby="tl-title">
      <div className="mb-2 flex items-center justify-between gap-2">
        <h2 id="tl-title" className="text-lg font-semibold">Timeline par personnage</h2>
        <span className={`text-sm ${live.timelineMs > live.shotMs ? "text-amber-300" : "text-muted"}`}>{s(live.timelineMs)} / plan {s(live.shotMs)}</span>
      </div>
      <div className="space-y-4">
        {live.characters.map((c) => (
          <div key={c.characterId}>
            <p className="mb-1 text-sm font-medium">{c.name}{c.visible ? "" : " · hors champ"}</p>
            {rows(c).map(([label, spans, color]) => (
              <div key={label} className="mb-1 flex items-center gap-2">
                <span className="w-16 shrink-0 text-xs text-muted">{label}</span>
                <div className="relative h-7 flex-1 overflow-hidden rounded bg-ink">
                  <div className="absolute inset-y-0 border-r-2 border-dashed border-amber-300/70" style={{ left: 0, width: pct(live.shotMs) }} />
                  {spans.map((x, k) => (
                    <div key={k} title={`${x.label} · ${s(x.s)} → ${s(x.e)}`} className={`absolute inset-y-1 overflow-hidden rounded px-1 text-[11px] leading-5 whitespace-nowrap text-cream ${color}`}
                      style={{ left: pct(x.s), width: `max(4px, ${pct(Math.max(0, x.e - x.s))})` }}>{x.label}</div>
                  ))}
                </div>
              </div>
            ))}
          </div>
        ))}
      </div>
      <p className="mt-2 text-xs text-muted">Le trait pointillé marque la fin du plan. Ce qui dépasse sera coupé au montage.</p>
    </section>
  );
}

function TrackView({ track }: { track: Track }) {
  const d = track.data;
  const w = Math.max(320, d.durationMs / 6);
  const pts = d.mouth.map((k) => `${(k.tMs / d.durationMs) * w},${50 - k.open * 44}`).join(" ");
  return (
    <div className="mt-3 space-y-2" data-testid="track-view">
      <p className="text-xs text-muted">{d.visemes.length} visèmes · {d.syllables.length} syllabes · {d.phonemes.length} phonèmes · {d.pauses.length} pauses · générateur {d.generator}{d.languageSupported ? "" : " · langue non prise en charge"}</p>
      {d.warnings.map((x, i) => <p key={i} className="text-xs text-amber-200">{x}</p>)}
      <div className="overflow-x-auto rounded-lg bg-ink p-2">
        <div className="relative flex h-10" style={{ width: w }}>
          {d.visemes.map((v, i) => (
            <div key={i} title={`${VISEME_LABELS[v.viseme]} · ${v.startMs}–${v.endMs} ms`} className={`h-full overflow-hidden border-r border-ink text-center text-[11px] leading-10 ${v.closed ? "bg-zinc-700" : v.viseme === "sil" ? "bg-panel" : "bg-brand/70"}`}
              style={{ width: ((v.endMs - v.startMs) / d.durationMs) * w }}>{v.viseme === "sil" ? "" : v.viseme}</div>
          ))}
        </div>
        <svg width={w} height="54" aria-label="Courbe d'ouverture de la bouche" role="img">
          <polyline points={pts} fill="none" stroke="#e8692f" strokeWidth="2" />
        </svg>
        <div className="relative h-5" style={{ width: w }}>
          {d.words.map((x, i) => <span key={i} className="absolute text-[11px] text-muted" style={{ left: (x.startMs / d.durationMs) * w }}>{x.text}</span>)}
        </div>
      </div>
    </div>
  );
}

function LineSheet({ d, line, onClose, run }: { d: LineTiming; line: NonNullable<ShotInfo["beats"][number]["line"]>; onClose: () => void; run: (fn: () => Promise<unknown>) => Promise<boolean> }) {
  const [picking, setPicking] = useState(false);
  const save = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const n = (k: string) => Number(f.get(k));
    const emotion = String(f.get("emotion") ?? "").trim();
    if (await run(() => api.patch(`/api/beats/${d.beatId}`, { line: {
      rate: n("rate"), articulation: n("articulation"), pauseBeforeMs: n("pauseBeforeMs"), pauseAfterMs: n("pauseAfterMs"), syncOffsetMs: n("syncOffsetMs"), emotion: emotion || null,
    } }))) onClose();
  };
  const num = (label: string, name: string, value: number, min: number, max: number, step: number, hint?: string) => (
    <div>
      <label className="label" htmlFor={name}>{label}</label>
      <input id={name} name={name} type="number" inputMode="decimal" className="input" defaultValue={value} min={min} max={max} step={step} required />
      {hint && <p className="mt-1 text-xs text-muted">{hint}</p>}
    </div>
  );
  if (picking) return <AssetPicker kind="audio" title="Audio de la réplique" onClose={() => setPicking(false)} onPick={async (assetId) => { if (await run(() => api.patch(`/api/beats/${d.beatId}`, { line: { audio: { assetId } } }))) { setPicking(false); onClose(); } }} />;
  return (
    <Sheet title={`Réglages · ${d.name}`} onClose={onClose}>
      <p className="mb-3">« {line.text} »</p>
      <form onSubmit={save} className="space-y-3">
        <div className="grid grid-cols-2 gap-3">
          {num("Rythme (×)", "rate", line.rate, 0.5, 2, 0.05, "1 = normal")}
          {num("Articulation (×)", "articulation", line.articulation, 0.3, 1.5, 0.05, "ouverture de bouche")}
          {num("Pause avant (ms)", "pauseBeforeMs", line.pauseBeforeMs, 0, 5000, 10)}
          {num("Pause après (ms)", "pauseAfterMs", line.pauseAfterMs, 0, 5000, 10)}
          {num("Décalage son (ms)", "syncOffsetMs", line.syncOffsetMs, -500, 500, 5, "+ = son en avance · tolérance −60 / +40")}
          <div>
            <label className="label" htmlFor="emotion">Émotion</label>
            <input id="emotion" name="emotion" className="input" maxLength={80} defaultValue={line.emotion ?? ""} placeholder="ex. agacée" />
          </div>
        </div>
        <button className="btn-primary min-h-12 w-full" type="submit">Enregistrer</button>
      </form>
      <div className="mt-4 space-y-2 border-t border-line pt-3">
        <p className="text-sm">{line.audio ? `Audio : version ${line.audio.version}${line.audio.durationMs ? ` · ${s(line.audio.durationMs)} mesurées` : ""}` : "Aucun fichier audio : la durée est estimée."}</p>
        <div className="grid grid-cols-2 gap-2">
          <button className="btn-ghost min-h-12 text-sm" onClick={() => setPicking(true)}><Plus size={18} />{line.audio ? "Changer l'audio" : "Associer un audio"}</button>
          {line.audio && <button className="btn-ghost min-h-12 text-sm" onClick={() => void run(() => api.patch(`/api/beats/${d.beatId}`, { line: { audio: null } })).then((ok) => ok && onClose())}><Trash2 size={18} />Retirer l'audio</button>}
        </div>
        <p className="text-xs text-muted">Uniquement un fichier de ton Asset Vault. Aucune voix n'est générée ni clonée ici.</p>
      </div>
    </Sheet>
  );
}

type CharDir = PerformanceDirections["characters"][string];
function Directions({ shot, initial, draft, run }: { shot: ShotInfo; initial: PerformanceDirections; draft: Perf | null; run: (fn: () => Promise<unknown>) => Promise<boolean> }) {
  const [dirs, setDirs] = useState<PerformanceDirections>(initial);
  const [dirty, setDirty] = useState(false);
  const set = (cid: string, patch: Partial<CharDir>) => { setDirty(true); setDirs((d) => ({ ...d, characters: { ...d.characters, [cid]: { ...d.characters[cid], ...patch } } })); };
  const clean = useMemo(() => ({
    notes: dirs.notes ?? null,
    characters: Object.fromEntries(Object.entries(dirs.characters).map(([k, v]) => [k, { ...v, posture: v.posture || null, headStyle: v.headStyle || null }])),
  }), [dirs]);
  const save = () => run(() => (draft ? api.patch(`/api/performances/${draft.id}`, { directions: clean }) : api.post(`/api/shots/${shot.id}/performances`, { directions: clean }))).then((ok) => ok && setDirty(false));
  return (
    <section className="card mb-4 space-y-4" aria-labelledby="dir-title">
      <div>
        <h2 id="dir-title" className="text-lg font-semibold">Directions de jeu</h2>
        <p className="text-sm text-muted">Indications artistiques par personnage. Elles s'appliquent {draft ? `au brouillon v${draft.version}` : "à une nouvelle version de la performance"}.</p>
      </div>
      {shot.characters.map((c) => {
        const d = dirs.characters[c.characterId] ?? {};
        const micros = d.microExpressions ?? [];
        return (
          <fieldset key={c.characterId} className="space-y-3 rounded-xl border border-line p-3">
            <legend className="px-1 font-medium">{c.name}</legend>
            <div className="grid gap-3 sm:grid-cols-2">
              <div><label className="label" htmlFor={`posture-${c.characterId}`}>Posture</label>
                <input id={`posture-${c.characterId}`} className="input" maxLength={200} value={d.posture ?? ""} onChange={(e) => set(c.characterId, { posture: e.target.value })} placeholder="ex. épaules rentrées" /></div>
              <div><label className="label" htmlFor={`head-${c.characterId}`}>Tête</label>
                <input id={`head-${c.characterId}`} className="input" maxLength={200} value={d.headStyle ?? ""} onChange={(e) => set(c.characterId, { headStyle: e.target.value })} placeholder="ex. hoche souvent la tête" /></div>
              <div><label className="label" htmlFor={`gaze-${c.characterId}`}>Regard par défaut</label>
                <select id={`gaze-${c.characterId}`} className="input" value={d.gazeDefault ?? ""} onChange={(e) => set(c.characterId, { gazeDefault: (e.target.value || undefined) as CharDir["gazeDefault"] })}>
                  <option value="">Automatique</option>
                  {GAZE_DEFAULTS.map((g) => <option key={g} value={g}>{GAZE_DEFAULT_LABELS[g]}</option>)}
                </select></div>
              <div><label className="label" htmlFor={`blink-${c.characterId}`}>Clignements / minute</label>
                <input id={`blink-${c.characterId}`} className="input" type="number" inputMode="numeric" min={0} max={40} value={d.blinkPerMin ?? 15} onChange={(e) => set(c.characterId, { blinkPerMin: Math.max(0, Math.min(40, Number(e.target.value) || 0)) })} /></div>
            </div>
            <div className="space-y-2">
              <p className="text-sm text-muted">Micro-expressions</p>
              {micros.map((m, i) => (
                <div key={i} className="grid grid-cols-[1fr_5rem_5rem_auto] items-center gap-2">
                  <input aria-label="Micro-expression" className="input" maxLength={80} value={m.label} onChange={(e) => set(c.characterId, { microExpressions: micros.map((x, k) => (k === i ? { ...x, label: e.target.value } : x)) })} />
                  <input aria-label="Début (ms)" className="input px-2" type="number" min={0} max={120000} value={m.atMs} onChange={(e) => set(c.characterId, { microExpressions: micros.map((x, k) => (k === i ? { ...x, atMs: Number(e.target.value) || 0 } : x)) })} />
                  <input aria-label="Durée (ms)" className="input px-2" type="number" min={80} max={3000} value={m.durationMs} onChange={(e) => set(c.characterId, { microExpressions: micros.map((x, k) => (k === i ? { ...x, durationMs: Number(e.target.value) || 80 } : x)) })} />
                  <button aria-label="Retirer" className="btn-ghost min-h-12 px-3" onClick={() => set(c.characterId, { microExpressions: micros.filter((_, k) => k !== i) })}><X size={18} /></button>
                </div>
              ))}
              {micros.length < 20 && <button className="btn-ghost min-h-12 text-sm" onClick={() => set(c.characterId, { microExpressions: [...micros, { atMs: 0, durationMs: 300, label: "" }] })}><Plus size={18} />Micro-expression</button>}
            </div>
          </fieldset>
        );
      })}
      <div>
        <label className="label" htmlFor="perf-notes">Notes de jeu</label>
        <textarea id="perf-notes" className="input min-h-24 py-3" maxLength={1000} value={dirs.notes ?? ""} onChange={(e) => { setDirty(true); setDirs((d) => ({ ...d, notes: e.target.value })); }} />
      </div>
      <button className="btn-primary min-h-12 w-full" disabled={!dirty && Boolean(draft)} onClick={() => void save()}>{draft ? "Enregistrer et recalculer le brouillon" : "Créer une version avec ces directions"}</button>
    </section>
  );
}

function Versions({ perfs, run, shotId, directions }: { perfs: Perf[]; run: (fn: () => Promise<unknown>) => Promise<boolean>; shotId: string; directions: PerformanceDirections }) {
  return (
    <section className="card mb-4 space-y-3" aria-labelledby="versions-title">
      <div className="flex items-center justify-between gap-2">
        <h2 id="versions-title" className="text-lg font-semibold">Versions de la performance</h2>
        {!perfs.some((p) => p.status === "draft") && <button className="btn-ghost min-h-11 text-sm" onClick={() => void run(() => api.post(`/api/shots/${shotId}/performances`, { directions }))}><Plus size={18} />Nouvelle version</button>}
      </div>
      {perfs.length === 0 && <p className="text-muted">Aucune version. Enregistre des directions ou crée une version pour figer l'état actuel.</p>}
      <ul className="space-y-2">
        {perfs.map((p) => (
          <li key={p.id} className="rounded-xl border border-line p-3" data-testid="perf-version">
            <p className="font-medium">v{p.version} · {PERF_LABELS[p.status]}{p.stale && p.status === "draft" ? <span className="text-amber-300"> · obsolète, le plan a changé</span> : ""}</p>
            <p className="text-xs text-muted">créée le {new Date(p.createdAt).toLocaleString("fr-BE")}{p.validatedAt ? ` · verrouillée le ${new Date(p.validatedAt).toLocaleString("fr-BE")}` : ""}</p>
            {p.status === "draft" && (
              <div className="mt-2 grid grid-cols-2 gap-2 sm:flex">
                {p.stale && <button className="btn-ghost min-h-12 text-sm" onClick={() => void run(() => api.patch(`/api/performances/${p.id}`, { directions: p.directions }))}><RefreshCw size={18} />Recalculer</button>}
                <button className="btn-primary min-h-12 text-sm" onClick={() => { if (window.confirm(`Verrouiller la performance v${p.version} ? Elle ne pourra plus être modifiée (une nouvelle version restera possible).`)) void run(() => api.post(`/api/performances/${p.id}/validate`)); }}><Lock size={18} />Valider et verrouiller</button>
                <button className="btn-ghost min-h-12 text-sm" onClick={() => void run(() => api.post(`/api/performances/${p.id}/reject`))}><X size={18} />Rejeter</button>
              </div>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}

function Jobs({ data, run }: { data: Overview; run: (fn: () => Promise<unknown>) => Promise<boolean> }) {
  const engines = data.engines.available;
  const [engine, setEngine] = useState(engines[0]?.id ?? "");
  const [scenario, setScenario] = useState("ok");
  const validated = data.tracks.filter((t) => t.status === "validated" && !t.stale && data.live.dialogue.some((d) => d.beatId === t.beatId && d.mouthDriven));
  const [trackId, setTrackId] = useState(validated[0]?.id ?? "");
  const [key, setKey] = useState(() => crypto.randomUUID());
  const sim = engines.find((e) => e.id === engine)?.simulated;
  const nameOf = (tid: string) => { const t = data.tracks.find((x) => x.id === tid); return t ? `${data.live.characters.find((c) => c.characterId === t.characterId)?.name ?? "?"} · piste v${t.version}` : "piste"; };
  const launch = async () => {
    const ok = await run(() => api.post("/api/lipsync-jobs", { trackId: trackId || validated[0]?.id, engine, idempotencyKey: key, ...(sim ? { simulate: scenario } : {}) }));
    if (ok) setKey(crypto.randomUUID());
  };
  return (
    <section className="card mb-4 space-y-3" aria-labelledby="jobs-title">
      <h2 id="jobs-title" className="text-lg font-semibold">Tâches de lip sync</h2>
      {engines.length === 0 ? <p className="text-muted">Aucun moteur disponible sur ce serveur.</p> : (
        <>
          <p className="text-sm text-muted">Le moteur simulé produit un <b>rapport de synchronisation</b> (données), jamais une vidéo. 0 € dépensé.</p>
          {validated.length === 0 ? <p className="text-sm text-amber-200">Valide d'abord une piste labiale d'une réplique dite à l'image.</p> : (
            <div className="grid gap-3 sm:grid-cols-3">
              <div><label className="label" htmlFor="job-track">Réplique</label>
                <select id="job-track" className="input" value={trackId || validated[0]!.id} onChange={(e) => setTrackId(e.target.value)}>{validated.map((t) => <option key={t.id} value={t.id}>{nameOf(t.id)}</option>)}</select></div>
              <div><label className="label" htmlFor="job-engine">Moteur</label>
                <select id="job-engine" className="input" value={engine} onChange={(e) => setEngine(e.target.value)}>{engines.map((e) => <option key={e.id} value={e.id}>{e.label}</option>)}</select></div>
              {sim && <div><label className="label" htmlFor="job-scenario">Scénario de test</label>
                <select id="job-scenario" className="input" value={scenario} onChange={(e) => setScenario(e.target.value)}>{SCENARIOS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></div>}
              <button className="btn-primary min-h-12 sm:col-span-3" onClick={() => void launch()}><Play size={18} />Lancer (simulation)</button>
            </div>
          )}
        </>
      )}
      <ul className="space-y-2">
        {data.jobs.map((j) => (
          <li key={j.id} className="rounded-xl border border-line p-3 text-sm" data-testid="lipsync-job">
            <p className="font-medium">{nameOf(j.trackId)} · {JOB_LABELS[j.status] ?? j.status}{j.simulated ? " · simulé" : ""}</p>
            <p className="text-xs text-muted">{j.engine} · tentative {j.attemptCount}/{j.maxAttempts} · {new Date(j.createdAt).toLocaleTimeString("fr-BE")}</p>
            {j.lastErrorMessage && j.status !== "completed" && <p className="mt-1 text-amber-200">{j.lastErrorMessage}</p>}
            {j.unknownResolution && <p className="mt-1">Ta décision : {{ not_executed: "non exécutée (rien n'est compté)", executed: "exécutée (coût compté)", resubmitted: "relancée" }[j.unknownResolution] ?? j.unknownResolution}</p>}
            {j.result && (
              <div className="mt-1 text-xs">
                <p>{j.result.withinTolerance ? "Dans la tolérance" : "Hors tolérance"} · écart attendu {j.result.expectedSyncErrorMs} ms · {j.result.visemeCount} visèmes · durée {j.result.durationSource === "measured" ? "mesurée" : "estimée"}</p>
                <p className="text-muted">{j.result.notice}</p>
                {j.result.warnings.map((w, i) => <p key={i} className="text-amber-200">{w}</p>)}
              </div>
            )}
            <div className="mt-2 flex flex-wrap gap-2">
              {ACTIVE.has(j.status) && !j.cancelRequested && <button className="btn-ghost min-h-11 text-sm" onClick={() => void run(() => api.post(`/api/lipsync-jobs/${j.id}/cancel`))}><Ban size={18} />Annuler</button>}
              {j.status === "failed" && j.outcomeUnknown && !j.unknownResolution && (
                <>
                  <p className="w-full text-amber-200">Résultat inconnu : le moteur a peut-être exécuté la tâche. À toi de trancher.</p>
                  <button className="btn-ghost min-h-11 text-sm" onClick={() => void run(() => api.post(`/api/lipsync-jobs/${j.id}/resolve-unknown`, { decision: "not_executed" }))}>Non exécutée</button>
                  <button className="btn-ghost min-h-11 text-sm" onClick={() => void run(() => api.post(`/api/lipsync-jobs/${j.id}/resolve-unknown`, { decision: "executed" }))}>Exécutée</button>
                  <button className="btn-ghost min-h-11 text-sm" onClick={() => { if (window.confirm("Relancer malgré le risque de doublon ?")) void run(() => api.post(`/api/lipsync-jobs/${j.id}/resolve-unknown`, { decision: "resubmit", acknowledgeDuplicateRisk: true })); }}>Relancer</button>
                </>
              )}
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}

function Engines({ engines }: { engines: Overview["engines"] }) {
  const [open, setOpen] = useState(false);
  const commercial = { yes: "commercial permis", conditional: "commercial sous conditions", no: "non commercial", unknown: "licence incertaine" } as Record<string, string>;
  return (
    <section className="card mb-4" aria-labelledby="eng-title">
      <button className="flex min-h-12 w-full items-center justify-between text-left" aria-expanded={open} onClick={() => setOpen(!open)}>
        <h2 id="eng-title" className="text-lg font-semibold">Moteurs étudiés (non activés)</h2><span className="text-muted">{open ? "−" : "+"}</span>
      </button>
      {open && (
        <ul className="mt-2 space-y-2 text-sm">
          {engines.candidates.map((e) => (
            <li key={e.id} className="rounded-xl border border-line p-3">
              <p className="font-medium">{e.label} <span className={e.status === "excluded" ? "text-red-300" : "text-muted"}>· {e.status === "excluded" ? "exclu" : "candidat"}</span></p>
              <p className="text-xs text-muted">Code {e.license.code} · poids {e.license.weights} · {commercial[e.license.commercial]}</p>
              {e.why && <p className="text-xs">{e.why}</p>}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
