import { useState, type FormEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useParams } from "react-router";
import { Clapperboard, Archive, ArrowDown, ArrowLeft, ArrowUp, Camera, Image as ImageIcon, Map as MapIcon, Pencil, Plus, Users, X } from "lucide-react";
import { api, errorMessage, fileUrl } from "../lib/api";
import { Empty, Area, ErrorText, Field, Sheet, formText } from "../components/ui";
import { EpisodeStoryboardTools, ScenePlans } from "../components/storyboard";

interface SceneRef { id: string; label: string; note: string | null; characterReferenceId: string | null; environmentReferenceId: string | null; image: { assetId: string; version: number } | null }
interface Scene {
  id: string; title: string; description: string | null; position: number; sequenceId: string;
  environmentId: string | null; environmentVariantId: string | null; cameraAngleId: string | null;
  environmentName: string | null; variantName: string | null; angleName: string | null;
  characters: Array<{ characterId: string; name: string; note: string | null }>; references: SceneRef[];
}
interface Sequence { id: string; title: string; description: string | null; position: number; scenes: Scene[] }
interface EpisodeDetail {
  episode: { id: string; number: number; title: string; synopsis: string | null };
  projectId: string; projectName: string; seasonNumber: number;
  cast: Array<{ characterId: string; name: string; role: string | null }>;
  environments: Array<{ environmentId: string; name: string }>;
  sequences: Sequence[];
}
interface EnvDetail {
  variants: Array<{ id: string; name: string }>; angles: Array<{ id: string; name: string }>;
  references: Array<{ id: string; label: string | null; kind: string; current: { assetId: string; assetVersion: number } | null }>;
}

type SheetState =
  | { type: "sequence"; seq?: Sequence }
  | { type: "scene"; seq: Sequence; scene?: Scene }
  | { type: "characters"; scene: Scene }
  | { type: "refs"; scene: Scene }
  | { type: "episode" };

export function EpisodePage() {
  const { id = "" } = useParams();
  const qc = useQueryClient();
  const [sheet, setSheet] = useState<SheetState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const { data, isLoading, isError } = useQuery({ queryKey: ["episode", id], queryFn: () => api.get<EpisodeDetail>(`/api/episodes/${id}`) });
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ["episode", id] });
    void qc.invalidateQueries({ queryKey: ["dashboard"] });
    void qc.invalidateQueries({ queryKey: ["environment"] });
    void qc.invalidateQueries({ queryKey: ["character"] });
  };
  const run = async (fn: () => Promise<unknown>) => { setError(null); try { await fn(); refresh(); return true; } catch (e) { setError(errorMessage(e)); return false; } };
  const move = <T extends { id: string }>(list: T[], index: number, delta: number) => {
    const ids = list.map((x) => x.id);
    const j = index + delta;
    if (j < 0 || j >= ids.length) return null;
    [ids[index], ids[j]] = [ids[j]!, ids[index]!];
    return ids;
  };

  if (isLoading) return <p className="text-muted">Chargement…</p>;
  if (isError || !data) return <p className="card text-red-300">Épisode introuvable.</p>;

  return (
    <>
      <Link to={`/projects/${data.projectId}`} className="mb-3 inline-flex min-h-11 items-center gap-2 text-muted"><ArrowLeft size={20} />{data.projectName}</Link>
      <h1 className="text-2xl font-bold">S{data.seasonNumber}E{data.episode.number} · {data.episode.title}</h1>
      {data.episode.synopsis && <p className="mt-1 text-muted">{data.episode.synopsis}</p>}
      <button className="btn-ghost mt-2 min-h-11 text-sm" onClick={() => setSheet({ type: "episode" })}><Pencil size={16} />Modifier le titre et le synopsis</button>
      <div className="my-4"><ErrorText error={error} /></div>
      <EpisodeStoryboardTools episodeId={id} />

      <div className="mb-3 flex items-center justify-between gap-3">
        <h2 className="text-lg font-semibold">Séquences et scènes</h2>
        <button className="btn-primary text-sm" onClick={() => setSheet({ type: "sequence" })}><Plus size={18} />Séquence</button>
      </div>
      {data.sequences.length === 0 && <Empty icon={Clapperboard} title="Écris la première séquence" text="Une séquence regroupe des scènes ; chaque scène se découpe ensuite en plans." />}

      <ol className="space-y-4">
        {data.sequences.map((seq, si) => (
          <li key={seq.id} className="card space-y-3">
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <h3 className="font-semibold">Séquence {si + 1} · {seq.title}</h3>
                {seq.description && <p className="text-sm text-muted">{seq.description}</p>}
              </div>
              <div className="flex shrink-0">
                <IconBtn label={`Monter la séquence ${seq.title}`} icon={ArrowUp} disabled={si === 0}
                  onClick={() => { const ids = move(data.sequences, si, -1); if (ids) void run(() => api.post(`/api/episodes/${id}/sequences/order`, { ids })); }} />
                <IconBtn label={`Descendre la séquence ${seq.title}`} icon={ArrowDown} disabled={si === data.sequences.length - 1}
                  onClick={() => { const ids = move(data.sequences, si, 1); if (ids) void run(() => api.post(`/api/episodes/${id}/sequences/order`, { ids })); }} />
                <IconBtn label={`Modifier la séquence ${seq.title}`} icon={Pencil} onClick={() => setSheet({ type: "sequence", seq })} />
                <IconBtn label={`Archiver la séquence ${seq.title}`} icon={Archive}
                  onClick={() => { if (window.confirm(`Archiver la séquence « ${seq.title} » et ses scènes ?`)) void run(() => api.post(`/api/sequences/${seq.id}/archive`)); }} />
              </div>
            </div>

            <ol className="space-y-2">
              {seq.scenes.map((sc, ci) => (
                <li key={sc.id} className="space-y-2 rounded-xl border border-line p-3">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="font-medium">Scène {ci + 1} · {sc.title}</p>
                      <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted">
                        <span className="inline-flex items-center gap-1"><MapIcon size={14} />{sc.environmentName ?? "Pas de décor"}{sc.variantName ? ` · ${sc.variantName}` : ""}</span>
                        {sc.angleName && <span className="inline-flex items-center gap-1"><Camera size={14} />{sc.angleName}</span>}
                      </p>
                      {sc.description && <p className="mt-1 text-sm text-muted">{sc.description}</p>}
                    </div>
                    <div className="flex shrink-0">
                      <IconBtn label={`Monter la scène ${sc.title}`} icon={ArrowUp} disabled={ci === 0}
                        onClick={() => { const ids = move(seq.scenes, ci, -1); if (ids) void run(() => api.post(`/api/sequences/${seq.id}/scenes/order`, { ids })); }} />
                      <IconBtn label={`Descendre la scène ${sc.title}`} icon={ArrowDown} disabled={ci === seq.scenes.length - 1}
                        onClick={() => { const ids = move(seq.scenes, ci, 1); if (ids) void run(() => api.post(`/api/sequences/${seq.id}/scenes/order`, { ids })); }} />
                      <IconBtn label={`Modifier la scène ${sc.title}`} icon={Pencil} onClick={() => setSheet({ type: "scene", seq, scene: sc })} />
                      <IconBtn label={`Archiver la scène ${sc.title}`} icon={Archive}
                        onClick={() => { if (window.confirm(`Archiver la scène « ${sc.title} » ?`)) void run(() => api.post(`/api/scenes/${sc.id}/archive`)); }} />
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    {sc.characters.map((c) => (
                      <span key={c.characterId} className="inline-flex min-h-9 items-center gap-1 rounded-lg bg-panel pl-3 text-sm">
                        {c.name}
                        <button aria-label={`Retirer ${c.name} de la scène`} className="p-2 text-muted hover:text-red-300"
                          onClick={() => void run(() => api.post(`/api/scenes/${sc.id}/characters/${c.characterId}/remove`))}><X size={14} /></button>
                      </span>
                    ))}
                    <button className="btn-ghost min-h-9 px-3 text-xs" onClick={() => setSheet({ type: "characters", scene: sc })}><Users size={16} />Personnages</button>
                    <button className="btn-ghost min-h-9 px-3 text-xs" onClick={() => setSheet({ type: "refs", scene: sc })}><ImageIcon size={16} />Références</button>
                  </div>
                  {sc.references.length > 0 && (
                    <ul className="grid grid-cols-4 gap-2 sm:grid-cols-6">
                      {sc.references.map((r) => (
                        <li key={r.id} className="relative">
                          {r.image && <img src={fileUrl(r.image.assetId, r.image.version)} alt={r.label} className="aspect-square w-full rounded-lg object-cover" />}
                          <button aria-label={`Désépingler ${r.label}`} className="absolute right-1 top-1 rounded-full bg-black/70 p-1"
                            onClick={() => void run(() => api.post(`/api/scenes/${sc.id}/references/${r.id}/remove`))}><X size={14} /></button>
                        </li>
                      ))}
                    </ul>
                  )}
                  <ScenePlans sceneId={sc.id} />
                  <Link to={`/scenes/${sc.id}/production`} className="btn-ghost mt-2 min-h-12 w-full text-sm">Produire la scène « {sc.title} »</Link>
                </li>
              ))}
            </ol>
            <button className="btn-ghost w-full text-sm" onClick={() => setSheet({ type: "scene", seq })}><Plus size={18} />Ajouter une scène</button>
          </li>
        ))}
      </ol>

      {sheet?.type === "episode" && (
        <Sheet title="Épisode" onClose={() => setSheet(null)}>
          <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); const f = new FormData(e.currentTarget);
            void run(() => api.patch(`/api/episodes/${id}`, { title: formText(f, "title"), synopsis: formText(f, "synopsis") })).then((ok) => ok && setSheet(null)); }}>
            <Field label="Titre" name="title" defaultValue={data.episode.title} required maxLength={200} />
            <Area label="Synopsis" name="synopsis" defaultValue={data.episode.synopsis} rows={5} maxLength={8000} />
            <button className="btn-primary min-h-12 w-full" type="submit">Enregistrer</button>
          </form>
        </Sheet>
      )}
      {sheet?.type === "sequence" && (
        <Sheet title={sheet.seq ? "Modifier la séquence" : "Nouvelle séquence"} onClose={() => setSheet(null)}>
          <form className="space-y-3" onSubmit={async (e: FormEvent<HTMLFormElement>) => {
            e.preventDefault();
            const f = new FormData(e.currentTarget);
            const body = { title: String(f.get("title")).trim(), description: formText(f, "description") };
            const ok = await run(() => sheet.seq ? api.patch(`/api/sequences/${sheet.seq.id}`, body) : api.post(`/api/episodes/${id}/sequences`, body));
            if (ok) setSheet(null);
          }}>
            <Field label="Titre" name="title" defaultValue={sheet.seq?.title} required maxLength={200} />
            <Area label="Description" name="description" defaultValue={sheet.seq?.description} maxLength={8000} />
            <ErrorText error={error} />
            <button className="btn-primary w-full">Enregistrer</button>
          </form>
        </Sheet>
      )}
      {sheet?.type === "scene" && (
        <SceneForm episode={data} seq={sheet.seq} scene={sheet.scene} onClose={() => setSheet(null)} onSaved={() => { setSheet(null); refresh(); }} />
      )}
      {sheet?.type === "characters" && (
        <CharactersSheet projectId={data.projectId} scene={sheet.scene} onClose={() => setSheet(null)} onChange={refresh} />
      )}
      {sheet?.type === "refs" && (
        <RefsSheet scene={sheet.scene} onClose={() => setSheet(null)} onChange={refresh} />
      )}
    </>
  );
}

function IconBtn({ label, icon: Icon, onClick, disabled }: { label: string; icon: typeof Pencil; onClick: () => void; disabled?: boolean }) {
  return <button aria-label={label} title={label} disabled={disabled} onClick={onClick} className="rounded-lg p-2 text-muted hover:bg-ink hover:text-cream disabled:opacity-30"><Icon size={18} /></button>;
}

function SceneForm({ episode, seq, scene, onClose, onSaved }: { episode: EpisodeDetail; seq: Sequence; scene?: Scene; onClose: () => void; onSaved: () => void }) {
  const [envId, setEnvId] = useState<string>(scene?.environmentId ?? "");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const envs = useQuery({ queryKey: ["environments", "project", episode.projectId], queryFn: () => api.get<{ items: Array<{ id: string; name: string }> }>(`/api/environments?projectId=${episode.projectId}`) });
  const envDetail = useQuery({ queryKey: ["environment", envId], queryFn: () => api.get<EnvDetail>(`/api/environments/${envId}`), enabled: Boolean(envId) });

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setBusy(true); setError(null);
    const f = new FormData(e.currentTarget);
    const body: Record<string, unknown> = {
      title: String(f.get("title")).trim(), description: formText(f, "description"),
      environmentId: envId || null,
      environmentVariantId: envId ? (String(f.get("variant") ?? "") || null) : null,
      cameraAngleId: envId ? (String(f.get("angle") ?? "") || null) : null,
    };
    const target = String(f.get("sequenceId") ?? seq.id);
    if (scene && target !== scene.sequenceId) body.sequenceId = target;
    try {
      if (scene) await api.patch(`/api/scenes/${scene.id}`, body);
      else await api.post(`/api/sequences/${seq.id}/scenes`, body);
      onSaved();
    } catch (err) { setError(errorMessage(err)); } finally { setBusy(false); }
  }

  return (
    <Sheet title={scene ? "Modifier la scène" : "Nouvelle scène"} onClose={onClose}>
      <form className="space-y-3" onSubmit={submit}>
        <Field label="Titre" name="title" defaultValue={scene?.title} required maxLength={200} />
        <Area label="Description" name="description" defaultValue={scene?.description} maxLength={8000} />
        <div>
          <label className="label" htmlFor="env">Décor</label>
          <select className="input" id="env" value={envId} onChange={(e) => setEnvId(e.target.value)}>
            <option value="">Aucun décor</option>
            {envs.data?.items.map((en) => <option key={en.id} value={en.id}>{en.name}</option>)}
          </select>
          {envs.data && envs.data.items.length === 0 && <p className="mt-1 text-xs text-muted">Aucun décor relié à ce projet : relie-en un depuis la page du décor (onglet « Projets & scènes »).</p>}
        </div>
        {envId && envDetail.data && (
          <div className="grid gap-3 sm:grid-cols-2" key={envId}>
            <div>
              <label className="label" htmlFor="variant">Variante</label>
              <select className="input" id="variant" name="variant" defaultValue={scene?.environmentId === envId ? scene?.environmentVariantId ?? "" : ""}>
                <option value="">Par défaut / aucune</option>
                {envDetail.data.variants.map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}
              </select>
            </div>
            <div>
              <label className="label" htmlFor="angle">Angle de caméra</label>
              <select className="input" id="angle" name="angle" defaultValue={scene?.environmentId === envId ? scene?.cameraAngleId ?? "" : ""}>
                <option value="">Aucun</option>
                {envDetail.data.angles.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
              </select>
            </div>
          </div>
        )}
        {scene && (
          <div>
            <label className="label" htmlFor="sequenceId">Séquence</label>
            <select className="input" id="sequenceId" name="sequenceId" defaultValue={scene.sequenceId}>
              {episode.sequences.map((s) => <option key={s.id} value={s.id}>{s.title}</option>)}
            </select>
          </div>
        )}
        <ErrorText error={error} />
        <button className="btn-primary w-full" disabled={busy}>Enregistrer</button>
      </form>
    </Sheet>
  );
}

function CharactersSheet({ projectId, scene, onClose, onChange }: { projectId: string; scene: Scene; onClose: () => void; onChange: () => void }) {
  const [error, setError] = useState<string | null>(null);
  const project = useQuery({ queryKey: ["project", projectId], queryFn: () => api.get<{ characters: Array<{ id: string; name: string }> }>(`/api/projects/${projectId}`) });
  const present = new Set(scene.characters.map((c) => c.characterId));
  const candidates = project.data?.characters.filter((c) => !present.has(c.id)) ?? [];
  return (
    <Sheet title={`Personnages — ${scene.title}`} onClose={onClose}>
      {candidates.length ? (
        <ul className="space-y-2">
          {candidates.map((c) => (
            <li key={c.id}>
              <button className="btn-ghost w-full justify-between" onClick={async () => {
                setError(null);
                try { await api.post(`/api/scenes/${scene.id}/characters`, { characterId: c.id }); onChange(); onClose(); } catch (e) { setError(errorMessage(e)); }
              }}>{c.name}<Plus size={18} /></button>
            </li>
          ))}
        </ul>
      ) : <p className="text-muted">Tous les personnages du projet sont déjà dans la scène (ajoute-en au projet depuis leur fiche).</p>}
      <div className="mt-3"><ErrorText error={error} /></div>
    </Sheet>
  );
}

function RefsSheet({ scene, onClose, onChange }: { scene: Scene; onClose: () => void; onChange: () => void }) {
  const [error, setError] = useState<string | null>(null);
  const pinned = new Set(scene.references.flatMap((r) => [r.characterReferenceId, r.environmentReferenceId]).filter(Boolean));
  const env = useQuery({ queryKey: ["environment", scene.environmentId], queryFn: () => api.get<EnvDetail>(`/api/environments/${scene.environmentId}`), enabled: Boolean(scene.environmentId) });
  const chars = useQuery({
    queryKey: ["scene-chars", scene.id, scene.characters.map((c) => c.characterId).join()],
    queryFn: () => Promise.all(scene.characters.map((c) => api.get<{ character: { name: string }; references: EnvDetail["references"] }>(`/api/characters/${c.characterId}`))),
  });
  const pin = async (body: Record<string, string>) => {
    setError(null);
    try { await api.post(`/api/scenes/${scene.id}/references`, body); onChange(); onClose(); } catch (e) { setError(errorMessage(e)); }
  };
  const Grid = ({ refs, field }: { refs: EnvDetail["references"]; field: "environmentReferenceId" | "characterReferenceId" }) => (
    <ul className="grid auto-rows-fr grid-cols-3 gap-2 sm:grid-cols-4">
      {refs.filter((r) => r.current && !pinned.has(r.id)).map((r) => (
        <li key={r.id}>
          <button className="flex h-full w-full flex-col gap-1 rounded-xl border border-line p-1 text-left hover:border-brand" onClick={() => void pin({ [field]: r.id })}>
            <img src={fileUrl(r.current!.assetId, r.current!.assetVersion)} alt={r.label ?? r.kind} className="aspect-square w-full rounded-lg object-cover" />
            <span className="truncate px-1 text-xs">{r.label ?? r.kind}</span>
          </button>
        </li>
      ))}
    </ul>
  );
  return (
    <Sheet title={`Épingler des références — ${scene.title}`} onClose={onClose}>
      <div className="space-y-4">
        <section>
          <h3 className="mb-2 font-semibold">Décor{scene.environmentName ? ` : ${scene.environmentName}` : ""}</h3>
          {scene.environmentId ? (env.data ? <Grid refs={env.data.references} field="environmentReferenceId" /> : <p className="text-muted">Chargement…</p>)
            : <p className="text-sm text-muted">Choisis d'abord un décor pour la scène.</p>}
        </section>
        {(chars.data ?? []).map((c, i) => (
          <section key={scene.characters[i]!.characterId}>
            <h3 className="mb-2 font-semibold">{c.character.name}</h3>
            <Grid refs={c.references} field="characterReferenceId" />
          </section>
        ))}
        {scene.characters.length === 0 && <p className="text-sm text-muted">Ajoute des personnages à la scène pour épingler leurs références.</p>}
        <ErrorText error={error} />
      </div>
    </Sheet>
  );
}
