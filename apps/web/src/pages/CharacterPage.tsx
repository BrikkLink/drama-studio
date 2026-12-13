import { useState, type FormEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate, useParams } from "react-router";
import {
  Archive, ArrowLeft, Check, History, ImagePlus, Mic, Pencil, Plus, Shirt, Smile, Star, UserRound, X,
} from "lucide-react";
import { OUTFIT_CATEGORIES, REFERENCE_KIND_LABELS, type ReferenceKind } from "@drama/shared";
import { api, ApiError, errorMessage, fileUrl } from "../lib/api";
import { AssetPicker } from "../components/AssetPicker";
import { Area, ErrorText, Field, ListEditor, Sheet, StatusBadge, formText } from "../components/ui";

// ----------------------------------------------------------------- types

type Status = "draft" | "validated" | "rejected";
interface RefVersion {
  id: string; version: number; status: Status; note: string | null; createdAt: string; validatedAt: string | null;
  assetId: string; assetVersion: number; width: number | null; height: number | null;
}
interface Reference {
  id: string; kind: ReferenceKind; label: string | null; outfitId: string | null; expressionId: string | null;
  isPriority: boolean; current: RefVersion | null; versions: RefVersion[];
}
interface Character {
  id: string; name: string; nickname: string | null; description: string | null; fictionalAge: string | null;
  personality: string | null; temperament: string | null; speechStyle: string | null; accent: string | null;
  language: string | null; visualTraits: string | null; identityPrompt: string | null;
  neverChange: string[]; allowedVariations: string[]; revision: number; archivedAt: string | null; updatedAt: string;
}
interface Outfit { id: string; name: string; category: (typeof OUTFIT_CATEGORIES)[number]; description: string | null; shoes: string | null; accessories: string | null; season: string | null }
interface Expression { id: string; name: string; description: string | null }
interface Voice {
  id: string; name: string; provider: string | null; providerVoiceId: string | null; speed: number | null; tone: string | null;
  pronunciation: string | null; isPrimary: boolean; isCloned: boolean; consentConfirmed: boolean; consentNote: string | null;
  sample: { assetId: string; version: number } | null;
}
interface Detail {
  character: Character;
  projects: Array<{ id: string; name: string; archivedAt: string | null }>;
  references: Reference[];
  outfits: Outfit[];
  expressions: Expression[];
  voices: Voice[];
  episodes: Array<{ id: string; number: number; title: string; role: string | null; seasonNumber: number; projectId: string; projectName: string }>;
}

const TABS = [
  { id: "identity", label: "Identité" },
  { id: "refs", label: "Références" },
  { id: "outfits", label: "Tenues" },
  { id: "expressions", label: "Expressions" },
  { id: "voices", label: "Voix" },
  { id: "coherence", label: "Cohérence" },
  { id: "projects", label: "Projets" },
] as const;
type Tab = (typeof TABS)[number]["id"];

const MAIN_SLOTS: ReferenceKind[] = ["portrait", "front", "profile", "back", "full_body"];
const EXTRA_KINDS: ReferenceKind[] = ["pose", "proportions", "other"];
const OUTFIT_LABEL = { main: "Principale", alternative: "Alternative", seasonal: "Saisonnière" } as const;

/**
 * Exécute une action sur une référence. Si le serveur répond qu'une version validée
 * serait remplacée (409), on demande confirmation puis on rejoue avec confirmation.
 */
async function withConfirm(run: (confirm: boolean) => Promise<unknown>) {
  try {
    await run(false);
  } catch (e) {
    if (e instanceof ApiError && e.code === "validated_reference") {
      if (!window.confirm(e.message)) return;
      await run(true);
    } else throw e;
  }
}

// ----------------------------------------------------------------- page

export function CharacterPage() {
  const { id = "" } = useParams();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [tab, setTab] = useState<Tab>("identity");
  const { data, isLoading, error } = useQuery({ queryKey: ["character", id], queryFn: () => api.get<Detail>(`/api/characters/${id}`) });
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ["character", id] });
    void qc.invalidateQueries({ queryKey: ["characters"] });
  };

  if (isLoading) return <p className="text-muted">Chargement…</p>;
  if (error || !data) return <p className="card text-red-300">Personnage introuvable.</p>;
  const c = data.character;
  const portrait = data.references.find((r) => r.kind === "portrait" && r.isPriority) ?? data.references.find((r) => r.kind === "portrait");

  async function archiveOrRestore() {
    if (c.archivedAt) {
      await api.post(`/api/characters/${id}/restore`);
      refresh();
    } else if (window.confirm(`Archiver « ${c.name} » ? Rien n'est supprimé, tu pourras le restaurer.`)) {
      await api.post(`/api/characters/${id}/archive`);
      refresh();
      void qc.invalidateQueries({ queryKey: ["dashboard"] });
      navigate("/characters");
    }
  }

  return (
    <>
      <Link to="/characters" className="mb-3 inline-flex min-h-11 items-center gap-2 text-muted"><ArrowLeft size={20} />Personnages</Link>
      <header className="mb-4 flex items-center gap-4">
        {portrait?.current
          ? <img src={fileUrl(portrait.current.assetId, portrait.current.assetVersion)} alt="" className="h-20 w-20 shrink-0 rounded-2xl object-cover" />
          : <span className="flex h-20 w-20 shrink-0 items-center justify-center rounded-2xl bg-panel"><UserRound size={36} className="text-muted" /></span>}
        <div className="min-w-0 flex-1">
          <h1 className="truncate text-2xl font-bold">{c.name}</h1>
          <p className="text-sm text-muted">
            {c.nickname ? `« ${c.nickname} » · ` : ""}révision {c.revision}{c.archivedAt ? " · archivé" : ""}
          </p>
        </div>
        <button className="btn-ghost shrink-0 px-3 text-sm" onClick={() => void archiveOrRestore()}>
          <Archive size={18} /><span className="hidden sm:inline">{c.archivedAt ? "Restaurer" : "Archiver"}</span>
        </button>
      </header>

      <nav className="-mx-4 mb-4 flex gap-2 overflow-x-auto px-4 pb-1" aria-label="Sections du personnage">
        {TABS.map((t) => (
          <button key={t.id} onClick={() => setTab(t.id)} aria-current={tab === t.id}
            className={`btn min-h-11 shrink-0 px-4 text-sm ${tab === t.id ? "bg-brand text-cream" : "border border-line"}`}>{t.label}</button>
        ))}
      </nav>

      {tab === "identity" && <IdentityTab c={c} onSaved={refresh} />}
      {tab === "refs" && <ReferencesTab characterId={id} refs={data.references} onChange={refresh} />}
      {tab === "outfits" && <GroupTab kind="outfit" characterId={id} items={data.outfits} refs={data.references} onChange={refresh} />}
      {tab === "expressions" && <GroupTab kind="expression" characterId={id} items={data.expressions} refs={data.references} onChange={refresh} />}
      {tab === "voices" && <VoicesTab characterId={id} voices={data.voices} onChange={refresh} />}
      {tab === "coherence" && <CoherenceTab c={c} refs={data.references} onSaved={refresh} />}
      {tab === "projects" && <ProjectsTab characterId={id} detail={data} onChange={refresh} />}
    </>
  );
}

// ----------------------------------------------------------------- identité

function SaveBar({ busy, error, saved }: { busy: boolean; error: string | null; saved: boolean }) {
  return (
    <div className="space-y-2">
      <ErrorText error={error} />
      {saved && <p className="text-sm text-emerald-300">Enregistré.</p>}
      <button className="btn-primary w-full sm:w-auto" disabled={busy}>{busy ? "Enregistrement…" : "Enregistrer"}</button>
    </div>
  );
}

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

function IdentityTab({ c, onSaved }: { c: Character; onSaved: () => void }) {
  const save = useSave();
  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const keys = ["name", "nickname", "fictionalAge", "language", "accent", "description", "personality", "temperament", "speechStyle", "visualTraits"] as const;
    const patch: Record<string, string | null> = {};
    for (const k of keys) {
      const v = formText(f, k);
      if (v !== (c[k] ?? null)) patch[k] = v;
    }
    if (!Object.keys(patch).length) return;
    void save.run(async () => { await api.patch(`/api/characters/${c.id}`, patch); onSaved(); });
  }
  return (
    <form onSubmit={submit} className="card space-y-3" key={c.revision}>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Nom" name="name" defaultValue={c.name} required maxLength={120} />
        <Field label="Surnom" name="nickname" defaultValue={c.nickname} maxLength={120} />
        <Field label="Âge fictif" name="fictionalAge" defaultValue={c.fictionalAge} maxLength={60} placeholder="ex. 34 ans" />
        <Field label="Langue" name="language" defaultValue={c.language} maxLength={100} />
        <Field label="Accent" name="accent" defaultValue={c.accent} maxLength={200} />
        <Field label="Particularités visuelles" name="visualTraits" defaultValue={c.visualTraits} maxLength={4000} />
      </div>
      <Area label="Description" name="description" defaultValue={c.description} maxLength={4000} />
      <Area label="Personnalité" name="personality" defaultValue={c.personality} maxLength={4000} />
      <Area label="Caractère" name="temperament" defaultValue={c.temperament} maxLength={4000} />
      <Area label="Manière de parler" name="speechStyle" defaultValue={c.speechStyle} maxLength={2000} />
      <SaveBar {...save} />
    </form>
  );
}

// ----------------------------------------------------------------- références

function ReferenceTile({ title, r, onAdd, onOpen }: { title: string; r?: Reference; onAdd: () => void; onOpen: (r: Reference) => void }) {
  if (!r?.current) {
    return (
      <button onClick={onAdd} className="card flex h-full w-full flex-col items-center justify-center gap-2 border-dashed p-2 text-center hover:border-brand">
        <span className="flex aspect-[3/4] w-full flex-col items-center justify-center gap-2 rounded-xl bg-ink text-muted">
          <ImagePlus size={28} /><span className="text-xs">Ajouter</span>
        </span>
        <span className="text-sm font-medium">{title}</span>
      </button>
    );
  }
  return (
    <button onClick={() => onOpen(r)} className="card flex h-full w-full flex-col gap-2 p-2 text-left hover:border-brand">
      <span className="relative block">
        <img src={fileUrl(r.current.assetId, r.current.assetVersion)} alt={title} loading="lazy" className="aspect-[3/4] w-full rounded-xl bg-ink object-cover" />
        {r.isPriority && <Star size={18} className="absolute left-2 top-2 fill-brand-2 text-brand-2" aria-label="Prioritaire" />}
      </span>
      <span className="flex items-center justify-between gap-1 px-1">
        <span className="truncate text-sm font-medium">{title}</span>
        <span className="shrink-0 text-xs text-muted">v{r.current.version}</span>
      </span>
      <span className="px-1"><StatusBadge status={r.current.status} /></span>
    </button>
  );
}

type PickTarget = { kind: ReferenceKind; outfitId?: string; expressionId?: string; title: string };

function useReferenceActions(characterId: string, onChange: () => void) {
  const [picking, setPicking] = useState<PickTarget | null>(null);
  const [open, setOpen] = useState<Reference | null>(null);
  const picker = picking && (
    <AssetPicker kind="image" title={picking.title} onClose={() => setPicking(null)}
      onPick={async (assetId) => {
        await api.post(`/api/characters/${characterId}/references`, {
          kind: picking.kind, assetId, outfitId: picking.outfitId, expressionId: picking.expressionId,
          label: picking.kind === "other" || picking.kind === "pose" ? picking.title : undefined,
        });
        onChange();
      }} />
  );
  const sheet = open && <ReferenceSheet r={open} onClose={() => setOpen(null)} onChange={onChange} />;
  return { setPicking, setOpen, ui: <>{picker}{sheet}</> };
}

function ReferencesTab({ characterId, refs, onChange }: { characterId: string; refs: Reference[]; onChange: () => void }) {
  const actions = useReferenceActions(characterId, onChange);
  const extra = refs.filter((r) => EXTRA_KINDS.includes(r.kind));
  return (
    <div className="space-y-5">
      <section>
        <h2 className="mb-2 font-semibold">Vues principales</h2>
        <ul className="grid auto-rows-fr grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
          {MAIN_SLOTS.map((k) => {
            const r = refs.find((x) => x.kind === k && x.isPriority) ?? refs.find((x) => x.kind === k);
            return (
              <li key={k}>
                <ReferenceTile title={REFERENCE_KIND_LABELS[k]} r={r}
                  onAdd={() => actions.setPicking({ kind: k, title: REFERENCE_KIND_LABELS[k] })} onOpen={actions.setOpen} />
              </li>
            );
          })}
        </ul>
      </section>
      <section>
        <h2 className="mb-2 font-semibold">Poses et autres références</h2>
        <ul className="grid auto-rows-fr grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
          {extra.map((r) => (
            <li key={r.id}><ReferenceTile title={r.label || REFERENCE_KIND_LABELS[r.kind]} r={r} onAdd={() => {}} onOpen={actions.setOpen} /></li>
          ))}
          {EXTRA_KINDS.map((k) => (
            <li key={k}>
              <button className="card flex h-full min-h-28 w-full flex-col items-center justify-center gap-2 border-dashed text-sm hover:border-brand"
                onClick={() => {
                  const name = k === "proportions" ? REFERENCE_KIND_LABELS[k] : window.prompt(`Nom de la référence (${REFERENCE_KIND_LABELS[k]})`, REFERENCE_KIND_LABELS[k]);
                  if (name) actions.setPicking({ kind: k, title: name });
                }}>
                <Plus size={22} />{REFERENCE_KIND_LABELS[k]}
              </button>
            </li>
          ))}
        </ul>
      </section>
      {actions.ui}
    </div>
  );
}

/** Détail d'une référence : versions, validation, retour arrière, nouvelle version. */
function ReferenceSheet({ r, onClose, onChange }: { r: Reference; onClose: () => void; onChange: () => void }) {
  const [error, setError] = useState<string | null>(null);
  const [picking, setPicking] = useState(false);
  const [busy, setBusy] = useState(false);
  const title = r.label || REFERENCE_KIND_LABELS[r.kind];

  const act = async (fn: () => Promise<unknown>) => {
    setBusy(true); setError(null);
    try { await fn(); onChange(); onClose(); } catch (e) { setError(errorMessage(e)); } finally { setBusy(false); }
  };

  return (
    <Sheet title={title} onClose={onClose}>
      {r.current && (
        <img src={fileUrl(r.current.assetId, r.current.assetVersion)} alt={title} className="mx-auto mb-3 max-h-80 rounded-2xl object-contain" />
      )}
      <div className="mb-4 grid grid-cols-2 gap-2">
        <button className="btn-primary text-sm" disabled={busy} onClick={() => setPicking(true)}><ImagePlus size={18} />Nouvelle version</button>
        <button className="btn-ghost text-sm" disabled={busy}
          onClick={() => void act(() => api.patch(`/api/references/${r.id}`, { isPriority: !r.isPriority }))}>
          <Star size={18} className={r.isPriority ? "fill-brand-2 text-brand-2" : ""} />{r.isPriority ? "Prioritaire" : "Rendre prioritaire"}
        </button>
      </div>

      <h3 className="mb-2 flex items-center gap-2 font-semibold"><History size={18} />Versions</h3>
      <ul className="space-y-2">
        {r.versions.map((v) => {
          const isCurrent = v.id === r.current?.id;
          return (
            <li key={v.id} className={`flex items-center gap-3 rounded-xl border p-2 ${isCurrent ? "border-brand" : "border-line"}`}>
              <img src={fileUrl(v.assetId, v.assetVersion)} alt={`version ${v.version}`} className="h-16 w-12 shrink-0 rounded-lg object-cover" />
              <div className="min-w-0 flex-1">
                <p className="flex flex-wrap items-center gap-2 text-sm font-medium">
                  v{v.version} <StatusBadge status={v.status} />{isCurrent && <span className="text-xs text-brand-2">utilisée</span>}
                </p>
                <p className="truncate text-xs text-muted">{new Date(v.createdAt).toLocaleString("fr-BE", { dateStyle: "short", timeStyle: "short" })}{v.note ? ` · ${v.note}` : ""}</p>
              </div>
              <div className="flex shrink-0 gap-1">
                {v.status !== "validated" && (
                  <button aria-label={`Valider la version ${v.version}`} title="Valider" className="rounded-lg p-2 text-emerald-300 hover:bg-panel" disabled={busy}
                    onClick={() => void act(() => api.post(`/api/references/${r.id}/versions/${v.id}/validate`))}><Check size={18} /></button>
                )}
                {!isCurrent && v.status !== "rejected" && (
                  <button aria-label={`Utiliser la version ${v.version}`} title="Utiliser" className="rounded-lg p-2 hover:bg-panel" disabled={busy}
                    onClick={() => void act(() => withConfirm((confirm) => api.post(`/api/references/${r.id}/current`, { versionId: v.id, confirmReplaceValidated: confirm })))}>
                    <History size={18} /></button>
                )}
                {!isCurrent && v.status !== "rejected" && (
                  <button aria-label={`Rejeter la version ${v.version}`} title="Rejeter" className="rounded-lg p-2 text-red-300 hover:bg-panel" disabled={busy}
                    onClick={() => void act(() => api.post(`/api/references/${r.id}/versions/${v.id}/reject`))}><X size={18} /></button>
                )}
              </div>
            </li>
          );
        })}
      </ul>

      <div className="mt-4 space-y-3">
        <ErrorText error={error} />
        <button className="btn-ghost w-full text-sm" disabled={busy}
          onClick={() => {
            const validated = r.current?.status === "validated";
            if (!window.confirm(validated ? "Cette référence est VALIDÉE. L'archiver quand même ? (les fichiers restent dans l'Asset Vault)" : "Archiver cette référence ? Les fichiers restent dans l'Asset Vault.")) return;
            void act(() => api.post(`/api/references/${r.id}/archive`, { confirm: validated }));
          }}>
          <Archive size={18} />Archiver la référence
        </button>
      </div>

      {picking && (
        <AssetPicker kind="image" title={`${title} — nouvelle version`} onClose={() => setPicking(false)}
          onPick={async (assetId) => {
            await withConfirm((confirm) => api.post(`/api/references/${r.id}/versions`, { assetId, confirmReplaceValidated: confirm }));
            onChange();
            onClose();
          }} />
      )}
    </Sheet>
  );
}

// ----------------------------------------------------------------- tenues & expressions

function GroupTab({ kind, characterId, items, refs, onChange }: {
  kind: "outfit" | "expression"; characterId: string; items: Array<Outfit | Expression>; refs: Reference[]; onChange: () => void;
}) {
  const [editing, setEditing] = useState<Outfit | Expression | "new" | null>(null);
  const actions = useReferenceActions(characterId, onChange);
  const path = kind === "outfit" ? "outfits" : "expressions";
  const Icon = kind === "outfit" ? Shirt : Smile;
  const noun = kind === "outfit" ? "tenue" : "expression";

  return (
    <div className="space-y-3">
      <button className="btn-primary w-full sm:w-auto" onClick={() => setEditing("new")}><Plus size={20} />Ajouter une {noun}</button>
      {items.length === 0 && <p className="card text-muted">Aucune {noun} pour l'instant.</p>}
      <ul className="space-y-3">
        {items.map((it) => {
          const images = refs.filter((r) => (kind === "outfit" ? r.outfitId : r.expressionId) === it.id);
          return (
            <li key={it.id} className="card space-y-3">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className="flex items-center gap-2 font-semibold"><Icon size={18} className="text-brand-2" />{it.name}</p>
                  {"category" in it && <p className="text-xs text-muted">{OUTFIT_LABEL[it.category]}{it.season ? ` · ${it.season}` : ""}</p>}
                  {it.description && <p className="mt-1 text-sm text-muted">{it.description}</p>}
                  {"shoes" in it && (it.shoes || it.accessories) && (
                    <p className="mt-1 text-sm text-muted">{[it.shoes && `Chaussures : ${it.shoes}`, it.accessories && `Accessoires : ${it.accessories}`].filter(Boolean).join(" · ")}</p>
                  )}
                </div>
                <div className="flex shrink-0 gap-1">
                  <button aria-label={`Modifier ${it.name}`} className="rounded-lg p-2 hover:bg-ink" onClick={() => setEditing(it)}><Pencil size={18} /></button>
                  <button aria-label={`Archiver ${it.name}`} className="rounded-lg p-2 text-muted hover:bg-ink"
                    onClick={async () => { if (window.confirm(`Archiver « ${it.name} » ?`)) { await api.post(`/api/characters/${characterId}/${path}/${it.id}/archive`); onChange(); } }}>
                    <Archive size={18} />
                  </button>
                </div>
              </div>
              <ul className="grid auto-rows-fr grid-cols-3 gap-2 sm:grid-cols-5">
                {images.map((r) => (
                  <li key={r.id}><ReferenceTile title={r.label || "Image"} r={r} onAdd={() => {}} onOpen={actions.setOpen} /></li>
                ))}
                <li>
                  <ReferenceTile title="Image" onOpen={() => {}}
                    onAdd={() => actions.setPicking({ kind, title: `${it.name} — image`, ...(kind === "outfit" ? { outfitId: it.id } : { expressionId: it.id }) })} />
                </li>
              </ul>
            </li>
          );
        })}
      </ul>
      {editing && (
        <GroupForm kind={kind} characterId={characterId} item={editing === "new" ? null : editing}
          onClose={() => setEditing(null)} onSaved={() => { setEditing(null); onChange(); }} />
      )}
      {actions.ui}
    </div>
  );
}

function GroupForm({ kind, characterId, item, onClose, onSaved }: {
  kind: "outfit" | "expression"; characterId: string; item: Outfit | Expression | null; onClose: () => void; onSaved: () => void;
}) {
  const save = useSave();
  const path = kind === "outfit" ? "outfits" : "expressions";
  const outfit = item && "category" in item ? item : null;
  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const body: Record<string, unknown> = { name: String(f.get("name")).trim(), description: formText(f, "description") };
    if (kind === "outfit") Object.assign(body, {
      category: f.get("category"), shoes: formText(f, "shoes"), accessories: formText(f, "accessories"), season: formText(f, "season"),
    });
    void save.run(async () => {
      if (item) await api.patch(`/api/characters/${characterId}/${path}/${item.id}`, body);
      else await api.post(`/api/characters/${characterId}/${path}`, body);
      onSaved();
    });
  }
  return (
    <Sheet title={`${item ? "Modifier" : "Nouvelle"} ${kind === "outfit" ? "tenue" : "expression"}`} onClose={onClose}>
      <form onSubmit={submit} className="space-y-3">
        <Field label="Nom" name="name" defaultValue={item?.name} required maxLength={120} placeholder={kind === "outfit" ? "ex. Tenue de service" : "ex. Colère froide"} />
        {kind === "outfit" && (
          <div>
            <label className="label" htmlFor="category">Type</label>
            <select className="input" id="category" name="category" defaultValue={outfit?.category ?? "main"}>
              {OUTFIT_CATEGORIES.map((k) => <option key={k} value={k}>{OUTFIT_LABEL[k]}</option>)}
            </select>
          </div>
        )}
        <Area label="Description" name="description" defaultValue={item?.description} maxLength={kind === "outfit" ? 4000 : 2000} />
        {kind === "outfit" && (
          <div className="grid gap-3 sm:grid-cols-3">
            <Field label="Chaussures" name="shoes" defaultValue={outfit?.shoes} maxLength={500} />
            <Field label="Accessoires" name="accessories" defaultValue={outfit?.accessories} maxLength={1000} />
            <Field label="Saison" name="season" defaultValue={outfit?.season} maxLength={60} />
          </div>
        )}
        <SaveBar {...save} />
      </form>
    </Sheet>
  );
}

// ----------------------------------------------------------------- voix

function VoicesTab({ characterId, voices, onChange }: { characterId: string; voices: Voice[]; onChange: () => void }) {
  const [editing, setEditing] = useState<Voice | "new" | null>(null);
  return (
    <div className="space-y-3">
      <button className="btn-primary w-full sm:w-auto" onClick={() => setEditing("new")}><Plus size={20} />Associer une voix</button>
      {voices.length === 0 && <p className="card text-muted">Aucune voix associée.</p>}
      <ul className="grid gap-3 lg:grid-cols-2">
        {voices.map((v) => (
          <li key={v.id} className="card space-y-2">
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <p className="flex flex-wrap items-center gap-2 font-semibold">
                  <Mic size={18} className="text-brand-2" />{v.name}
                  {v.isPrimary && <span className="rounded-md bg-brand/20 px-2 py-0.5 text-xs text-brand-2">Principale</span>}
                  {v.isCloned && <span className="rounded-md bg-line px-2 py-0.5 text-xs">Clonée · autorisée</span>}
                </p>
                <p className="text-sm text-muted">
                  {[v.provider, v.providerVoiceId && `id ${v.providerVoiceId}`, v.speed && `vitesse ×${v.speed}`, v.tone].filter(Boolean).join(" · ") || "Aucun fournisseur renseigné"}
                </p>
                {v.pronunciation && <p className="text-sm text-muted">Prononciation : {v.pronunciation}</p>}
              </div>
              <div className="flex shrink-0 gap-1">
                <button aria-label={`Modifier ${v.name}`} className="rounded-lg p-2 hover:bg-ink" onClick={() => setEditing(v)}><Pencil size={18} /></button>
                <button aria-label={`Archiver ${v.name}`} className="rounded-lg p-2 text-muted hover:bg-ink"
                  onClick={async () => { if (window.confirm(`Archiver la voix « ${v.name} » ?`)) { await api.post(`/api/characters/${characterId}/voices/${v.id}/archive`); onChange(); } }}>
                  <Archive size={18} />
                </button>
              </div>
            </div>
            {v.sample && <audio src={fileUrl(v.sample.assetId, v.sample.version)} controls preload="none" className="w-full" />}
          </li>
        ))}
      </ul>
      {editing && <VoiceForm characterId={characterId} voice={editing === "new" ? null : editing}
        onClose={() => setEditing(null)} onSaved={() => { setEditing(null); onChange(); }} />}
    </div>
  );
}

function VoiceForm({ characterId, voice, onClose, onSaved }: { characterId: string; voice: Voice | null; onClose: () => void; onSaved: () => void }) {
  const save = useSave();
  const [sample, setSample] = useState<string | null | undefined>(undefined);
  const [picking, setPicking] = useState(false);
  const [cloned, setCloned] = useState(voice?.isCloned ?? false);
  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const speed = formText(f, "speed");
    const body: Record<string, unknown> = {
      name: String(f.get("name")).trim(), provider: formText(f, "provider"), providerVoiceId: formText(f, "providerVoiceId"),
      speed: speed === null ? null : Number(speed.replace(",", ".")), tone: formText(f, "tone"), pronunciation: formText(f, "pronunciation"),
      isPrimary: f.get("isPrimary") === "on", isCloned: cloned, consentConfirmed: f.get("consentConfirmed") === "on",
      consentNote: formText(f, "consentNote"),
    };
    if (sample !== undefined) body.sampleAssetId = sample;
    void save.run(async () => {
      if (voice) await api.patch(`/api/characters/${characterId}/voices/${voice.id}`, body);
      else await api.post(`/api/characters/${characterId}/voices`, body);
      onSaved();
    });
  }
  const sampleLabel = sample === undefined ? (voice?.sample ? "Échantillon actuel conservé" : "Aucun échantillon") : sample ? "Nouvel échantillon choisi" : "Échantillon retiré";
  return (
    <Sheet title={voice ? "Modifier la voix" : "Associer une voix"} onClose={onClose}>
      <form onSubmit={submit} className="space-y-3">
        <Field label="Nom de la voix" name="name" defaultValue={voice?.name} required maxLength={120} />
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Fournisseur (ex. ElevenLabs)" name="provider" defaultValue={voice?.provider} maxLength={60} />
          <Field label="Identifiant de la voix chez le fournisseur" name="providerVoiceId" defaultValue={voice?.providerVoiceId} maxLength={200} />
          <Field label="Vitesse (0,25 à 4)" name="speed" defaultValue={voice?.speed} type="number" />
          <Field label="Ton" name="tone" defaultValue={voice?.tone} maxLength={500} />
        </div>
        <Area label="Prononciation" name="pronunciation" defaultValue={voice?.pronunciation} maxLength={2000} />
        <div className="rounded-xl border border-line p-3">
          <p className="mb-2 text-sm">{sampleLabel}</p>
          <div className="grid grid-cols-2 gap-2">
            <button type="button" className="btn-ghost text-sm" onClick={() => setPicking(true)}>Choisir un échantillon</button>
            <button type="button" className="btn-ghost text-sm" onClick={() => setSample(null)}>Retirer</button>
          </div>
        </div>
        <label className="flex min-h-11 items-center gap-3"><input type="checkbox" name="isPrimary" defaultChecked={voice?.isPrimary} className="h-5 w-5 accent-[#c8501e]" />Voix principale</label>
        <label className="flex min-h-11 items-center gap-3"><input type="checkbox" checked={cloned} onChange={(e) => setCloned(e.target.checked)} className="h-5 w-5 accent-[#c8501e]" />Voix clonée d'une vraie personne</label>
        {cloned && (
          <div className="space-y-3 rounded-xl border border-brand/50 p-3">
            <label className="flex items-start gap-3"><input type="checkbox" name="consentConfirmed" defaultChecked={voice?.consentConfirmed} className="mt-1 h-5 w-5 accent-[#c8501e]" />
              <span>Je confirme avoir l'autorisation de la personne dont la voix est clonée.</span></label>
            <Field label="Preuve / note d'autorisation" name="consentNote" defaultValue={voice?.consentNote} maxLength={1000} />
          </div>
        )}
        <SaveBar {...save} />
      </form>
      {picking && <AssetPicker kind="audio" title="Échantillon de voix" onClose={() => setPicking(false)} onPick={(id) => setSample(id)} />}
    </Sheet>
  );
}

// ----------------------------------------------------------------- cohérence

function CoherenceTab({ c, refs, onSaved }: { c: Character; refs: Reference[]; onSaved: () => void }) {
  const save = useSave();
  const [never, setNever] = useState(c.neverChange);
  const [allowed, setAllowed] = useState(c.allowedVariations);
  const priority = refs.filter((r) => r.isPriority && r.current);
  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    void save.run(async () => {
      await api.patch(`/api/characters/${c.id}`, { identityPrompt: formText(f, "identityPrompt"), neverChange: never, allowedVariations: allowed });
      onSaved();
    });
  }
  return (
    <form onSubmit={submit} className="space-y-3">
      <div className="card space-y-3">
        <Area label="Prompt d'identité permanent (ajouté à chaque génération)" name="identityPrompt" defaultValue={c.identityPrompt} rows={5} maxLength={8000}
          placeholder="ex. Femme de 34 ans, peau mate, cheveux bouclés noirs attachés, cicatrice fine au sourcil gauche…" />
        <ListEditor label="Éléments à ne jamais modifier" value={never} onChange={setNever} placeholder="ex. Cicatrice au sourcil gauche" />
        <ListEditor label="Variantes autorisées" value={allowed} onChange={setAllowed} placeholder="ex. Cheveux lâchés le soir" />
        <SaveBar {...save} />
      </div>
      <div className="card">
        <h2 className="mb-2 font-semibold">Images de référence prioritaires</h2>
        {priority.length ? (
          <ul className="grid auto-rows-fr grid-cols-3 gap-2 sm:grid-cols-5">
            {priority.map((r) => (
              <li key={r.id} className="text-center text-xs">
                <img src={fileUrl(r.current!.assetId, r.current!.assetVersion)} alt="" className="mb-1 aspect-[3/4] w-full rounded-lg object-cover" />
                {r.label || REFERENCE_KIND_LABELS[r.kind]}
              </li>
            ))}
          </ul>
        ) : <p className="text-sm text-muted">Aucune. Ouvre une référence et touche « Rendre prioritaire ».</p>}
      </div>
    </form>
  );
}

// ----------------------------------------------------------------- projets & épisodes

function ProjectsTab({ characterId, detail, onChange }: { characterId: string; detail: Detail; onChange: () => void }) {
  const [error, setError] = useState<string | null>(null);
  const all = useQuery({ queryKey: ["projects"], queryFn: () => api.get<{ items: Array<{ id: string; name: string }> }>("/api/projects") });
  const linked = new Set(detail.projects.map((p) => p.id));
  const available = all.data?.items.filter((p) => !linked.has(p.id)) ?? [];
  const run = async (fn: () => Promise<unknown>) => {
    setError(null);
    try { await fn(); onChange(); } catch (e) { setError(errorMessage(e)); }
  };
  return (
    <div className="grid gap-3 lg:grid-cols-2">
      <section className="card space-y-3">
        <h2 className="font-semibold">Projets</h2>
        {detail.projects.length ? (
          <ul className="space-y-2">
            {detail.projects.map((p) => (
              <li key={p.id} className="flex items-center justify-between gap-2 rounded-xl border border-line p-3">
                <Link to={`/projects/${p.id}`} className="truncate font-medium hover:text-brand-2">{p.name}</Link>
                <button className="shrink-0 text-sm text-muted underline"
                  onClick={() => { if (window.confirm(`Retirer ce personnage du projet « ${p.name} » ?`)) void run(() => api.post(`/api/characters/${characterId}/projects/${p.id}/remove`)); }}>
                  Retirer
                </button>
              </li>
            ))}
          </ul>
        ) : <p className="text-sm text-muted">Relié à aucun projet.</p>}
        {available.length > 0 && (
          <select className="input" value="" aria-label="Ajouter à un projet"
            onChange={(e) => { if (e.target.value) void run(() => api.post(`/api/characters/${characterId}/projects`, { projectId: e.target.value })); }}>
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
            {detail.episodes.map((e) => (
              <li key={e.id} className="rounded-xl border border-line p-3">
                <Link to={`/projects/${e.projectId}`} className="font-medium hover:text-brand-2">
                  S{e.seasonNumber}E{e.number} · {e.title}
                </Link>
                <p className="text-xs text-muted">{e.projectName}{e.role ? ` · ${e.role}` : ""}</p>
              </li>
            ))}
          </ul>
        ) : <p className="text-sm text-muted">Dans aucun épisode. Ajoute-le depuis la page d'un projet.</p>}
      </section>
    </div>
  );
}
