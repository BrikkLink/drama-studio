/** Phase 4.7 — entrée « Storyboard » : accès direct aux épisodes de chaque série (plans, continuité, export). */
import { Empty } from "../components/ui";
import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router";
import { Clapperboard } from "lucide-react";
import { api } from "../lib/api";

interface ProjectDetail { project: { id: string; name: string }; seasons: Array<{ id: string; number: number; episodes: Array<{ id: string; number: number; title: string }> }> }

export function StoryboardPage() {
  const { data, isLoading } = useQuery({ queryKey: ["projects"], queryFn: () => api.get<{ items: Array<{ id: string; name: string }> }>("/api/projects") });
  return (
    <>
      <h1 className="mb-1 flex items-center gap-2 text-2xl font-bold"><Clapperboard size={26} />Storyboard</h1>
      <p className="mb-4 text-muted">Choisis un épisode : ses scènes, leurs plans, la continuité et l'export JSON. La bible artistique se règle sur la page de la série.</p>
      {isLoading && <p className="text-muted">Chargement…</p>}
      {data?.items.length === 0 && <Empty icon={Clapperboard} title="Pas encore de série" text="Crée d'abord une série dans Projets, puis découpe ses épisodes en séquences, scènes et plans." />}
      <div className="space-y-4">{data?.items.map((p) => <ProjectEpisodes key={p.id} id={p.id} />)}</div>
    </>
  );
}

function ProjectEpisodes({ id }: { id: string }) {
  const { data } = useQuery({ queryKey: ["project", id], queryFn: () => api.get<ProjectDetail>(`/api/projects/${id}`) });
  if (!data) return null;
  const episodes = data.seasons.flatMap((s) => s.episodes.map((e) => ({ ...e, season: s.number })));
  return (
    <section className="card space-y-2">
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-lg font-semibold">{data.project.name}</h2>
        <Link to={`/projects/${id}`} className="btn-ghost min-h-11 text-sm">Bible et saisons</Link>
      </div>
      {episodes.length === 0 && <p className="text-muted">Aucun épisode.</p>}
      <ul className="space-y-2">
        {episodes.map((e) => (
          <li key={e.id}><Link to={`/episodes/${e.id}`} className="block min-h-12 rounded-xl border border-line p-3 hover:bg-ink">S{e.season}E{e.number} · {e.title}</Link></li>
        ))}
      </ul>
    </section>
  );
}
