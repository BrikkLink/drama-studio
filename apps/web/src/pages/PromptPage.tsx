import { useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate, useParams } from "react-router";
import { AlertTriangle, ArrowLeft, Archive, Check, Copy, Eye, History, Pencil, Plus, RotateCcw, X } from "lucide-react";
import {
  PROMPT_CATEGORY_LABELS, PROMPT_KIND_LABELS, PROMPT_VARIABLES, isKnownVariable, parsePromptTemplate, variableLabel,
  type PromptPreviewResult, type PromptTemplateInfo, type PromptVariableMeta, type PromptVersionInfo, type ProviderModelInfo,
} from "@drama/shared";
import { ApiError, api, errorMessage, fileUrl } from "../lib/api";
import { PageHeader } from "../components/PageHeader";
import { LaunchGeneration } from "../components/generation";
import { ErrorText, StatusBadge } from "../components/ui";

interface Detail { template: PromptTemplateInfo; versions: PromptVersionInfo[] }
type Tab = "edit" | "preview" | "versions";
const GROUPS = [...new Set(PROMPT_VARIABLES.map((v) => v.group))];

/** Envoie ; si la version en usage est validée, demande confirmation puis renvoie avec confirmReplaceValidated. */
async function withValidatedConfirm<T>(send: (confirm: boolean) => Promise<T>): Promise<T | null> {
  try { return await send(false); } catch (e) {
    if (e instanceof ApiError && e.code === "validated_version") {
      if (!confirm(`${e.message}\n\nContinuer ?`)) return null;
      return send(true);
    }
    throw e;
  }
}

export function PromptPage() {
  const { id = "" } = useParams();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [tab, setTab] = useState<Tab>("edit");
  const [error, setError] = useState<string | null>(null);
  // Message de l'éditeur gardé ici : l'éditeur se recharge sur la nouvelle version après un enregistrement.
  const [notice, setNotice] = useState<string | null>(null);
  const { data, isError, error: loadError } = useQuery({ queryKey: ["prompt", id], queryFn: () => api.get<Detail>(`/api/prompts/${id}`) });
  const refresh = () => Promise.all([qc.invalidateQueries({ queryKey: ["prompt", id] }), qc.invalidateQueries({ queryKey: ["prompts"] })]);

  if (isError) return <ErrorText error={errorMessage(loadError)} />;
  if (!data) return <p className="text-muted">Chargement…</p>;
  const t = data.template;

  const archive = async () => {
    setError(null);
    try {
      await api.post(`/api/prompts/${id}/archive`, {}).catch(async (e) => {
        if (e instanceof ApiError && e.code === "validated_version" && confirm(e.message)) return api.post(`/api/prompts/${id}/archive`, { confirm: true });
        throw e;
      });
      await refresh();
    } catch (e) { setError(errorMessage(e)); }
  };
  const restore = async () => { await api.post(`/api/prompts/${id}/restore`); await refresh(); };
  const duplicate = async () => { const r = await api.post<{ template: PromptTemplateInfo }>(`/api/prompts/${id}/duplicate`); navigate(`/prompts/${r.template.id}`); };

  return (
    <>
      <Link to="/prompts" className="mb-3 inline-flex min-h-12 items-center gap-2 text-muted hover:text-cream"><ArrowLeft size={20} />Prompt Factory</Link>
      <PageHeader title={t.name} subtitle={`${PROMPT_KIND_LABELS[t.outputKind]} · ${PROMPT_CATEGORY_LABELS[t.category]} · version en usage : v${t.currentVersion?.version ?? "—"}`} />
      {t.archivedAt && <p role="status" className="mb-3 rounded-xl bg-line/60 p-3 text-sm">Modèle archivé. <button className="underline" onClick={() => void restore()}>Le restaurer</button></p>}
      <ErrorText error={error} />
      <div className="mb-4 grid grid-cols-3 gap-2" role="tablist">
        {([["edit", "Éditer", Pencil], ["preview", "Aperçu", Eye], ["versions", "Versions", History]] as const).map(([k, label, Icon]) => (
          <button key={k} role="tab" aria-selected={tab === k} className={`btn gap-1.5 px-2 ${tab === k ? "bg-brand text-cream" : "border border-line"}`} onClick={() => setTab(k)}>
            <Icon size={18} className="shrink-0" />{label}
          </button>
        ))}
      </div>
      {notice && tab === "edit" && <p role="status" className="mb-3 rounded-xl bg-emerald-500/15 p-3 text-sm text-emerald-300">{notice}</p>}
      {tab === "edit" && <Editor key={t.currentVersion?.id} template={t} disabled={Boolean(t.archivedAt)}
        onSaved={async (msg) => { setNotice(msg); await refresh(); }} onEdit={() => setNotice(null)} />}
      {tab === "preview" && <Preview template={t} versions={data.versions} />}
      {tab === "versions" && <Versions template={t} versions={data.versions} onChange={refresh} />}
      {!t.archivedAt && (
        <div className="mt-6 grid grid-cols-2 gap-2">
          <button className="btn-ghost" onClick={() => void duplicate()}><Copy size={20} />Dupliquer</button>
          <button className="btn-ghost" onClick={() => void archive()}><Archive size={20} />Archiver</button>
        </div>
      )}
    </>
  );
}

// ------------------------------------------------------------------ édition

function Editor({ template, disabled, onSaved, onEdit }: {
  template: PromptTemplateInfo; disabled: boolean; onSaved: (msg: string) => Promise<unknown>; onEdit: () => void;
}) {
  const cur = template.currentVersion;
  const [body, setBody] = useState(cur?.body ?? "");
  const [meta, setMeta] = useState<Record<string, PromptVariableMeta>>(() => Object.fromEntries((cur?.variables ?? []).map((v) => [v.name, v])));
  const [models, setModels] = useState<string[]>(cur?.compatibleModels ?? []);
  const [params, setParams] = useState(() => Object.entries(cur?.params ?? {}).map(([k, v]) => `${k} = ${v}`).join("\n"));
  const [note, setNote] = useState("");
  const [pick, setPick] = useState("character.name");
  const [inputName, setInputName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const area = useRef<HTMLTextAreaElement>(null);
  const parsed = useMemo(() => parsePromptTemplate(body), [body]);
  const catalog = useQuery({
    queryKey: ["models", template.outputKind],
    queryFn: () => api.get<{ items: ProviderModelInfo[] }>(`/api/providers/models?kind=${template.outputKind}`),
  });

  const insert = (name: string) => {
    const el = area.current;
    const tok = `{{${name}}}`;
    const at = el?.selectionStart ?? body.length;
    const end = el?.selectionEnd ?? at;
    setBody(body.slice(0, at) + tok + body.slice(end));
    requestAnimationFrame(() => { el?.focus(); el?.setSelectionRange(at + tok.length, at + tok.length); });
  };
  const metaOf = (name: string): PromptVariableMeta => meta[name] ?? { name, required: true, default: null, description: null };
  const setMetaOf = (name: string, patch: Partial<PromptVariableMeta>) => setMeta({ ...meta, [name]: { ...metaOf(name), ...patch } });

  const save = useMutation({
    mutationFn: () => {
      const p: Record<string, string | number | boolean> = {};
      for (const line of params.split("\n")) {
        const m = /^\s*([a-z][a-z0-9_]{0,40})\s*=\s*(.*?)\s*$/.exec(line);
        if (!m) { if (line.trim()) throw new Error(`Paramètre illisible : « ${line.trim()} » (format : nom = valeur)`); continue; }
        const raw = m[2]!;
        p[m[1]!] = raw === "true" ? true : raw === "false" ? false : raw !== "" && !Number.isNaN(Number(raw)) ? Number(raw) : raw;
      }
      const payload = { body, variables: parsed.variables.map(metaOf), params: p, compatibleModels: models, note: note || null };
      return withValidatedConfirm((confirmReplaceValidated) => api.post<{ version: PromptVersionInfo }>(`/api/prompts/${template.id}/versions`, { ...payload, confirmReplaceValidated }));
    },
    onMutate: () => { setError(null); onEdit(); },
    onSuccess: async (r) => { if (r) await onSaved(`Version ${r.version.version} enregistrée et mise en usage.`); },
    onError: (e) => setError(e instanceof Error && !(e instanceof ApiError) ? e.message : errorMessage(e)),
  });

  return (
    <div className="grid items-start gap-3 lg:grid-cols-2">
      <section className="card space-y-3">
        <h2 className="font-semibold">Texte du prompt</h2>
        <div className="grid grid-cols-[1fr_auto] gap-2">
          <select className="input" aria-label="Variable à insérer" value={pick} onChange={(e) => setPick(e.target.value)}>
            {GROUPS.map((g) => <optgroup key={g} label={g}>{PROMPT_VARIABLES.filter((v) => v.group === g).map((v) => <option key={v.name} value={v.name}>{v.label}</option>)}</optgroup>)}
          </select>
          <button type="button" className="btn-ghost" onClick={() => insert(pick)} disabled={disabled}><Plus size={18} />Insérer</button>
        </div>
        <div className="grid grid-cols-[1fr_auto] gap-2">
          <input className="input" placeholder="Saisie libre (ex. style)" value={inputName} aria-label="Nom de la saisie libre"
            onChange={(e) => setInputName(e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, "_"))} />
          <button type="button" className="btn-ghost" disabled={disabled || !isKnownVariable(`input.${inputName}`)} onClick={() => { insert(`input.${inputName}`); setInputName(""); }}>
            <Plus size={18} />Saisie
          </button>
        </div>
        <textarea ref={area} aria-label="Texte du prompt" className="input min-h-64 py-3 font-mono text-sm leading-relaxed" value={body} spellCheck={false}
          onChange={(e) => setBody(e.target.value)} disabled={disabled} maxLength={20000} />
        {parsed.errors.length > 0 && (
          <ul role="alert" className="space-y-1 rounded-xl bg-red-500/15 p-3 text-sm text-red-300">
            {parsed.errors.map((e, i) => <li key={i}>{e.message}</li>)}
          </ul>
        )}
      </section>

      <section className="card space-y-3">
        <h2 className="font-semibold">Variables détectées ({parsed.variables.length})</h2>
        {parsed.variables.length === 0 && <p className="text-sm text-muted">Aucune variable : le texte sera envoyé tel quel.</p>}
        <ul className="space-y-2">
          {parsed.variables.map((name) => {
            const m = metaOf(name);
            return (
              <li key={name} className="rounded-xl border border-line p-3" data-testid="variable-row">
                <p className="text-sm font-medium">{variableLabel(name)} <span className="font-mono text-xs text-muted">{`{{${name}}}`}</span></p>
                <div className="mt-2 grid grid-cols-[auto_1fr] items-center gap-3">
                  <label className="flex min-h-12 items-center gap-2 text-sm">
                    <input type="checkbox" className="h-5 w-5 accent-[#C8501E]" checked={m.required} disabled={disabled}
                      onChange={(e) => setMetaOf(name, { required: e.target.checked })} />Obligatoire
                  </label>
                  <input className="input" placeholder="Valeur par défaut" value={m.default ?? ""} disabled={disabled} aria-label={`Valeur par défaut de ${name}`}
                    onChange={(e) => setMetaOf(name, { default: e.target.value || null })} />
                </div>
              </li>
            );
          })}
        </ul>

        <h2 className="pt-2 font-semibold">Modèles compatibles</h2>
        {catalog.data?.items.length === 0 && <p className="text-sm text-muted">Aucun modèle {PROMPT_KIND_LABELS[template.outputKind].toLowerCase()} disponible sur ce serveur pour l'instant.</p>}
        <ul className="space-y-1">
          {catalog.data?.items.map((m) => {
            const ref = `${m.adapterId}/${m.modelId}`;
            return (
              <li key={ref}>
                <label className="flex min-h-12 items-center gap-3 rounded-xl border border-line px-3">
                  <input type="checkbox" className="h-5 w-5 accent-[#C8501E]" checked={models.includes(ref)} disabled={disabled}
                    onChange={(e) => setModels(e.target.checked ? [...models, ref] : models.filter((x) => x !== ref))} />
                  <span className="text-sm">{m.label}{m.simulated && <span className="ml-2 rounded bg-line px-1.5 py-0.5 text-xs">simulé</span>}</span>
                </label>
              </li>
            );
          })}
        </ul>
        {/* Modèles déclarés mais absents du catalogue actuel : visibles, retirables, jamais perdus en silence. */}
        {models.filter((r) => !catalog.data?.items.some((m) => `${m.adapterId}/${m.modelId}` === r)).map((r) => (
          <p key={r} className="flex items-center justify-between rounded-xl bg-amber-500/15 p-2 text-sm text-amber-300">
            {r} : indisponible<button type="button" className="p-2" aria-label={`Retirer ${r}`} onClick={() => setModels(models.filter((x) => x !== r))}><X size={16} /></button>
          </p>
        ))}

        <div>
          <label className="label" htmlFor="params">Paramètres (un par ligne : nom = valeur)</label>
          <textarea id="params" className="input min-h-20 py-2 font-mono text-sm" value={params} onChange={(e) => setParams(e.target.value)} disabled={disabled} placeholder="aspect_ratio = 9:16" />
        </div>
        <div>
          <label className="label" htmlFor="note">Note de version (facultatif)</label>
          <input id="note" className="input" value={note} onChange={(e) => setNote(e.target.value)} disabled={disabled} maxLength={500} />
        </div>
        <ErrorText error={error} />
        <button className="btn-primary w-full" disabled={disabled || save.isPending || parsed.errors.length > 0 || !body.trim()} onClick={() => save.mutate()}>
          <Check size={20} />Enregistrer une nouvelle version
        </button>
      </section>
    </div>
  );
}

// ------------------------------------------------------------------ aperçu

interface Named { id: string; name: string }
function Preview({ template, versions }: { template: PromptTemplateInfo; versions: PromptVersionInfo[] }) {
  const [versionId, setVersionId] = useState(template.currentVersion?.id ?? "");
  const [projectId, setProjectId] = useState("");
  const [episodeId, setEpisodeId] = useState("");
  const [sceneId, setSceneId] = useState("");
  const [characterId, setCharacterId] = useState("");
  const [outfitId, setOutfitId] = useState("");
  const [expressionId, setExpressionId] = useState("");
  const [environmentId, setEnvironmentId] = useState("");
  const [variantId, setVariantId] = useState("");
  const [angleId, setAngleId] = useState("");
  const [model, setModel] = useState("");
  const [inputs, setInputs] = useState<Record<string, string>>({});
  const [stored, setResult] = useState<(PromptPreviewResult & { forKey?: string }) | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const version = versions.find((v) => v.id === versionId) ?? template.currentVersion;
  const inputVars = (version?.variables ?? []).filter((v) => v.name.startsWith("input."));

  const projects = useQuery({ queryKey: ["projects"], queryFn: () => api.get<{ items: Named[] }>("/api/projects") });
  const project = useQuery({ queryKey: ["project", projectId], enabled: Boolean(projectId),
    queryFn: () => api.get<{ seasons: Array<{ number: number; episodes: Array<{ id: string; number: number; title: string }> }> }>(`/api/projects/${projectId}`) });
  const episode = useQuery({ queryKey: ["episode", episodeId], enabled: Boolean(episodeId),
    queryFn: () => api.get<{ sequences: Array<{ title: string; scenes: Array<{ id: string; title: string }> }> }>(`/api/episodes/${episodeId}`) });
  const characters = useQuery({ queryKey: ["characters", ""], queryFn: () => api.get<{ items: Named[] }>("/api/characters") });
  const character = useQuery({ queryKey: ["character", characterId], enabled: Boolean(characterId),
    queryFn: () => api.get<{ outfits: Named[]; expressions: Named[] }>(`/api/characters/${characterId}`) });
  const environments = useQuery({ queryKey: ["environments", ""], queryFn: () => api.get<{ items: Named[] }>("/api/environments") });
  const environment = useQuery({ queryKey: ["environment", environmentId], enabled: Boolean(environmentId),
    queryFn: () => api.get<{ variants: Named[]; angles: Named[] }>(`/api/environments/${environmentId}`) });



  const ctx = () => ({
    versionId: versionId || undefined, sceneId: sceneId || undefined, projectId: !sceneId && projectId ? projectId : undefined,
    characterId: characterId || undefined, outfitId: outfitId || undefined, expressionId: expressionId || undefined,
    environmentId: !sceneId && environmentId ? environmentId : undefined, variantId: !sceneId && variantId ? variantId : undefined,
    angleId: !sceneId && angleId ? angleId : undefined, model: model || undefined,
    inputs: Object.fromEntries(Object.entries(inputs).filter(([, v]) => v.trim())),
  });
  // Un aperçu n'est affiché QUE pour la sélection exacte qui l'a produit (correctif 4.4 bis : un résultat
  // obtenu pour une autre sélection — réponse tardive ou désordonnée, saisie modifiée depuis — n'est jamais montré).
  const ctxKey = JSON.stringify(ctx());
  const seq = useRef(0);
  const run = useMutation({
    mutationFn: async () => {
      const mine = ++seq.current;
      const key = JSON.stringify(ctx());
      const r = await api.post<{ preview: PromptPreviewResult }>(`/api/prompts/${template.id}/preview`, JSON.parse(key));
      return { mine, key, preview: r.preview };
    },
    onMutate: () => { setError(null); setCopied(false); },
    onSuccess: (r) => { if (r.mine === seq.current) setResult({ ...r.preview, forKey: r.key } as PromptPreviewResult & { forKey: string }); },
    onError: (e) => { setResult(null); setError(errorMessage(e)); },
  });
  const result = stored && stored.forKey === ctxKey ? stored : null;
  const copy = async () => {
    try {
      const r = await api.post<{ prompt: string }>(`/api/prompts/${template.id}/render`, ctx());
      await navigator.clipboard.writeText(r.prompt);
      setCopied(true);
    } catch (e) { setError(errorMessage(e)); }
  };

  const sel = (label: string, value: string, set: (v: string) => void, items: Named[] | undefined, opts: { disabled?: boolean; empty?: string } = {}) => (
    <div>
      <label className="label">{label}</label>
      <select className="input" aria-label={label} value={value} disabled={opts.disabled} onChange={(e) => set(e.target.value)}>
        <option value="">{opts.empty ?? "— Aucun —"}</option>
        {items?.map((i) => <option key={i.id} value={i.id}>{i.name}</option>)}
      </select>
    </div>
  );
  const episodes = project.data?.seasons.flatMap((s) => s.episodes.map((e) => ({ id: e.id, name: `S${s.number} · É${e.number} — ${e.title}` })));
  const scenes = episode.data?.sequences.flatMap((sq) => sq.scenes.map((s) => ({ id: s.id, name: `${sq.title} › ${s.title}` })));

  return (
    <div className="grid items-start gap-3 lg:grid-cols-2">
      <section className="card space-y-3">
        <h2 className="font-semibold">Avec quoi remplir le prompt ?</h2>
        <div>
          <label className="label">Version</label>
          <select className="input" aria-label="Version" value={versionId} onChange={(e) => setVersionId(e.target.value)}>
            {versions.map((v) => <option key={v.id} value={v.id}>v{v.version} — {v.status === "validated" ? "validée" : v.status === "rejected" ? "rejetée" : "brouillon"}{v.id === template.currentVersion?.id ? " (en usage)" : ""}</option>)}
          </select>
        </div>
        <div className="grid gap-3 sm:grid-cols-3">
          {sel("Projet", projectId, (v) => { setProjectId(v); setEpisodeId(""); setSceneId(""); }, projects.data?.items)}
          {sel("Épisode", episodeId, (v) => { setEpisodeId(v); setSceneId(""); }, episodes, { disabled: !projectId })}
          {sel("Scène", sceneId, setSceneId, scenes, { disabled: !episodeId })}
        </div>
        {sceneId && <p className="text-xs text-muted">La scène fixe le décor, la variante et l'angle ; si elle n'a qu'un personnage, il est choisi automatiquement.</p>}
        <div className="grid gap-3 sm:grid-cols-3">
          {sel("Personnage", characterId, (v) => { setCharacterId(v); setOutfitId(""); setExpressionId(""); }, characters.data?.items, { empty: sceneId ? "— Celui de la scène —" : "— Aucun —" })}
          {sel("Tenue", outfitId, setOutfitId, character.data?.outfits, { disabled: !characterId })}
          {sel("Expression", expressionId, setExpressionId, character.data?.expressions, { disabled: !characterId })}
        </div>
        {!sceneId && (
          <div className="grid gap-3 sm:grid-cols-3">
            {sel("Décor", environmentId, (v) => { setEnvironmentId(v); setVariantId(""); setAngleId(""); }, environments.data?.items)}
            {sel("Variante", variantId, setVariantId, environment.data?.variants, { disabled: !environmentId })}
            {sel("Angle", angleId, setAngleId, environment.data?.angles, { disabled: !environmentId })}
          </div>
        )}
        {inputVars.map((v) => (
          <div key={v.name}>
            <label className="label" htmlFor={`in-${v.name}`}>{variableLabel(v.name)}{v.required && !v.default ? " *" : ""}</label>
            <input id={`in-${v.name}`} className="input" placeholder={v.default ?? ""} value={inputs[v.name.slice(6)] ?? ""}
              onChange={(e) => setInputs({ ...inputs, [v.name.slice(6)]: e.target.value })} maxLength={5000} />
          </div>
        ))}
        <div>
          <label className="label">Modèle (facultatif)</label>
          <select className="input" aria-label="Modèle" value={model} onChange={(e) => setModel(e.target.value)}>
            <option value="">— Sans modèle —</option>
            {version?.compatibleModels.map((m) => <option key={m} value={m}>{m}</option>)}
          </select>
        </div>
        <button className="btn-primary w-full" onClick={() => run.mutate()} disabled={run.isPending}><Eye size={20} />Voir le prompt final</button>
        <ErrorText error={error} />
      </section>

      <section className="card space-y-3" aria-live="polite">
        <h2 className="font-semibold">Résultat</h2>
        {!result && <p className="text-sm text-muted">Choisis une scène ou des fiches, puis « Voir le prompt final ». Rien n'est généré : c'est seulement le texte.</p>}
        {result && (
          <>
            <p className={`rounded-xl p-3 text-sm font-medium ${result.complete ? "bg-emerald-500/15 text-emerald-300" : "bg-red-500/15 text-red-300"}`} data-testid="preview-status">
              {result.complete ? "Prompt complet : prêt à être utilisé." : `Il manque ${result.missing.length} valeur(s) obligatoire(s).`}
            </p>
            <pre className="whitespace-pre-wrap break-words rounded-xl border border-line bg-ink p-3 font-mono text-sm leading-relaxed" data-testid="preview-text">
              {result.segments.map((s, i) => s.type === "text" ? <span key={i}>{s.text}</span>
                : s.source === "missing" ? <mark key={i} className="rounded bg-red-500/25 px-1 text-red-200">⟦{variableLabel(s.name)}⟧</mark>
                : <span key={i} className="underline decoration-brand decoration-2 underline-offset-4" title={variableLabel(s.name)}>{s.value}</span>)}
            </pre>
            {result.missing.length > 0 && (
              <ul className="space-y-1 text-sm text-red-300">{result.missing.map((m) => <li key={m.name}>Manque : {m.label}</li>)}</ul>
            )}
            {result.warnings.map((w) => <p key={w} className="flex gap-2 text-sm text-amber-300"><AlertTriangle size={18} className="shrink-0" />{w}</p>)}
            {result.model && <p className="text-sm text-muted">Modèle : {result.model.label}{result.model.simulated ? " (simulé)" : ""} · images de référence envoyées : {result.model.referencesSent}/{result.references.length}</p>}
            {result.references.length > 0 && (
              <>
                <h3 className="text-sm font-semibold">Références visuelles jointes ({result.references.length})</h3>
                <ul className="grid grid-cols-3 gap-2">
                  {result.references.map((r) => (
                    <li key={r.referenceId} className="overflow-hidden rounded-xl border border-line">
                      <img src={fileUrl(r.assetId, r.assetVersion)} alt={r.label ?? r.kind} className="aspect-square w-full object-cover" loading="lazy" />
                      <p className="truncate px-2 py-1 text-xs text-muted">{r.owner === "environment" ? "Décor" : r.owner === "scene" ? "Scène" : "Perso"} · {r.label ?? r.kind}</p>
                    </li>
                  ))}
                </ul>
              </>
            )}
            <button className="btn-ghost w-full" disabled={!result.complete} onClick={() => void copy()}><Copy size={20} />{copied ? "Copié !" : "Copier le prompt"}</button>
            {result.complete && model
              ? <LaunchGeneration key={JSON.stringify(ctx())} context={{ ...ctx(), templateId: template.id, model, episodeId: episodeId || undefined }} />
              : result.complete && <p className="text-sm text-muted">Choisis un modèle pour pouvoir lancer une génération.</p>}
          </>
        )}
      </section>
    </div>
  );
}

// ------------------------------------------------------------------ versions

function Versions({ template, versions, onChange }: { template: PromptTemplateInfo; versions: PromptVersionInfo[]; onChange: () => Promise<unknown> }) {
  const [error, setError] = useState<string | null>(null);
  const act = async (fn: () => Promise<unknown>) => { setError(null); try { await fn(); await onChange(); } catch (e) { setError(errorMessage(e)); } };
  const use = (v: PromptVersionInfo) => act(() => withValidatedConfirm((c) => api.post(`/api/prompts/${template.id}/current`, { versionId: v.id, confirmReplaceValidated: c })));
  return (
    <section className="space-y-3">
      <ErrorText error={error} />
      {versions.map((v) => {
        const current = v.id === template.currentVersion?.id;
        return (
          <article key={v.id} className={`card space-y-2 ${current ? "border-brand" : ""}`} data-testid="version-card">
            <div className="flex items-center justify-between gap-2">
              <h3 className="font-semibold">Version {v.version}{current && <span className="ml-2 text-sm text-brand-2">en usage</span>}</h3>
              <StatusBadge status={v.status} />
            </div>
            <p className="text-xs text-muted">{new Date(v.createdAt).toLocaleString("fr-BE")}{v.note ? ` · ${v.note}` : ""} · {v.compatibleModels.length} modèle(s) compatible(s)</p>
            <pre className="max-h-40 overflow-auto whitespace-pre-wrap rounded-xl bg-ink p-3 font-mono text-xs">{v.body}</pre>
            <div className="grid grid-cols-3 gap-2">
              <button className="btn-ghost" disabled={current || v.status === "rejected" || Boolean(template.archivedAt)} onClick={() => void use(v)}><RotateCcw size={18} />Utiliser</button>
              <button className="btn-ghost" disabled={v.status === "validated" || Boolean(template.archivedAt)} onClick={() => void act(() => api.post(`/api/prompts/${template.id}/versions/${v.id}/validate`))}><Check size={18} />Valider</button>
              <button className="btn-ghost" disabled={current || v.status === "rejected" || Boolean(template.archivedAt)} onClick={() => void act(() => api.post(`/api/prompts/${template.id}/versions/${v.id}/reject`))}><X size={18} />Rejeter</button>
            </div>
          </article>
        );
      })}
    </section>
  );
}
