import { useState, type FormEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate, useParams } from "react-router";
import { Archive, ArrowLeft, Camera, CloudRain, Map as MapIcon, Pencil, Pin, Plus, Sofa } from "lucide-react";
import {
  ENVIRONMENT_CATEGORIES, ENVIRONMENT_CATEGORY_LABELS, ENVIRONMENT_REFERENCE_KIND_LABELS, PROP_CATEGORIES, PROP_CATEGORY_LABELS,
  SHOT_TYPES, SHOT_TYPE_LABELS, TIMES_OF_DAY, TIME_OF_DAY_LABELS, WEATHERS, WEATHER_LABELS, type EnvironmentReferenceKind,
} from "@drama/shared";
import { api, errorMessage, fileUrl } from "../lib/api";
import { ReferenceTile, useReferenceActions, type BaseReference } from "../components/references";
import { Area, ErrorText, Field, ListEditor, Sheet, formText } from "../components/ui";

interface EnvReference extends BaseReference { kind: EnvironmentReferenceKind; variantId: string | null; angleId: string | null; propId: string | null }
interface Environment {
  id: string; name: string; category: (typeof ENVIRONMENT_CATEGORIES)[number]; description: string | null; location: string | null;
  palette: Array<{ hex: string; label?: string }>; lighting: string | null; mood: string | null; identityPrompt: string | null;
  neverChange: string[]; allowedVariations: string[]; revision: number; archivedAt: string | null;
}
interface Variant { id: string; name: string; timeOfDay: (typeof TIMES_OF_DAY)[number]; weather: (typeof WEATHERS)[number]; season: string | null; lighting: string | null; mood: string | null; promptAddition: string | null; isDefault: boolean }
interface Angle { id: string; name: string; shotType: (typeof SHOT_TYPES)[number]; description: string | null; cameraPosition: string | null; lens: string | null }
interface Prop { id: string; name: string; category: (typeof PROP_CATEGORIES)[number]; description: string | null; placement: string | null; isFixed: boolean }
interface Detail {
  environment: Environment; projects: Array<{ id: string; name: string }>; variants: Variant[]; angles: Angle[]; props: Prop[];
  references: EnvReference[];
  episodes: Array<{ id: string; number: number; title: string; seasonNumber: number; projectId: string; projectName: string }>;
  scenes: Array<{ id: string; title: string; episodeId: string; episodeTitle: string; sequenceTitle: string }>;
}

const TABS = [
  { id: "identity", label: "Identité" }, { id: "refs", label: "Références" }, { id: "variants", label: "Variantes" },
  { id: "angles", label: "Angles" }, { id: "props", label: "Objets" }, { id: "coherence", label: "Cohérence" }, { id: "usage", label: "Projets & scènes" },
] as const;
type Tab = (typeof TABS)[number]["id"];
type PickTarget = { kind: EnvironmentReferenceKind; title: string; variantId?: string; angleId?: string; propId?: string };

function useSave() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true); setError(null); setSaved(false);
    try { await fn(); setSaved(true); } catch (e) { setError(errorMessage(e)); } finally { setBusy(false); }
  };
  return { busy, error, saved, run };
}
function SaveBar({ busy, error, saved }: { busy: boolean; error: string | null; saved: boolean }) {
  return (
    <div className="space-y-2">
      <ErrorText error={error} />
      {saved && <p className="text-sm text-emerald-300">Enregistré.</p>}
      <button className="btn-primary w-full sm:w-auto" disabled={busy}>{busy ? "Enregistrement…" : "Enregistrer"}</button>
    </div>
  );
}

export function EnvironmentPage() {
  const { id = "" } = useParams();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [tab, setTab] = useState<Tab>("identity");
  const { data, isLoading, error } = useQuery({ queryKey: ["environment", id], queryFn: () => api.get<Detail>(`/api/environments/${id}`) });
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ["environment", id] });
    void qc.invalidateQueries({ queryKey: ["environments"] });
  };
  const actions = useReferenceActions<PickTarget>({
    apiPrefix: "/api/environment-references", onChange: refresh,
    titleOf: (r) => r.label || ENVIRONMENT_REFERENCE_KIND_LABELS[(r as EnvReference).kind],
    create: (t, assetId) => api.post(`/api/environments/${id}/references`, {
      kind: t.kind, assetId, variantId: t.variantId, angleId: t.angleId, propId: t.propId,
      label: ["detail", "other", "lighting", "mood"].includes(t.kind) ? t.title : undefined,
    }),
  });

  if (isLoading) return <p className="text-muted">Chargement…</p>;
  if (error || !data) return <p className="card text-red-300">Décor introuvable.</p>;
  const e = data.environment;
  const cover = data.references.find((r) => r.kind === "establishing" && r.isPriority) ?? data.references.find((r) => r.kind === "establishing");
  const refsOf = (key: "variantId" | "angleId" | "propId", itemId: string) => data.references.filter((r) => r[key] === itemId);

  async function archiveOrRestore() {
    if (e.archivedAt) { await api.post(`/api/environments/${id}/restore`); refresh(); return; }
    if (!window.confirm(`Archiver « ${e.name} » ? Rien n'est supprimé, tu pourras le restaurer.`)) return;
    await api.post(`/api/environments/${id}/archive`);
    refresh();
    void qc.invalidateQueries({ queryKey: ["dashboard"] });
    navigate("/environments");
  }

  const itemImages = (key: "variantId" | "angleId" | "propId", kind: EnvironmentReferenceKind, itemId: string, name: string) => (
    <ul className="grid auto-rows-fr grid-cols-2 gap-2 sm:grid-cols-4">
      {refsOf(key, itemId).map((r) => <li key={r.id}><ReferenceTile aspect="aspect-video" title={r.label || "Image"} r={r} onAdd={() => {}} onOpen={actions.setOpen} /></li>)}
      <li><ReferenceTile aspect="aspect-video" title="Image" onOpen={() => {}} onAdd={() => actions.setPicking({ kind, title: `${name} — image`, [key]: itemId })} /></li>
    </ul>
  );

  return (
    <>
      <Link to="/environments" className="mb-3 inline-flex min-h-11 items-center gap-2 text-muted"><ArrowLeft size={20} />Décors</Link>
      <header className="mb-4 flex items-center gap-4">
        {cover?.current
          ? <img src={fileUrl(cover.current.assetId, cover.current.assetVersion)} alt="" className="h-20 w-32 shrink-0 rounded-2xl object-cover" />
          : <span className="flex h-20 w-32 shrink-0 items-center justify-center rounded-2xl bg-panel"><MapIcon size={36} className="text-muted" /></span>}
        <div className="min-w-0 flex-1">
          <h1 className="truncate text-2xl font-bold">{e.name}</h1>
          <p className="text-sm text-muted">{ENVIRONMENT_CATEGORY_LABELS[e.category]} · révision {e.revision}{e.archivedAt ? " · archivé" : ""}</p>
        </div>
        <button className="btn-ghost shrink-0 px-3 text-sm" onClick={() => void archiveOrRestore()}>
          <Archive size={18} /><span className="hidden sm:inline">{e.archivedAt ? "Restaurer" : "Archiver"}</span>
        </button>
      </header>

      <nav className="-mx-4 mb-4 flex gap-2 overflow-x-auto px-4 pb-1" aria-label="Sections du décor">
        {TABS.map((t) => (
          <button key={t.id} onClick={() => setTab(t.id)} aria-current={tab === t.id}
            className={`btn min-h-11 shrink-0 px-4 text-sm ${tab === t.id ? "bg-brand text-cream" : "border border-line"}`}>{t.label}</button>
        ))}
      </nav>

      {tab === "identity" && <IdentityTab e={e} onSaved={refresh} />}

      {tab === "refs" && (
        <div className="space-y-5">
          <section>
            <h2 className="mb-2 font-semibold">Plan d'ensemble</h2>
            <ul className="grid auto-rows-fr grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {data.references.filter((r) => r.kind === "establishing").map((r) => (
                <li key={r.id}><ReferenceTile aspect="aspect-video" title={r.label || "Plan d'ensemble"} r={r} onAdd={() => {}} onOpen={actions.setOpen} /></li>
              ))}
              <li><ReferenceTile aspect="aspect-video" title="Plan d'ensemble" onOpen={() => {}} onAdd={() => actions.setPicking({ kind: "establishing", title: "Plan d'ensemble" })} /></li>
            </ul>
          </section>
          <section>
            <h2 className="mb-2 font-semibold">Détails, éclairage, ambiance</h2>
            <ul className="grid auto-rows-fr grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
              {data.references.filter((r) => ["detail", "lighting", "mood", "other"].includes(r.kind)).map((r) => (
                <li key={r.id}><ReferenceTile aspect="aspect-video" title={r.label || ENVIRONMENT_REFERENCE_KIND_LABELS[r.kind]} r={r} onAdd={() => {}} onOpen={actions.setOpen} /></li>
              ))}
              {(["detail", "lighting", "mood"] as const).map((k) => (
                <li key={k}>
                  <button className="card flex h-full min-h-28 w-full flex-col items-center justify-center gap-2 border-dashed text-sm hover:border-brand"
                    onClick={() => { const n = window.prompt(`Nom (${ENVIRONMENT_REFERENCE_KIND_LABELS[k]})`, ENVIRONMENT_REFERENCE_KIND_LABELS[k]); if (n) actions.setPicking({ kind: k, title: n }); }}>
                    <Plus size={22} />{ENVIRONMENT_REFERENCE_KIND_LABELS[k]}
                  </button>
                </li>
              ))}
            </ul>
          </section>
        </div>
      )}

      {tab === "variants" && (
        <ItemList<Variant> envId={id} path="variants" items={data.variants} noun="variante" icon={CloudRain} onChange={refresh}
          subtitle={(v) => [TIME_OF_DAY_LABELS[v.timeOfDay], WEATHER_LABELS[v.weather], v.season, v.isDefault ? "par défaut" : null].filter(Boolean).join(" · ")}
          details={(v) => [v.lighting && `Éclairage : ${v.lighting}`, v.mood && `Ambiance : ${v.mood}`].filter(Boolean).join(" · ")}
          images={(v) => itemImages("variantId", "variant", v.id, v.name)}
          form={(v) => (
            <>
              <div className="grid gap-3 sm:grid-cols-3">
                <Select label="Moment" name="timeOfDay" value={v?.timeOfDay ?? "day"} options={TIMES_OF_DAY} labels={TIME_OF_DAY_LABELS} />
                <Select label="Météo" name="weather" value={v?.weather ?? "clear"} options={WEATHERS} labels={WEATHER_LABELS} />
                <Field label="Saison" name="season" defaultValue={v?.season} maxLength={60} />
              </div>
              <Area label="Éclairage" name="lighting" defaultValue={v?.lighting} maxLength={2000} />
              <Area label="Ambiance" name="mood" defaultValue={v?.mood} maxLength={2000} />
              <Area label="Texte ajouté au prompt" name="promptAddition" defaultValue={v?.promptAddition} maxLength={4000} />
              <label className="flex min-h-11 items-center gap-3"><input type="checkbox" name="isDefault" defaultChecked={v?.isDefault} className="h-5 w-5 accent-[#c8501e]" />Variante par défaut</label>
            </>
          )}
          toBody={(f) => ({ timeOfDay: f.get("timeOfDay"), weather: f.get("weather"), season: formText(f, "season"), lighting: formText(f, "lighting"), mood: formText(f, "mood"), promptAddition: formText(f, "promptAddition"), isDefault: f.get("isDefault") === "on" })}
        />
      )}

      {tab === "angles" && (
        <ItemList<Angle> envId={id} path="angles" items={data.angles} noun="angle" icon={Camera} onChange={refresh}
          subtitle={(a) => [SHOT_TYPE_LABELS[a.shotType], a.lens].filter(Boolean).join(" · ")}
          details={(a) => [a.cameraPosition && `Caméra : ${a.cameraPosition}`, a.description].filter(Boolean).join(" · ")}
          images={(a) => itemImages("angleId", "angle", a.id, a.name)}
          form={(a) => (
            <>
              <div className="grid gap-3 sm:grid-cols-2">
                <Select label="Type de plan" name="shotType" value={a?.shotType ?? "wide"} options={SHOT_TYPES} labels={SHOT_TYPE_LABELS} />
                <Field label="Objectif" name="lens" defaultValue={a?.lens} maxLength={120} placeholder="ex. 35 mm" />
              </div>
              <Field label="Position de la caméra" name="cameraPosition" defaultValue={a?.cameraPosition} maxLength={500} />
              <Area label="Description" name="description" defaultValue={a?.description} maxLength={2000} />
            </>
          )}
          toBody={(f) => ({ shotType: f.get("shotType"), lens: formText(f, "lens"), cameraPosition: formText(f, "cameraPosition"), description: formText(f, "description") })}
        />
      )}

      {tab === "props" && (
        <ItemList<Prop> envId={id} path="props" items={data.props} noun="objet" icon={Sofa} onChange={refresh}
          subtitle={(p) => [PROP_CATEGORY_LABELS[p.category], p.isFixed ? "fixe (continuité)" : null].filter(Boolean).join(" · ")}
          details={(p) => [p.placement && `Emplacement : ${p.placement}`, p.description].filter(Boolean).join(" · ")}
          images={(p) => itemImages("propId", "prop", p.id, p.name)}
          form={(p) => (
            <>
              <Select label="Type" name="category" value={p?.category ?? "object"} options={PROP_CATEGORIES} labels={PROP_CATEGORY_LABELS} />
              <Field label="Emplacement" name="placement" defaultValue={p?.placement} maxLength={500} />
              <Area label="Description" name="description" defaultValue={p?.description} maxLength={2000} />
              <label className="flex min-h-11 items-center gap-3"><input type="checkbox" name="isFixed" defaultChecked={p?.isFixed} className="h-5 w-5 accent-[#c8501e]" />
                <span className="flex items-center gap-1"><Pin size={16} />Doit rester en place (continuité)</span></label>
            </>
          )}
          toBody={(f) => ({ category: f.get("category"), placement: formText(f, "placement"), description: formText(f, "description"), isFixed: f.get("isFixed") === "on" })}
        />
      )}

      {tab === "coherence" && <CoherenceTab e={e} onSaved={refresh} />}
      {tab === "usage" && <UsageTab envId={id} detail={data} onChange={refresh} />}
      {actions.ui}
    </>
  );
}

function Select<T extends string>({ label, name, value, options, labels }: { label: string; name: string; value: T; options: readonly T[]; labels: Record<T, string> }) {
  return (
    <div>
      <label className="label" htmlFor={name}>{label}</label>
      <select className="input" id={name} name={name} defaultValue={value}>{options.map((o) => <option key={o} value={o}>{labels[o]}</option>)}</select>
    </div>
  );
}

function IdentityTab({ e, onSaved }: { e: Environment; onSaved: () => void }) {
  const save = useSave();
  function submit(ev: FormEvent<HTMLFormElement>) {
    ev.preventDefault();
    const f = new FormData(ev.currentTarget);
    const patch: Record<string, unknown> = {};
    for (const k of ["name", "location", "description", "lighting", "mood"] as const) {
      const v = formText(f, k);
      if (v !== (e[k] ?? null)) patch[k] = v;
    }
    if (f.get("category") !== e.category) patch.category = f.get("category");
    if (!Object.keys(patch).length) return;
    void save.run(async () => { await api.patch(`/api/environments/${e.id}`, patch); onSaved(); });
  }
  return (
    <form onSubmit={submit} className="card space-y-3" key={e.revision}>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Nom" name="name" defaultValue={e.name} required maxLength={120} />
        <Select label="Catégorie" name="category" value={e.category} options={ENVIRONMENT_CATEGORIES} labels={ENVIRONMENT_CATEGORY_LABELS} />
      </div>
      <Field label="Lieu" name="location" defaultValue={e.location} maxLength={500} />
      <Area label="Description" name="description" defaultValue={e.description} maxLength={4000} />
      <Area label="Éclairage" name="lighting" defaultValue={e.lighting} maxLength={2000} />
      <Area label="Ambiance" name="mood" defaultValue={e.mood} maxLength={2000} />
      <SaveBar {...save} />
    </form>
  );
}

function CoherenceTab({ e, onSaved }: { e: Environment; onSaved: () => void }) {
  const save = useSave();
  const [never, setNever] = useState(e.neverChange);
  const [allowed, setAllowed] = useState(e.allowedVariations);
  const [palette, setPalette] = useState(e.palette);
  const [color, setColor] = useState("#c8501e");
  function submit(ev: FormEvent<HTMLFormElement>) {
    ev.preventDefault();
    const f = new FormData(ev.currentTarget);
    void save.run(async () => {
      await api.patch(`/api/environments/${e.id}`, { identityPrompt: formText(f, "identityPrompt"), neverChange: never, allowedVariations: allowed, palette });
      onSaved();
    });
  }
  return (
    <form onSubmit={submit} className="card space-y-3">
      <Area label="Prompt du décor (ajouté à chaque génération)" name="identityPrompt" defaultValue={e.identityPrompt} rows={5} maxLength={8000} />
      <div>
        <span className="label">Palette de couleurs</span>
        <ul className="mb-2 flex flex-wrap gap-2">
          {palette.map((p) => (
            <li key={p.hex}>
              <button type="button" title="Retirer" aria-label={`Retirer la couleur ${p.hex}`} onClick={() => setPalette(palette.filter((x) => x.hex !== p.hex))}
                className="flex min-h-11 items-center gap-2 rounded-xl border border-line px-2 text-sm">
                <span className="h-6 w-6 rounded-md border border-line" style={{ background: p.hex }} />{p.hex}
              </button>
            </li>
          ))}
        </ul>
        <div className="flex gap-2">
          <input type="color" aria-label="Couleur" value={color} onChange={(ev) => setColor(ev.target.value)} className="h-12 w-16 rounded-xl border border-line bg-ink" />
          <button type="button" className="btn-ghost text-sm" disabled={palette.length >= 12}
            onClick={() => { const hex = color.toUpperCase(); if (!palette.some((p) => p.hex === hex)) setPalette([...palette, { hex }]); }}>
            <Plus size={18} />Ajouter la couleur
          </button>
        </div>
      </div>
      <ListEditor label="Éléments à ne jamais modifier" value={never} onChange={setNever} placeholder="ex. Comptoir en zinc à gauche" />
      <ListEditor label="Variantes autorisées" value={allowed} onChange={setAllowed} placeholder="ex. Tables déplacées" />
      <SaveBar {...save} />
    </form>
  );
}

/** Liste générique : variantes, angles, objets (créer, modifier, archiver, images). */
function ItemList<T extends { id: string; name: string }>({ envId, path, items, noun, icon: Icon, onChange, subtitle, details, images, form, toBody }: {
  envId: string; path: string; items: T[]; noun: string; icon: typeof Camera; onChange: () => void;
  subtitle: (i: T) => string; details: (i: T) => string; images: (i: T) => React.ReactNode;
  form: (i: T | null) => React.ReactNode; toBody: (f: FormData) => Record<string, unknown>;
}) {
  const [editing, setEditing] = useState<T | "new" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const save = useSave();
  const current = editing === "new" ? null : editing;
  return (
    <div className="space-y-3">
      <button className="btn-primary w-full sm:w-auto" onClick={() => setEditing("new")}><Plus size={20} />Ajouter {noun === "angle" || noun === "objet" ? "un" : "une"} {noun}</button>
      <ErrorText error={error} />
      {items.length === 0 && <p className="card text-muted">Rien pour l'instant.</p>}
      <ul className="space-y-3">
        {items.map((it) => (
          <li key={it.id} className="card space-y-3">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <p className="flex items-center gap-2 font-semibold"><Icon size={18} className="text-brand-2" />{it.name}</p>
                <p className="text-xs text-muted">{subtitle(it)}</p>
                {details(it) && <p className="mt-1 text-sm text-muted">{details(it)}</p>}
              </div>
              <div className="flex shrink-0 gap-1">
                <button aria-label={`Modifier ${it.name}`} className="rounded-lg p-2 hover:bg-ink" onClick={() => setEditing(it)}><Pencil size={18} /></button>
                <button aria-label={`Archiver ${it.name}`} className="rounded-lg p-2 text-muted hover:bg-ink"
                  onClick={async () => {
                    if (!window.confirm(`Archiver « ${it.name} » ?`)) return;
                    setError(null);
                    try { await api.post(`/api/environments/${envId}/${path}/${it.id}/archive`); onChange(); } catch (e) { setError(errorMessage(e)); }
                  }}>
                  <Archive size={18} />
                </button>
              </div>
            </div>
            {images(it)}
          </li>
        ))}
      </ul>
      {editing && (
        <Sheet title={`${current ? "Modifier" : "Ajouter"} : ${noun}`} onClose={() => setEditing(null)}>
          <form className="space-y-3" onSubmit={(ev) => {
            ev.preventDefault();
            const f = new FormData(ev.currentTarget);
            const body = { name: String(f.get("name")).trim(), ...toBody(f) };
            void save.run(async () => {
              if (current) await api.patch(`/api/environments/${envId}/${path}/${current.id}`, body);
              else await api.post(`/api/environments/${envId}/${path}`, body);
              setEditing(null);
              onChange();
            });
          }}>
            <Field label="Nom" name="name" defaultValue={current?.name} required maxLength={120} />
            {form(current)}
            <SaveBar {...save} />
          </form>
        </Sheet>
      )}
    </div>
  );
}

function UsageTab({ envId, detail, onChange }: { envId: string; detail: Detail; onChange: () => void }) {
  const [error, setError] = useState<string | null>(null);
  const all = useQuery({ queryKey: ["projects"], queryFn: () => api.get<{ items: Array<{ id: string; name: string }> }>("/api/projects") });
  const linked = new Set(detail.projects.map((p) => p.id));
  const available = all.data?.items.filter((p) => !linked.has(p.id)) ?? [];
  const run = async (fn: () => Promise<unknown>) => { setError(null); try { await fn(); onChange(); } catch (e) { setError(errorMessage(e)); } };
  return (
    <div className="grid gap-3 lg:grid-cols-3">
      <section className="card space-y-3">
        <h2 className="font-semibold">Projets</h2>
        {detail.projects.length ? (
          <ul className="space-y-2">
            {detail.projects.map((p) => (
              <li key={p.id} className="flex items-center justify-between gap-2 rounded-xl border border-line p-3">
                <Link to={`/projects/${p.id}`} className="truncate font-medium hover:text-brand-2">{p.name}</Link>
                <button className="shrink-0 text-sm text-muted underline"
                  onClick={() => { if (window.confirm(`Retirer ce décor du projet « ${p.name} » ?`)) void run(() => api.post(`/api/environments/${envId}/projects/${p.id}/remove`)); }}>Retirer</button>
              </li>
            ))}
          </ul>
        ) : <p className="text-sm text-muted">Relié à aucun projet.</p>}
        {available.length > 0 && (
          <select className="input" value="" aria-label="Ajouter à un projet"
            onChange={(ev) => { if (ev.target.value) void run(() => api.post(`/api/environments/${envId}/projects`, { projectId: ev.target.value })); }}>
            <option value="">+ Ajouter à un projet…</option>
            {available.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        )}
        <ErrorText error={error} />
      </section>
      <section className="card space-y-3">
        <h2 className="font-semibold">Épisodes</h2>
        {detail.episodes.length ? (
          <ul className="space-y-2">
            {detail.episodes.map((ep) => (
              <li key={ep.id} className="rounded-xl border border-line p-3">
                <Link to={`/episodes/${ep.id}`} className="font-medium hover:text-brand-2">S{ep.seasonNumber}E{ep.number} · {ep.title}</Link>
                <p className="text-xs text-muted">{ep.projectName}</p>
              </li>
            ))}
          </ul>
        ) : <p className="text-sm text-muted">Dans aucun épisode.</p>}
      </section>
      <section className="card space-y-3">
        <h2 className="font-semibold">Scènes</h2>
        {detail.scenes.length ? (
          <ul className="space-y-2">
            {detail.scenes.map((sc) => (
              <li key={sc.id} className="rounded-xl border border-line p-3">
                <Link to={`/episodes/${sc.episodeId}`} className="font-medium hover:text-brand-2">{sc.title}</Link>
                <p className="text-xs text-muted">{sc.episodeTitle} · {sc.sequenceTitle}</p>
              </li>
            ))}
          </ul>
        ) : <p className="text-sm text-muted">Utilisé dans aucune scène.</p>}
      </section>
    </div>
  );
}
