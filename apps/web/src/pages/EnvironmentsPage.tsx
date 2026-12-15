import { useState, type FormEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate, useSearchParams } from "react-router";
import { Map as MapIcon, Plus, Search } from "lucide-react";
import { ENVIRONMENT_CATEGORIES, ENVIRONMENT_CATEGORY_LABELS } from "@drama/shared";
import { api, errorMessage, fileUrl } from "../lib/api";
import { PageHeader } from "../components/PageHeader";
import { Empty, ErrorText, Sheet } from "../components/ui";

interface EnvItem {
  id: string; name: string; category: (typeof ENVIRONMENT_CATEGORIES)[number]; location: string | null;
  projectCount: number; variantCount: number; sceneCount: number; cover: { assetId: string; version: number } | null;
}

export function EnvironmentsPage() {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const [q, setQ] = useState("");
  const [category, setCategory] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const qs = new URLSearchParams();
  if (q.trim()) qs.set("q", q.trim());
  if (category) qs.set("category", category);
  const { data, isLoading } = useQuery({ queryKey: ["environments", q.trim(), category], queryFn: () => api.get<{ items: EnvItem[] }>(`/api/environments?${qs}`) });

  async function create(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setBusy(true); setError(null);
    const f = new FormData(e.currentTarget);
    try {
      const res = await api.post<{ environment: { id: string } }>("/api/environments", {
        name: String(f.get("name")), category: String(f.get("category")), location: String(f.get("location") ?? "").trim() || null,
      });
      void qc.invalidateQueries({ queryKey: ["environments"] });
      void qc.invalidateQueries({ queryKey: ["dashboard"] });
      navigate(`/environments/${res.environment.id}`);
    } catch (err) { setError(errorMessage(err)); } finally { setBusy(false); }
  }

  return (
    <>
      <PageHeader title="Décors" subtitle="Lieux réutilisables dans toutes tes scènes"
        action={<button className="btn-primary" onClick={() => setParams({ new: "1" })}><Plus size={20} />Nouveau</button>} />
      <div className="mb-4 grid gap-2 sm:grid-cols-[1fr_14rem]">
        <label className="relative block">
          <Search size={20} className="pointer-events-none absolute left-4 top-1/2 -translate-y-1/2 text-muted" />
          <input className="input pl-12" placeholder="Rechercher un décor" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Rechercher" />
        </label>
        <select className="input" value={category} onChange={(e) => setCategory(e.target.value)} aria-label="Catégorie">
          <option value="">Toutes les catégories</option>
          {ENVIRONMENT_CATEGORIES.map((c) => <option key={c} value={c}>{ENVIRONMENT_CATEGORY_LABELS[c]}</option>)}
        </select>
      </div>

      {isLoading ? <p className="text-muted">Chargement…</p> : data?.items.length ? (
        <ul className="grid auto-rows-fr grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {data.items.map((e) => (
            <li key={e.id}>
              <Link to={`/environments/${e.id}`} className="card flex h-full flex-col gap-2 p-2 hover:border-brand">
                {e.cover
                  ? <img src={fileUrl(e.cover.assetId, e.cover.version)} alt={e.name} loading="lazy" className="aspect-video w-full rounded-xl bg-ink object-cover" />
                  : <span className="flex aspect-video w-full items-center justify-center rounded-xl bg-ink"><MapIcon size={40} className="text-muted" /></span>}
                <span className="px-1">
                  <span className="block truncate font-semibold">{e.name}</span>
                  <span className="block truncate text-xs text-muted">
                    {ENVIRONMENT_CATEGORY_LABELS[e.category]} · {e.variantCount} variante{e.variantCount > 1 ? "s" : ""} · {e.sceneCount} scène{e.sceneCount > 1 ? "s" : ""}
                  </span>
                </span>
              </Link>
            </li>
          ))}
        </ul>
      ) : (q || category ? <p className="card text-muted">Aucun résultat.</p> : <Empty icon={MapIcon} title="Construis ton premier décor" text="Café, rue, appartement : chaque lieu garde sa lumière, ses angles et ses variantes jour et nuit." />)}

      {params.get("new") === "1" && (
        <Sheet title="Nouveau décor" onClose={() => setParams({})}>
          <form onSubmit={create} className="space-y-3">
            <div>
              <label className="label" htmlFor="name">Nom</label>
              <input className="input" id="name" name="name" required maxLength={120} autoFocus placeholder="ex. Restaurant de Yasmine" />
            </div>
            <div>
              <label className="label" htmlFor="category">Catégorie</label>
              <select className="input" id="category" name="category" defaultValue="other">
                {ENVIRONMENT_CATEGORIES.map((c) => <option key={c} value={c}>{ENVIRONMENT_CATEGORY_LABELS[c]}</option>)}
              </select>
            </div>
            <div>
              <label className="label" htmlFor="location">Lieu (optionnel)</label>
              <input className="input" id="location" name="location" maxLength={500} />
            </div>
            <ErrorText error={error} />
            <button className="btn-primary w-full" disabled={busy}>Créer et compléter</button>
          </form>
        </Sheet>
      )}
    </>
  );
}
