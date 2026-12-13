import { useState, type FormEvent } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate, useSearchParams } from "react-router";
import { Plus, Search, Sparkles } from "lucide-react";
import {
  PROMPT_CATEGORIES, PROMPT_CATEGORY_LABELS, PROMPT_KIND_LABELS, type GenerationKind, type PromptCategory, type PromptTemplateInfo,
} from "@drama/shared";
import { api, errorMessage } from "../lib/api";
import { PageHeader } from "../components/PageHeader";
import { ErrorText, Sheet, StatusBadge } from "../components/ui";

const KINDS = Object.keys(PROMPT_CATEGORIES) as GenerationKind[];
const EXAMPLE = "Portrait de {{character.name}}, {{character.identity_prompt}}.\nDécor : {{environment.name}}, {{environment.lighting}}.\nStyle : {{input.style}}.";

export function PromptsPage() {
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const [q, setQ] = useState("");
  const [kind, setKind] = useState<GenerationKind | "">("");
  const [archived, setArchived] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const creating = params.get("new") === "1";
  const qs = new URLSearchParams({ ...(q.trim() ? { q: q.trim() } : {}), ...(kind ? { kind } : {}), ...(archived ? { archived: "true" } : {}) }).toString();
  const { data, isLoading } = useQuery({
    queryKey: ["prompts", qs],
    queryFn: () => api.get<{ items: PromptTemplateInfo[] }>(`/api/prompts${qs ? `?${qs}` : ""}`),
  });

  async function create(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    setBusy(true); setError(null);
    try {
      const { template } = await api.post<{ template: PromptTemplateInfo }>("/api/prompts", {
        name: String(f.get("name") ?? "").trim(), category: String(f.get("category")), body: String(f.get("body") ?? ""),
      });
      navigate(`/prompts/${template.id}`);
    } catch (err) { setError(errorMessage(err)); } finally { setBusy(false); }
  }

  return (
    <>
      <PageHeader title="Prompt Factory" subtitle="Modèles de prompts réutilisables, remplis avec tes personnages et tes décors."
        action={<button className="btn-primary" onClick={() => setParams({ new: "1" })}><Plus size={20} />Nouveau</button>} />

      <div className="mb-4 space-y-3">
        <label className="relative block">
          <Search size={20} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted" />
          <input className="input pl-11" placeholder="Rechercher un modèle" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Rechercher" />
        </label>
        <div className="grid grid-cols-4 gap-2" role="group" aria-label="Type">
          {(["", ...KINDS] as const).map((k) => (
            <button key={k || "all"} className={`btn ${kind === k ? "bg-brand text-cream" : "border border-line"}`} onClick={() => setKind(k)}>
              {k ? PROMPT_KIND_LABELS[k] : "Tous"}
            </button>
          ))}
        </div>
        <label className="flex min-h-12 items-center gap-3 text-sm text-muted">
          <input type="checkbox" className="h-5 w-5 accent-[#C8501E]" checked={archived} onChange={(e) => setArchived(e.target.checked)} />Voir les modèles archivés
        </label>
      </div>

      {isLoading && <p className="text-muted">Chargement…</p>}
      {data && data.items.length === 0 && (
        <section className="card text-center text-muted">
          <Sparkles className="mx-auto mb-2 text-brand-2" />{archived ? "Aucun modèle archivé." : "Aucun modèle pour l'instant. Crée le premier !"}
        </section>
      )}
      <ul className="grid items-stretch gap-3 lg:grid-cols-2">
        {data?.items.map((t) => (
          <li key={t.id}>
            <Link to={`/prompts/${t.id}`} className="card flex h-full flex-col gap-2 hover:border-brand">
              <div className="flex items-start justify-between gap-2">
                <h2 className="text-lg font-semibold">{t.name}</h2>
                {t.currentVersion && <StatusBadge status={t.currentVersion.status} />}
              </div>
              <p className="text-sm text-muted">{PROMPT_KIND_LABELS[t.outputKind]} · {PROMPT_CATEGORY_LABELS[t.category]} · v{t.currentVersion?.version ?? "—"} ({t.versionCount} version{t.versionCount > 1 ? "s" : ""})</p>
              <p className="line-clamp-2 font-mono text-sm text-cream/80">{t.currentVersion?.body}</p>
              <p className="mt-auto text-xs text-muted">{t.currentVersion?.compatibleModels.length ? `${t.currentVersion.compatibleModels.length} modèle(s) compatible(s)` : "Aucun modèle compatible déclaré"}</p>
            </Link>
          </li>
        ))}
      </ul>

      {creating && (
        <Sheet title="Nouveau modèle de prompt" onClose={() => setParams({})}>
          <form onSubmit={create} className="space-y-3">
            <div><label className="label" htmlFor="name">Nom</label><input id="name" name="name" className="input" required maxLength={200} /></div>
            <div>
              <label className="label" htmlFor="category">Catégorie</label>
              <select id="category" name="category" className="input" required defaultValue="portrait">
                {KINDS.map((k) => (
                  <optgroup key={k} label={PROMPT_KIND_LABELS[k]}>
                    {(PROMPT_CATEGORIES[k] as readonly PromptCategory[]).map((c) => <option key={c} value={c}>{PROMPT_CATEGORY_LABELS[c]}</option>)}
                  </optgroup>
                ))}
              </select>
            </div>
            <div>
              <label className="label" htmlFor="body">Texte (tu pourras l'enrichir ensuite)</label>
              <textarea id="body" name="body" className="input min-h-40 py-3 font-mono text-sm" required defaultValue={EXAMPLE} spellCheck={false} />
            </div>
            <ErrorText error={error} />
            <button className="btn-primary w-full" disabled={busy}>Créer</button>
          </form>
        </Sheet>
      )}
    </>
  );
}
