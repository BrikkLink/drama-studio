import { useState, type FormEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useParams } from "react-router";
import { Clapperboard, ArrowLeft, Plus, UserPlus, X } from "lucide-react";
import { api, errorMessage } from "../lib/api";
import { Empty, Area, ErrorText, Field, Sheet, formText } from "../components/ui";
import { ArtDirectionPanel } from "../components/ArtDirectionPanel";
import { CoherencePanel } from "../components/CoherencePanel";

interface Episode { id: string; number: number; title: string; synopsis: string | null; cast: Array<{ characterId: string; name: string; role: string | null }> }
interface Season { id: string; number: number; title: string | null; episodes: Episode[] }
interface ProjectDetail {
  project: { id: string; name: string; description: string | null };
  characters: Array<{ id: string; name: string; nickname: string | null }>;
  seasons: Season[];
}

export function ProjectPage() {
  const { id = "" } = useParams();
  const qc = useQueryClient();
  const [error, setError] = useState<string | null>(null);
  const [sheet, setSheet] = useState<{ type: "season" } | { type: "episode"; season: Season } | null>(null);
  const { data, isLoading, isError } = useQuery({ queryKey: ["project", id], queryFn: () => api.get<ProjectDetail>(`/api/projects/${id}`) });
  const allChars = useQuery({ queryKey: ["characters", ""], queryFn: () => api.get<{ items: Array<{ id: string; name: string }> }>("/api/characters") });

  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ["project", id] });
    void qc.invalidateQueries({ queryKey: ["character"] });
    void qc.invalidateQueries({ queryKey: ["characters"] });
    void qc.invalidateQueries({ queryKey: ["dashboard"] });
  };
  const run = async (fn: () => Promise<unknown>) => {
    setError(null);
    try { await fn(); refresh(); return true; } catch (e) { setError(errorMessage(e)); return false; }
  };

  if (isLoading) return <p className="text-muted">Chargement…</p>;
  if (isError || !data) return <p className="card text-red-300">Projet introuvable.</p>;
  const inProject = new Set(data.characters.map((c) => c.id));
  const addable = allChars.data?.items.filter((c) => !inProject.has(c.id)) ?? [];
  const nextSeason = (data.seasons.at(-1)?.number ?? 0) + 1;

  return (
    <>
      <Link to="/projects" className="mb-3 inline-flex min-h-11 items-center gap-2 text-muted"><ArrowLeft size={20} />Projets</Link>
      <h1 className="text-2xl font-bold">{data.project.name}</h1>
      {data.project.description && <p className="mt-1 text-muted">{data.project.description}</p>}
      <div className="my-4"><ErrorText error={error} /></div>
      <ArtDirectionPanel projectId={id} />
      <CoherencePanel projectId={id} />

      <section className="card mb-4 space-y-3">
        <h2 className="font-semibold">Personnages du projet</h2>
        {data.characters.length ? (
          <ul className="flex flex-wrap gap-2">
            {data.characters.map((c) => (
              <li key={c.id}><Link to={`/characters/${c.id}`} className="inline-flex min-h-11 items-center rounded-xl border border-line px-3 hover:border-brand">{c.name}</Link></li>
            ))}
          </ul>
        ) : <p className="text-sm text-muted">Aucun personnage dans ce projet.</p>}
        {addable.length > 0 && (
          <select className="input" value="" aria-label="Ajouter un personnage au projet"
            onChange={(e) => { if (e.target.value) void run(() => api.post(`/api/characters/${e.target.value}/projects`, { projectId: id })); }}>
            <option value="">+ Ajouter un personnage existant…</option>
            {addable.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        )}
      </section>

      <div className="mb-3 flex items-center justify-between gap-3">
        <h2 className="text-lg font-semibold">Saisons et épisodes</h2>
        <button className="btn-primary text-sm" onClick={() => setSheet({ type: "season" })}><Plus size={18} />Saison</button>
      </div>
      {data.seasons.length === 0 && <Empty icon={Clapperboard} title="Ouvre la saison 1" text="Chaque saison contient ses épisodes, avec leur distribution et leurs décors." />}
      <div className="space-y-4">
        {data.seasons.map((s) => (
          <section key={s.id} className="card space-y-3">
            <div className="flex items-center justify-between gap-2">
              <h3 className="font-semibold">Saison {s.number}{s.title ? ` — ${s.title}` : ""}</h3>
              <button className="btn-ghost min-h-11 px-3 text-sm" onClick={() => setSheet({ type: "episode", season: s })}><Plus size={18} />Épisode</button>
            </div>
            {s.episodes.length === 0 && <p className="text-sm text-muted">Aucun épisode.</p>}
            <ul className="space-y-2">
              {s.episodes.map((e) => {
                const castIds = new Set(e.cast.map((c) => c.characterId));
                const candidates = data.characters.filter((c) => !castIds.has(c.id));
                return (
                  <li key={e.id} className="space-y-2 rounded-xl border border-line p-3">
                    <Link to={`/episodes/${e.id}`} className="block font-medium hover:text-brand-2">É{e.number} · {e.title} →</Link>
                    {e.synopsis && <p className="text-sm text-muted">{e.synopsis}</p>}
                    <ul className="flex flex-wrap gap-2">
                      {e.cast.map((c) => (
                        <li key={c.characterId} className="inline-flex min-h-10 items-center gap-1 rounded-lg bg-panel pl-3 text-sm">
                          <Link to={`/characters/${c.characterId}`}>{c.name}{c.role ? ` (${c.role})` : ""}</Link>
                          <button aria-label={`Retirer ${c.name} de l'épisode`} className="p-2 text-muted hover:text-red-300"
                            onClick={() => void run(() => api.post(`/api/episodes/${e.id}/characters/${c.characterId}/remove`))}><X size={16} /></button>
                        </li>
                      ))}
                    </ul>
                    {candidates.length > 0 && (
                      <label className="flex items-center gap-2">
                        <UserPlus size={18} className="shrink-0 text-muted" />
                        <select className="input min-h-11" value="" aria-label={`Ajouter un personnage à l'épisode ${e.number}`}
                          onChange={(ev) => {
                            const characterId = ev.target.value;
                            if (!characterId) return;
                            const role = window.prompt("Rôle dans cet épisode (optionnel)") ?? "";
                            void run(() => api.post(`/api/episodes/${e.id}/characters`, { characterId, role: role.trim() || null }));
                          }}>
                          <option value="">Ajouter un personnage…</option>
                          {candidates.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                        </select>
                      </label>
                    )}
                  </li>
                );
              })}
            </ul>
          </section>
        ))}
      </div>

      {sheet?.type === "season" && (
        <Sheet title="Nouvelle saison" onClose={() => setSheet(null)}>
          <form className="space-y-3" onSubmit={async (e: FormEvent<HTMLFormElement>) => {
            e.preventDefault();
            const f = new FormData(e.currentTarget);
            if (await run(() => api.post(`/api/projects/${id}/seasons`, { number: Number(f.get("number")), title: formText(f, "title") }))) setSheet(null);
          }}>
            <Field label="Numéro" name="number" type="number" defaultValue={nextSeason} required />
            <Field label="Titre (optionnel)" name="title" maxLength={200} />
            <ErrorText error={error} />
            <button className="btn-primary w-full">Créer la saison</button>
          </form>
        </Sheet>
      )}
      {sheet?.type === "episode" && (
        <Sheet title={`Nouvel épisode — saison ${sheet.season.number}`} onClose={() => setSheet(null)}>
          <form className="space-y-3" onSubmit={async (e: FormEvent<HTMLFormElement>) => {
            e.preventDefault();
            const f = new FormData(e.currentTarget);
            const ok = await run(() => api.post(`/api/seasons/${sheet.season.id}/episodes`, {
              number: Number(f.get("number")), title: String(f.get("title")).trim(), synopsis: formText(f, "synopsis"),
            }));
            if (ok) setSheet(null);
          }}>
            <Field label="Numéro" name="number" type="number" defaultValue={(sheet.season.episodes.at(-1)?.number ?? 0) + 1} required />
            <Field label="Titre" name="title" required maxLength={200} />
            <Area label="Synopsis (optionnel)" name="synopsis" maxLength={8000} />
            <ErrorText error={error} />
            <button className="btn-primary w-full">Créer l'épisode</button>
          </form>
        </Sheet>
      )}
    </>
  );
}
