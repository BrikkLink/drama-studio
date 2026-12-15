import { useState, type FormEvent } from "react";
import { Empty } from "../components/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useSearchParams } from "react-router";
import { Clapperboard, Archive, Plus } from "lucide-react";
import { api, ApiError } from "../lib/api";
import { PageHeader } from "../components/PageHeader";

interface Project { id: string; name: string; description: string | null; createdAt: string }

export function ProjectsPage() {
  const qc = useQueryClient();
  const [params, setParams] = useSearchParams();
  const [open, setOpen] = useState(params.get("new") === "1");
  const [error, setError] = useState<string | null>(null);
  const { data, isLoading } = useQuery({ queryKey: ["projects"], queryFn: () => api.get<{ items: Project[] }>("/api/projects") });

  const create = useMutation({
    mutationFn: (input: { name: string; description?: string }) => api.post("/api/projects", input),
    onSuccess: () => {
      setOpen(false);
      setParams({});
      void qc.invalidateQueries({ queryKey: ["projects"] });
      void qc.invalidateQueries({ queryKey: ["dashboard"] });
    },
    onError: (e) => setError(e instanceof ApiError ? e.message : "Erreur"),
  });

  const archive = useMutation({
    mutationFn: (id: string) => api.post(`/api/projects/${id}/archive`),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["projects"] });
      void qc.invalidateQueries({ queryKey: ["dashboard"] });
    },
  });

  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setError(null);
    const f = new FormData(e.currentTarget);
    const description = String(f.get("description") ?? "").trim();
    create.mutate({ name: String(f.get("name")), ...(description ? { description } : {}) });
  }

  return (
    <>
      <PageHeader title="Projets" action={!open && <button className="btn-primary" onClick={() => setOpen(true)}><Plus size={20} />Nouveau</button>} />

      {open && (
        <form onSubmit={submit} className="card mb-5 space-y-3">
          <div>
            <label className="label" htmlFor="name">Nom du projet</label>
            <input className="input" id="name" name="name" required maxLength={120} autoFocus />
          </div>
          <div>
            <label className="label" htmlFor="description">Description (optionnel)</label>
            <textarea className="input min-h-24 py-3" id="description" name="description" maxLength={2000} />
          </div>
          {error && <p role="alert" className="text-red-300">{error}</p>}
          <div className="grid grid-cols-2 gap-3">
            <button type="button" className="btn-ghost" onClick={() => { setOpen(false); setParams({}); }}>Annuler</button>
            <button className="btn-primary" disabled={create.isPending}>Créer</button>
          </div>
        </form>
      )}

      {isLoading ? <p className="text-muted">Chargement…</p> : data?.items.length ? (
        <ul className="grid auto-rows-fr gap-3 sm:grid-cols-2">
          {data.items.map((p) => (
            <li key={p.id} className="card flex flex-col justify-between gap-3">
              <div>
                <Link to={`/projects/${p.id}`} className="text-lg font-semibold hover:text-brand-2"><h2>{p.name}</h2></Link>
                {p.description && <p className="mt-1 line-clamp-3 text-sm text-muted">{p.description}</p>}
              </div>
              <div className="flex items-center justify-between text-sm text-muted">
                <span>Créé le {new Date(p.createdAt).toLocaleDateString("fr-BE")}</span>
                <button className="btn-ghost min-h-11 px-3 text-sm"
                  onClick={() => { if (confirm(`Archiver « ${p.name} » ? Rien n'est supprimé.`)) archive.mutate(p.id); }}>
                  <Archive size={18} />Archiver
                </button>
              </div>
            </li>
          ))}
        </ul>
      ) : !open && <Empty icon={Clapperboard} title="Ta première série t'attend" text="Un projet regroupe tes saisons, épisodes, personnages et décors. Appuie sur « Nouveau » pour le lancer." />}
    </>
  );
}
