import { useState, type FormEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate, useSearchParams } from "react-router";
import { Plus, Search, UserRound } from "lucide-react";
import { api, errorMessage, fileUrl } from "../lib/api";
import { PageHeader } from "../components/PageHeader";
import { Empty, ErrorText, Sheet } from "../components/ui";

interface CharacterItem {
  id: string; name: string; nickname: string | null; projectCount: number;
  portrait: { assetId: string; version: number } | null;
}

export function CharactersPage() {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const [q, setQ] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const creating = params.get("new") === "1";
  const { data, isLoading } = useQuery({
    queryKey: ["characters", q.trim()],
    queryFn: () => api.get<{ items: CharacterItem[] }>(`/api/characters${q.trim() ? `?q=${encodeURIComponent(q.trim())}` : ""}`),
  });

  async function create(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const f = new FormData(e.currentTarget);
    try {
      const res = await api.post<{ character: { id: string } }>("/api/characters", {
        name: String(f.get("name")), nickname: String(f.get("nickname") ?? "").trim() || null,
      });
      void qc.invalidateQueries({ queryKey: ["characters"] });
      void qc.invalidateQueries({ queryKey: ["dashboard"] });
      navigate(`/characters/${res.character.id}`);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <PageHeader title="Personnages" subtitle="Ta distribution, réutilisable partout"
        action={<button className="btn-primary" onClick={() => setParams({ new: "1" })}><Plus size={20} />Nouveau</button>} />

      <label className="relative mb-4 block">
        <Search size={20} className="pointer-events-none absolute left-4 top-1/2 -translate-y-1/2 text-muted" />
        <input className="input pl-12" placeholder="Rechercher un personnage" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Rechercher" />
      </label>

      {isLoading ? <p className="text-muted">Chargement…</p> : data?.items.length ? (
        <ul className="grid auto-rows-fr grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
          {data.items.map((c) => (
            <li key={c.id}>
              <Link to={`/characters/${c.id}`} className="group relative block aspect-[3/4] h-full overflow-hidden rounded-[var(--radius-card)] border border-line bg-ink transition hover:border-brand-2/40">
                {c.portrait
                  ? <img src={fileUrl(c.portrait.assetId, c.portrait.version)} alt={c.name} loading="lazy" className="absolute inset-0 h-full w-full object-cover transition duration-500 group-hover:scale-105" />
                  : <span aria-hidden className="absolute inset-0 grid place-items-center"
                      style={{ background: `radial-gradient(120% 80% at 50% 0%, hsl(${(c.name.charCodeAt(0) * 37) % 360} 45% 30% / 0.55), transparent 70%), linear-gradient(180deg,#1a1513,#0b0a0c)` }}>
                      <span className="display text-7xl font-semibold text-cream/80">{c.name.slice(0, 1).toUpperCase()}</span>
                    </span>}
                <span className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/90 via-black/50 to-transparent px-3 pb-3 pt-12">
                  <span className="display block truncate text-lg font-semibold">{c.name}</span>
                  <span className="block truncate text-xs text-cream/70">
                    {c.nickname ? `« ${c.nickname} » · ` : ""}{c.projectCount} projet{c.projectCount > 1 ? "s" : ""}
                  </span>
                </span>
              </Link>
            </li>
          ))}
        </ul>
      ) : (q ? <p className="card text-muted">Aucun résultat.</p> : <Empty icon={UserRound} title="Ta distribution commence ici" text="Crée ton premier personnage : son visage, ses tenues et sa voix resteront les mêmes dans toutes tes séries."
          action={<button className="btn-primary px-6" onClick={() => setParams({ new: "1" })}><UserRound size={18} />Créer mon premier personnage</button>} />)}

      {creating && (
        <Sheet title="Nouveau personnage" onClose={() => setParams({})}>
          <form onSubmit={create} className="space-y-3">
            <div>
              <label className="label" htmlFor="name">Nom</label>
              <input className="input" id="name" name="name" required maxLength={120} autoFocus />
            </div>
            <div>
              <label className="label" htmlFor="nickname">Surnom (optionnel)</label>
              <input className="input" id="nickname" name="nickname" maxLength={120} />
            </div>
            <ErrorText error={error} />
            <button className="btn-primary w-full" disabled={busy}>Créer et compléter la fiche</button>
          </form>
        </Sheet>
      )}
    </>
  );
}
