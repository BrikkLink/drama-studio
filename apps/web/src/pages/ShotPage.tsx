/**
 * Phase 4.7 — éditeur d'un plan : caméra, personnages (position, tenue, expression, accessoires, continuité),
 * temps de jeu ordonnés (action, regard, réaction, geste, expression, déplacement, réplique, pause, caméra),
 * verrouillage, recette à blanc. Pensé d'abord pour le téléphone : grandes zones tactiles, une colonne.
 */
import { useState, type FormEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useParams } from "react-router";
import {
  ArrowDown, ArrowLeft, ArrowUp, Copy, Drama, FileText, History, Lock, MessageSquareQuote, Pencil, Plus, Trash2, Unlock, UserPlus, X,
} from "lucide-react";
import {
  BEAT_KINDS, BEAT_KINDS_WITHOUT_CHARACTER, BEAT_KIND_LABELS, BEAT_TIMINGS, BEAT_TIMING_LABELS, BODY_REGIONS, BODY_REGION_LABELS,
  CAMERA_HEIGHTS, CAMERA_HEIGHT_LABELS, CAMERA_MOVEMENTS, CAMERA_MOVEMENT_LABELS, LIP_SYNC_LABELS, LIP_SYNC_MODES,
  SCREEN_POSITIONS, SCREEN_POSITION_LABELS, SHOT_SIZES, SHOT_SIZE_LABELS, SHOT_STATUS_LABELS, SHOT_TRANSITIONS, SHOT_TRANSITION_LABELS,
  TIME_OF_DAY_LABELS, TIMES_OF_DAY, WEATHERS, WEATHER_LABELS, type BeatInfo, type BeatKind, type RecipeStage, type ShotCharacterInfo, type ShotInfo,
} from "@drama/shared";
import { api, errorMessage } from "../lib/api";
import { Area, ErrorText, Field, Sheet, formText } from "../components/ui";

interface ShotDetail {
  shot: ShotInfo; projectId: string;
  scene: { id: string; title: string; episodeId: string; environment: { id: string; name: string } | null; characters: Array<{ id: string; name: string }>; angles: Array<{ id: string; name: string }> };
}
interface CharacterDetail { outfits: Array<{ id: string; name: string; archivedAt: string | null }>; expressions: Array<{ id: string; name: string; archivedAt: string | null }> }
interface Recipe {
  recipe: { hash: string; bible: { name: string; version: number; frozenByShot: boolean } | null; prompts: { keyframe: string; video: string }; stages: RecipeStage[];
    lines: Array<{ beatId: string; text: string; voiceVersion: number | null; lipSync: string }> };
  warnings: string[];
}

const s = (ms: number) => `${(ms / 1000).toFixed(ms % 100 ? 2 : 1).replace(".", ",")} s`;
type SheetState = { type: "camera" } | { type: "character"; c?: ShotCharacterInfo } | { type: "beat"; beat?: BeatInfo; after?: BeatInfo } | { type: "recipe" } | { type: "history" };

export function ShotPage() {
  const { id = "" } = useParams();
  const qc = useQueryClient();
  const [sheet, setSheet] = useState<SheetState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const { data, isLoading, isError } = useQuery({ queryKey: ["shot", id], queryFn: () => api.get<ShotDetail>(`/api/shots/${id}`) });
  const run = async (fn: () => Promise<unknown>) => {
    setError(null);
    try { await fn(); await qc.invalidateQueries({ queryKey: ["shot", id] }); void qc.invalidateQueries({ queryKey: ["shots"] }); return true; } catch (e) { setError(errorMessage(e)); return false; }
  };
  if (isLoading) return <p className="text-muted">Chargement…</p>;
  if (isError || !data) return <p className="card text-red-300">Plan introuvable.</p>;
  const { shot, scene } = data;
  const locked = shot.status === "locked";
  const nameOf = (cid: string | null) => shot.characters.find((c) => c.characterId === cid)?.name ?? "";
  const moveBeat = (i: number, d: number) => {
    const ids = shot.beats.map((b) => b.id); const j = i + d;
    if (j < 0 || j >= ids.length) return;
    [ids[i], ids[j]] = [ids[j]!, ids[i]!];
    void run(() => api.post(`/api/shots/${id}/beats/order`, { ids }));
  };
  const overflow = shot.timelineMs > shot.durationMs;

  return (
    <>
      <Link to={`/episodes/${scene.episodeId}`} className="mb-3 inline-flex min-h-11 items-center gap-2 text-muted"><ArrowLeft size={20} />Scène · {scene.title}</Link>
      <div className="flex flex-wrap items-center gap-2">
        <h1 className="text-2xl font-bold">{shot.title}</h1>
        <span className={`rounded-md px-2 py-1 text-sm ${locked ? "bg-brand/25 text-cream" : "bg-line text-muted"}`}>{SHOT_STATUS_LABELS[shot.status]}</span>
        <span className="text-sm text-muted">révision {shot.revision}</span>
      </div>
      {shot.description && <p className="mt-1 text-muted">{shot.description}</p>}
      <div className="my-3"><ErrorText error={error} /></div>

      <div className="mb-4 grid grid-cols-2 gap-2 sm:flex sm:flex-wrap">
        {!locked && <button className="btn-ghost min-h-12" onClick={() => setSheet({ type: "camera" })}><Pencil size={20} />Caméra et plan</button>}
        <Link to={`/shots/${id}/performance`} className="btn-ghost min-h-12"><Drama size={20} />Performance</Link>
        <button className="btn-ghost min-h-12" onClick={() => setSheet({ type: "recipe" })}><FileText size={20} />Recette</button>
        <button className="btn-ghost min-h-12" onClick={() => setSheet({ type: "history" })}><History size={20} />Historique</button>
        <button className="btn-ghost min-h-12" onClick={() => void run(() => api.post(`/api/shots/${id}/duplicate`))}><Copy size={20} />Dupliquer</button>
        {locked
          ? <button className="btn-ghost min-h-12" onClick={() => { if (window.confirm("Déverrouiller ce plan ? Sa mise en scène redevient modifiable et la bible figée est libérée (tracé dans l'historique).")) void run(() => api.post(`/api/shots/${id}/unlock`, { confirm: true })); }}><Unlock size={20} />Déverrouiller</button>
          : <button className="btn-primary min-h-12" onClick={() => { if (window.confirm("Verrouiller ce plan ? Sa mise en scène et la version de bible en service seront figées.")) void run(() => api.post(`/api/shots/${id}/lock`)); }}><Lock size={20} />Verrouiller</button>}
      </div>

      <section className="card mb-4 space-y-1 text-sm" aria-label="Caméra">
        <p><b>{SHOT_SIZE_LABELS[shot.shotSize]}</b> · {CAMERA_HEIGHT_LABELS[shot.cameraHeight]} · {CAMERA_MOVEMENT_LABELS[shot.cameraMovement]}</p>
        <p className="text-muted">Durée {s(shot.durationMs)} · entrée : {SHOT_TRANSITION_LABELS[shot.transitionIn]}{shot.lens ? ` · ${shot.lens}` : ""}
          {scene.environment ? ` · décor : ${scene.environment.name}` : ""}{shot.cameraAngleId ? ` · angle : ${scene.angles.find((a) => a.id === shot.cameraAngleId)?.name ?? ""}` : ""}</p>
        {(shot.timeOfDay || shot.weather) && <p className="text-muted">{shot.timeOfDay ? TIME_OF_DAY_LABELS[shot.timeOfDay as keyof typeof TIME_OF_DAY_LABELS] : ""}{shot.weather ? ` · ${WEATHER_LABELS[shot.weather as keyof typeof WEATHER_LABELS]}` : ""}</p>}
        {shot.continuityNote && <p className="text-muted">Continuité : {shot.continuityNote}</p>}
      </section>

      <section className="card mb-4 space-y-3" aria-labelledby="cast-title">
        <div className="flex items-center justify-between gap-2">
          <h2 id="cast-title" className="text-lg font-semibold">Personnages du plan</h2>
          {!locked && <button className="btn-ghost min-h-11 text-sm" onClick={() => setSheet({ type: "character" })}><UserPlus size={18} />Ajouter</button>}
        </div>
        {shot.characters.length === 0 && <p className="text-muted">Aucun personnage. Ajoute ceux de la scène qui sont à l'image ou hors champ.</p>}
        <ul className="space-y-2">
          {shot.characters.map((c) => (
            <li key={c.characterId} className="flex items-start justify-between gap-2 rounded-xl border border-line p-3">
              <div className="min-w-0 text-sm">
                <p className="text-base font-medium">{c.name} <span className="text-muted">· {SCREEN_POSITION_LABELS[c.screenPosition]}</span></p>
                <p className="text-muted">{[c.outfitName && `Tenue : ${c.outfitName}`, c.expressionName && `Expression : ${c.expressionName}`].filter(Boolean).join(" · ") || "Tenue non précisée"}</p>
                {(c.props || c.marks) && <p className="text-muted">{[c.props && `Accessoires : ${c.props}`, c.marks && `Marques : ${c.marks}`].filter(Boolean).join(" · ")}</p>}
                {c.continuityNote && <p className="text-amber-200">Changement voulu : {c.continuityNote}</p>}
              </div>
              {!locked && (
                <div className="flex shrink-0">
                  <Btn label={`Modifier ${c.name}`} icon={Pencil} onClick={() => setSheet({ type: "character", c })} />
                  <Btn label={`Retirer ${c.name} du plan`} icon={X} onClick={() => void run(() => api.post(`/api/shots/${id}/characters/${c.characterId}/remove`))} />
                </div>
              )}
            </li>
          ))}
        </ul>
      </section>

      <section className="card mb-4 space-y-3" aria-labelledby="beats-title">
        <div className="flex items-center justify-between gap-2">
          <h2 id="beats-title" className="text-lg font-semibold">Mise en scène</h2>
          <span className={`text-sm ${overflow ? "text-amber-300" : "text-muted"}`}>{s(shot.timelineMs)} / {s(shot.durationMs)}</span>
        </div>
        {shot.beats.length === 0 && <p className="text-muted">Aucun temps de jeu. Décris l'action pas à pas : qui fait quoi, regarde qui, dit quoi, réagit comment.</p>}
        <ol className="space-y-2">
          {shot.beats.map((b, i) => (
            <li key={b.id} className={`rounded-xl border p-3 ${b.kind === "line" ? "border-brand/50" : "border-line"}`}>
              <div>
                <div className="min-w-0">
                  <p className="text-xs text-muted">{s(b.startMs)} → {s(b.startMs + b.plannedMs)}{b.timing === "with_previous" ? " · en même temps" : ""}{b.timingSource === "estimated" ? " · durée estimée" : ""}</p>
                  <p className="font-medium">{BEAT_KIND_LABELS[b.kind]}{b.characterId ? ` · ${nameOf(b.characterId)}` : ""}{b.targetCharacterId ? ` → ${nameOf(b.targetCharacterId)}` : ""}</p>
                  {b.line && (
                    <p className="mt-1 flex gap-2 text-base"><MessageSquareQuote size={20} className="shrink-0 text-brand-2" />
                      <span>« {b.line.text} »{b.line.delivery && <span className="text-muted"> ({b.line.delivery})</span>}</span></p>
                  )}
                  {b.line && <p className="text-xs text-muted">{b.line.voiceVersionId ? `Voix : ${b.line.voiceName ?? ""} v${b.line.voiceVersion}` : "Aucune voix validée"} · {LIP_SYNC_LABELS[b.line.lipSync]}</p>}
                  {b.description && <p className="text-sm">{b.description}</p>}
                  <p className="text-xs text-muted">{[b.expressionName && `expression : ${b.expressionName}`, b.bodyRegion && BODY_REGION_LABELS[b.bodyRegion], b.intensity && `intensité ${b.intensity}/5`, b.intention && `intention : ${b.intention}`].filter(Boolean).join(" · ")}</p>
                </div>
                {!locked && (
                  <div className="mt-2 flex flex-wrap justify-end gap-1 border-t border-line pt-2">
                    <Btn label="Monter" icon={ArrowUp} disabled={i === 0} onClick={() => moveBeat(i, -1)} />
                    <Btn label="Descendre" icon={ArrowDown} disabled={i === shot.beats.length - 1} onClick={() => moveBeat(i, 1)} />
                    <Btn label="Modifier" icon={Pencil} onClick={() => setSheet({ type: "beat", beat: b })} />
                    <Btn label="Supprimer" icon={Trash2} onClick={() => { if (window.confirm("Supprimer ce temps de jeu ? (il reste dans l'historique)")) void run(() => api.post(`/api/beats/${b.id}/remove`)); }} />
                    <Btn label="Insérer après" icon={Plus} onClick={() => setSheet({ type: "beat", after: b })} />
                  </div>
                )}
              </div>
            </li>
          ))}
        </ol>
        {!locked && <button className="btn-primary min-h-12 w-full" onClick={() => setSheet({ type: "beat" })}><Plus size={20} />Ajouter un temps de jeu</button>}
      </section>

      {sheet?.type === "camera" && <CameraSheet detail={data} onClose={() => setSheet(null)} run={run} />}
      {sheet?.type === "character" && <CharacterSheet detail={data} current={sheet.c} onClose={() => setSheet(null)} run={run} />}
      {sheet?.type === "beat" && <BeatSheet detail={data} beat={sheet.beat} after={sheet.after} onClose={() => setSheet(null)} run={run} />}
      {sheet?.type === "recipe" && <RecipeSheet shotId={id} onClose={() => setSheet(null)} />}
      {sheet?.type === "history" && <HistorySheet shotId={id} onClose={() => setSheet(null)} />}
    </>
  );
}

function Btn({ label, icon: Icon, onClick, disabled }: { label: string; icon: typeof Pencil; onClick: () => void; disabled?: boolean }) {
  return <button aria-label={label} title={label} disabled={disabled} onClick={onClick} className="flex min-h-11 min-w-11 items-center justify-center rounded-lg text-muted hover:bg-ink hover:text-cream disabled:opacity-30"><Icon size={20} /></button>;
}
type Run = (fn: () => Promise<unknown>) => Promise<boolean>;
function Select({ label, name, value, onChange, defaultValue, options, empty }: {
  label: string; name: string; value?: string; onChange?: (v: string) => void; defaultValue?: string | null; options: Array<[string, string]>; empty?: string;
}) {
  return (
    <div>
      <label className="label" htmlFor={name}>{label}</label>
      <select id={name} name={name} className="input" {...(value !== undefined ? { value, onChange: (e) => onChange?.(e.target.value) } : { defaultValue: defaultValue ?? "" })}>
        {empty !== undefined && <option value="">{empty}</option>}
        {options.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
      </select>
    </div>
  );
}
const opt = <T extends string>(list: readonly T[], labels: Record<T, string>): Array<[string, string]> => list.map((x) => [x, labels[x]]);
const orNull = (v: FormDataEntryValue | null) => (v === null || v === "" ? null : String(v));

function CameraSheet({ detail, onClose, run }: { detail: ShotDetail; onClose: () => void; run: Run }) {
  const { shot, scene } = detail;
  return (
    <Sheet title="Caméra et plan" onClose={onClose}>
      <form className="space-y-3" onSubmit={async (e: FormEvent<HTMLFormElement>) => {
        e.preventDefault();
        const f = new FormData(e.currentTarget);
        const ok = await run(() => api.patch(`/api/shots/${shot.id}`, {
          title: String(f.get("title")).trim(), description: formText(f, "description"), shotSize: f.get("shotSize"), cameraMovement: f.get("cameraMovement"),
          cameraHeight: f.get("cameraHeight"), cameraAngleId: orNull(f.get("cameraAngleId")), lens: formText(f, "lens"),
          durationMs: Math.round(Number(f.get("durationSec")) * 1000), transitionIn: f.get("transitionIn"),
          timeOfDay: orNull(f.get("timeOfDay")), weather: orNull(f.get("weather")), continuityNote: formText(f, "continuityNote"),
          status: f.get("ready") ? "ready" : "draft",
        }));
        if (ok) onClose();
      }}>
        <Field label="Titre" name="title" defaultValue={shot.title} required maxLength={200} />
        <Area label="Description" name="description" defaultValue={shot.description} maxLength={4000} />
        <Select label="Valeur de plan" name="shotSize" defaultValue={shot.shotSize} options={opt(SHOT_SIZES, SHOT_SIZE_LABELS)} />
        <Select label="Hauteur / angle de caméra" name="cameraHeight" defaultValue={shot.cameraHeight} options={opt(CAMERA_HEIGHTS, CAMERA_HEIGHT_LABELS)} />
        <Select label="Mouvement de caméra" name="cameraMovement" defaultValue={shot.cameraMovement} options={opt(CAMERA_MOVEMENTS, CAMERA_MOVEMENT_LABELS)} />
        <Select label="Angle du décor" name="cameraAngleId" defaultValue={shot.cameraAngleId} empty={scene.angles.length ? "Aucun" : "Le décor n'a pas d'angle"} options={scene.angles.map((a) => [a.id, a.name])} />
        <Field label="Objectif (ex. 35 mm)" name="lens" defaultValue={shot.lens} maxLength={100} />
        <Field label="Durée (secondes)" name="durationSec" type="number" defaultValue={shot.durationMs / 1000} required />
        <Select label="Transition d'entrée" name="transitionIn" defaultValue={shot.transitionIn} options={opt(SHOT_TRANSITIONS, SHOT_TRANSITION_LABELS)} />
        <Select label="Moment de la journée" name="timeOfDay" defaultValue={shot.timeOfDay} empty="Non précisé" options={opt(TIMES_OF_DAY, TIME_OF_DAY_LABELS)} />
        <Select label="Météo" name="weather" defaultValue={shot.weather} empty="Non précisée" options={opt(WEATHERS, WEATHER_LABELS)} />
        <Area label="Note de continuité (rupture voulue de moment ou de météo)" name="continuityNote" defaultValue={shot.continuityNote} maxLength={1000} />
        <label className="flex min-h-11 items-center gap-3"><input type="checkbox" name="ready" className="h-6 w-6" defaultChecked={shot.status === "ready"} />Plan prêt (mise en scène terminée)</label>
        <button className="btn-primary min-h-12 w-full">Enregistrer</button>
      </form>
    </Sheet>
  );
}

function useWardrobe(characterId: string | null) {
  return useQuery({
    queryKey: ["character", characterId], enabled: Boolean(characterId),
    queryFn: () => api.get<CharacterDetail>(`/api/characters/${characterId}`),
  });
}

function CharacterSheet({ detail, current, onClose, run }: { detail: ShotDetail; current?: ShotCharacterInfo; onClose: () => void; run: Run }) {
  const inShot = new Set(detail.shot.characters.map((c) => c.characterId));
  const choices = current ? [{ id: current.characterId, name: current.name }] : detail.scene.characters.filter((c) => !inShot.has(c.id));
  const [cid, setCid] = useState(current?.characterId ?? choices[0]?.id ?? "");
  const w = useWardrobe(cid || null);
  if (!choices.length) return <Sheet title="Ajouter un personnage" onClose={onClose}><p className="text-muted">Tous les personnages de la scène sont déjà dans le plan. Ajoute d'abord un personnage à la scène.</p></Sheet>;
  return (
    <Sheet title={current ? `${current.name} dans ce plan` : "Ajouter un personnage"} onClose={onClose}>
      <form className="space-y-3" onSubmit={async (e: FormEvent<HTMLFormElement>) => {
        e.preventDefault();
        const f = new FormData(e.currentTarget);
        const ok = await run(() => api.post(`/api/shots/${detail.shot.id}/characters`, {
          characterId: cid, outfitId: orNull(f.get("outfitId")), expressionId: orNull(f.get("expressionId")), screenPosition: f.get("screenPosition"),
          props: formText(f, "props"), marks: formText(f, "marks"), continuityNote: formText(f, "continuityNote"),
        }));
        if (ok) onClose();
      }}>
        {!current && <Select label="Personnage" name="characterId" value={cid} onChange={setCid} options={choices.map((c) => [c.id, c.name])} />}
        <Select label="Position à l'image" name="screenPosition" defaultValue={current?.screenPosition ?? "center"} options={opt(SCREEN_POSITIONS, SCREEN_POSITION_LABELS)} />
        <Select key={`o${cid}${w.data ? 1 : 0}`} label="Tenue" name="outfitId" defaultValue={current?.outfitId} empty="Non précisée"
          options={(w.data?.outfits ?? []).filter((o) => !o.archivedAt).map((o) => [o.id, o.name])} />
        <Select key={`e${cid}${w.data ? 1 : 0}`} label="Expression de départ" name="expressionId" defaultValue={current?.expressionId} empty="Neutre / non précisée"
          options={(w.data?.expressions ?? []).filter((x) => !x.archivedAt).map((x) => [x.id, x.name])} />
        <Field label="Accessoires (en main, portés)" name="props" defaultValue={current?.props} maxLength={500} />
        <Field label="Marques, coiffure, salissures…" name="marks" defaultValue={current?.marks} maxLength={500} />
        <Field label="Changement voulu par rapport au plan précédent" name="continuityNote" defaultValue={current?.continuityNote} maxLength={500} placeholder="Laisse vide si rien ne doit changer" />
        <button className="btn-primary min-h-12 w-full">Enregistrer</button>
      </form>
    </Sheet>
  );
}

function BeatSheet({ detail, beat, after, onClose, run }: { detail: ShotDetail; beat?: BeatInfo; after?: BeatInfo; onClose: () => void; run: Run }) {
  const { shot } = detail;
  const [kind, setKind] = useState<BeatKind>(beat?.kind ?? "action");
  const [cid, setCid] = useState(beat?.characterId ?? shot.characters[0]?.characterId ?? "");
  const w = useWardrobe(cid || null);
  const noChar = BEAT_KINDS_WITHOUT_CHARACTER.includes(kind);
  const cast: Array<[string, string]> = shot.characters.map((c) => [c.characterId, c.name]);
  return (
    <Sheet title={beat ? "Modifier le temps de jeu" : "Nouveau temps de jeu"} onClose={onClose}>
      <form className="space-y-3" onSubmit={async (e: FormEvent<HTMLFormElement>) => {
        e.preventDefault();
        const f = new FormData(e.currentTarget);
        const dur = String(f.get("durationSec") ?? "").trim();
        const body: Record<string, unknown> = {
          kind, timing: f.get("timing"), characterId: noChar ? null : cid || null,
          targetCharacterId: noChar ? null : orNull(f.get("targetCharacterId")), expressionId: noChar ? null : orNull(f.get("expressionId")),
          bodyRegion: noChar ? null : orNull(f.get("bodyRegion")), description: formText(f, "description"), intention: formText(f, "intention"),
          intensity: f.get("intensity") ? Number(f.get("intensity")) : null, durationMs: dur ? Math.round(Number(dur) * 1000) : null,
        };
        if (kind === "line") {
          body.line = { text: String(f.get("text") ?? "").trim(), delivery: formText(f, "delivery"), pronunciation: formText(f, "pronunciation"),
            language: formText(f, "language"), lipSync: f.get("lipSync"), ...(f.get("refreshVoice") ? { refreshVoice: true } : {}) };
        }
        if (after) body.afterBeatId = after.id;
        const ok = await run(() => beat ? api.patch(`/api/beats/${beat.id}`, body) : api.post(`/api/shots/${shot.id}/beats`, body));
        if (ok) onClose();
      }}>
        <Select label="Type" name="kind" value={kind} onChange={(v) => setKind(v as BeatKind)} options={opt(BEAT_KINDS, BEAT_KIND_LABELS)} />
        {!noChar && (shot.characters.length
          ? <Select label="Qui joue" name="characterId" value={cid} onChange={setCid} options={cast} />
          : <p className="rounded-xl bg-amber-500/15 p-3 text-amber-200">Ajoute d'abord un personnage au plan.</p>)}
        {kind === "line" && <>
          <Area label="Réplique" name="text" defaultValue={beat?.line?.text} rows={3} maxLength={2000} />
          <Field label="Jeu / ton (ex. amusée, à voix basse)" name="delivery" defaultValue={beat?.line?.delivery} maxLength={500} />
          <Field label="Prononciation particulière" name="pronunciation" defaultValue={beat?.line?.pronunciation} maxLength={500} />
          <Field label="Langue (ex. fr-BE)" name="language" defaultValue={beat?.line?.language} maxLength={10} />
          <Select label="Lèvres" name="lipSync" defaultValue={beat?.line?.lipSync ?? "on_screen"} options={opt(LIP_SYNC_MODES, LIP_SYNC_LABELS)} />
          {beat?.line && <label className="flex min-h-11 items-center gap-3"><input type="checkbox" name="refreshVoice" className="h-6 w-6" />Remplacer la voix figée par la voix en service du personnage</label>}
          {!beat && <p className="text-sm text-muted">La voix en service du personnage sera figée dans cette réplique.</p>}
        </>}
        {!noChar && <Select label="Vers / en réaction à" name="targetCharacterId" defaultValue={beat?.targetCharacterId} empty="Personne" options={cast.filter(([v]) => v !== cid)} />}
        {!noChar && <Select key={`x${cid}${w.data ? 1 : 0}`} label="Expression" name="expressionId" defaultValue={beat?.expressionId} empty="Aucune"
          options={(w.data?.expressions ?? []).filter((x) => !x.archivedAt).map((x) => [x.id, x.name])} />}
        {!noChar && <Select label="Partie du corps" name="bodyRegion" defaultValue={beat?.bodyRegion} empty="Non précisée" options={opt(BODY_REGIONS, BODY_REGION_LABELS)} />}
        <Area label={kind === "line" ? "Action pendant la réplique (facultatif)" : "Ce qui se passe"} name="description" defaultValue={beat?.description} rows={2} maxLength={2000} />
        <Field label="Intention / sous-texte" name="intention" defaultValue={beat?.intention} maxLength={1000} />
        <Select label="Intensité" name="intensity" defaultValue={beat?.intensity ? String(beat.intensity) : ""} empty="Non précisée" options={[["1", "1 · très retenue"], ["2", "2"], ["3", "3 · normale"], ["4", "4"], ["5", "5 · très forte"]]} />
        <Select label="Enchaînement" name="timing" defaultValue={beat?.timing ?? "after_previous"} options={opt(BEAT_TIMINGS, BEAT_TIMING_LABELS)} />
        <Field label="Durée en secondes (vide = automatique)" name="durationSec" type="number" defaultValue={beat?.durationMs ? beat.durationMs / 1000 : null} />
        <button className="btn-primary min-h-12 w-full">Enregistrer</button>
      </form>
    </Sheet>
  );
}

function RecipeSheet({ shotId, onClose }: { shotId: string; onClose: () => void }) {
  const { data, isLoading, isError } = useQuery({ queryKey: ["recipe", shotId], queryFn: () => api.get<Recipe>(`/api/shots/${shotId}/recipe`) });
  return (
    <Sheet title="Recette du plan (à blanc)" onClose={onClose}>
      {isLoading && <p className="text-muted">Calcul…</p>}
      {isError && <p className="text-red-300">Recette indisponible.</p>}
      {data && (
        <div className="space-y-4 text-sm">
          <p className="rounded-xl bg-panel p-3">Aucun envoi : c'est l'intention neutre que chaque moteur traduira. Empreinte <code>{data.recipe.hash.slice(0, 12)}</code></p>
          <p>{data.recipe.bible ? <>Bible : <b>{data.recipe.bible.name}</b> v{data.recipe.bible.version}{data.recipe.bible.frozenByShot ? " (figée par le verrouillage)" : " (en service)"}</> : <span className="text-amber-300">Aucune bible validée</span>}</p>
          {data.warnings.length > 0 && <ul className="space-y-1 rounded-xl bg-amber-500/10 p-3 text-amber-200">{data.warnings.map((w) => <li key={w}>{w}</li>)}</ul>}
          <div><h3 className="mb-1 font-semibold">Image clé</h3><pre className="whitespace-pre-wrap rounded-xl bg-panel p-3">{data.recipe.prompts.keyframe}</pre></div>
          <div><h3 className="mb-1 font-semibold">Animation</h3><pre className="whitespace-pre-wrap rounded-xl bg-panel p-3">{data.recipe.prompts.video}</pre></div>
          <div>
            <h3 className="mb-1 font-semibold">Étapes de production</h3>
            <ul className="space-y-1">
              {data.recipe.stages.map((st) => (
                <li key={st.id} className="rounded-xl border border-line p-2">
                  <b>{st.label}</b>
                  <span className="text-muted">{st.dependsOn.length ? ` · après : ${st.dependsOn.length} étape(s)` : ""}</span>
                  <br />
                  {st.models.length
                    ? <span className="text-muted">{st.models.length} moteur(s) : {st.models.map((m) => `${m.label}${m.simulated ? " (simulé)" : ""}`).join(", ")}</span>
                    : <span className="text-amber-300">Aucun moteur branché — prévu en phase {st.plannedPhase}</span>}
                </li>
              ))}
            </ul>
          </div>
        </div>
      )}
    </Sheet>
  );
}

function HistorySheet({ shotId, onClose }: { shotId: string; onClose: () => void }) {
  const { data } = useQuery({ queryKey: ["shot-revisions", shotId], queryFn: () => api.get<{ revisions: Array<{ revision: number; reason: string; createdAt: string }> }>(`/api/shots/${shotId}/revisions`) });
  return (
    <Sheet title="Historique du plan" onClose={onClose}>
      <ol className="space-y-2">
        {data?.revisions.map((r) => (
          <li key={r.revision} className="rounded-xl border border-line p-3 text-sm">
            <b>Révision {r.revision}</b> · {new Date(r.createdAt).toLocaleString("fr-BE")}<br /><span className="text-muted">{r.reason}</span>
          </li>
        ))}
      </ol>
    </Sheet>
  );
}
