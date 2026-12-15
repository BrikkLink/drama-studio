import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router";
import { Clapperboard, FolderPlus, Upload, UserPlus, Workflow } from "lucide-react";
import type { DashboardStats } from "@drama/shared";
import { api, formatBytes } from "../lib/api";
import { PageHeader } from "../components/PageHeader";
import { useSession } from "../lib/session";

const ACTION_LABELS: Record<string, string> = {
  "auth.register": "Compte créé",
  "auth.login": "Connexion",
  "auth.logout": "Déconnexion",
  "auth.login_failed": "Tentative de connexion échouée",
  "project.create": "Projet créé",
  "project.archive": "Projet archivé",
  "asset.import": "Média importé",
  "asset.archive": "Média archivé",
  "auth.passkey_added": "Empreinte ajoutée",
  "auth.passkey_removed": "Empreinte retirée",
  "auth.setup_code_rejected": "Code d'installation refusé",
  "character.create": "Personnage créé",
  "character.update": "Fiche personnage modifiée",
  "character.archive": "Personnage archivé",
  "character.restore": "Personnage restauré",
  "character.reference_create": "Référence visuelle ajoutée",
  "character.reference_version": "Nouvelle version de référence",
  "character.reference_validate": "Référence validée",
  "character.reference_reject": "Version rejetée",
  "character.reference_current": "Version de référence changée",
  "character.reference_archive": "Référence archivée",
  "character.outfit_create": "Tenue ajoutée",
  "character.expression_create": "Expression ajoutée",
  "character.voice_create": "Voix associée",
  "character.project_link": "Personnage ajouté à un projet",
  "character.project_unlink": "Personnage retiré d'un projet",
  "season.create": "Saison créée",
  "episode.create": "Épisode créé",
  "episode.cast_add": "Personnage ajouté à un épisode",
  "episode.cast_remove": "Personnage retiré d'un épisode",
  "environment.create": "Décor créé",
  "environment.update": "Décor modifié",
  "environment.archive": "Décor archivé",
  "environment.reference_create": "Référence de décor ajoutée",
  "environment.reference_version": "Nouvelle version de référence de décor",
  "environment.reference_validate": "Référence de décor validée",
  "environment.variant_create": "Variante ajoutée",
  "environment.angle_create": "Angle ajouté",
  "environment.prop_create": "Objet ajouté",
  "environment.project_link": "Décor ajouté à un projet",
  "sequence.create": "Séquence créée",
  "scene.create": "Scène créée",
  "scene.update": "Scène modifiée",
  "scene.character_add": "Personnage ajouté à une scène",
  "scene.reference_add": "Référence épinglée sur une scène",
  "episode.environment_add": "Décor ajouté à un épisode",
};

function Stat({ label, value }: { label: string; value: string | number }) {
  return (
    <div className="card flex h-full flex-col justify-between">
      <span className="text-sm text-muted">{label}</span>
      <span className="mt-2 text-3xl font-bold">{value}</span>
    </div>
  );
}

/** Indicateur pas encore branché : on l'affiche honnêtement, sans fausse valeur. */
function Pending({ label, phase }: { label: string; phase: number }) {
  return (
    <div className="card flex h-full flex-col justify-between opacity-70">
      <span className="text-sm text-muted">{label}</span>
      <span className="mt-2 text-sm">Disponible en phase {phase}</span>
    </div>
  );
}

function Action({ to, label, icon: Icon, phase }: { to: string; label: string; icon: typeof Upload; phase?: number }) {
  if (phase) {
    return (
      <div className="card flex min-h-24 flex-col items-center justify-center gap-2 text-center opacity-50" aria-disabled>
        <Icon size={24} />
        <span className="text-sm font-medium">{label}</span>
        <span className="text-xs text-muted">Phase {phase}</span>
      </div>
    );
  }
  return (
    <Link to={to} className="card flex min-h-24 flex-col items-center justify-center gap-2 text-center hover:border-brand">
      <Icon size={24} className="text-brand-2" />
      <span className="text-sm font-medium">{label}</span>
    </Link>
  );
}

export function DashboardPage() {
  const { data: user } = useSession();
  const { data, isLoading, error } = useQuery({ queryKey: ["dashboard"], queryFn: () => api.get<DashboardStats>("/api/dashboard") });

  return (
    <>
      <PageHeader title={`Salut ${user?.displayName ?? ""}`} subtitle="Ton studio en un coup d'œil" />

      <section className="mb-6 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Action to="/projects?new=1" label="Nouveau projet" icon={FolderPlus} />
        <Action to="/characters?new=1" label="Nouveau personnage" icon={UserPlus} />
        <Action to="/assets" label="Importer des médias" icon={Upload} />
        <Action to="/environments?new=1" label="Nouveau décor" icon={Clapperboard} />
      </section>

      {error && <p role="alert" className="card mb-4 text-red-300">Impossible de charger le tableau de bord.</p>}

      <section className="mb-6 grid auto-rows-fr grid-cols-2 gap-3 lg:grid-cols-5">
        <Stat label="Projets" value={isLoading ? "…" : (data?.projects ?? 0)} />
        <Stat label="Personnages" value={isLoading ? "…" : (data?.characters ?? 0)} />
        <Stat label="Décors" value={isLoading ? "…" : (data?.environments ?? 0)} />
        <Stat label="Épisodes" value={isLoading ? "…" : (data?.episodes ?? 0)} />
        <Stat label="Scènes" value={isLoading ? "…" : (data?.scenes ?? 0)} />
        <Stat label="Ressources" value={isLoading ? "…" : (data?.assets ?? 0)} />
        <Stat label="Stockage utilisé" value={isLoading ? "…" : formatBytes(data?.storageBytes ?? 0)} />
        <Stat label="Productions en cours" value={isLoading ? "…" : (data?.productionsRunning ?? 0)} />
        <Stat label="Productions terminées" value={isLoading ? "…" : (data?.productionsCompleted ?? 0)} />
        <Stat label="Générations en attente" value={isLoading ? "…" : (data?.generationsPending ?? 0)} />
        <Stat label="Traitements média en cours" value={isLoading ? "…" : (data?.mediaJobsActive ?? 0)} />
        <Stat label="Montages" value={isLoading ? "…" : (data?.timelines ?? 0)} />
        <Pending label="Productions et générations" phase={6} />
        <Pending label="Coûts (estimé / réel)" phase={4} />
        <div className="card flex h-full flex-col justify-between">
          <span className="text-sm text-muted">Worker média</span>
          <span className="mt-2 flex items-center gap-2 text-sm"><Workflow size={16} /> Non installé (phase 5)</span>
        </div>
      </section>

      <section className="grid gap-3 lg:grid-cols-2">
        <div className="card">
          <h2 className="mb-3 font-semibold">Derniers médias</h2>
          {data?.recentAssets.length ? (
            <ul className="space-y-2">
              {data.recentAssets.map((a) => (
                <li key={a.id} className="flex justify-between gap-2 text-sm">
                  <span className="truncate">{a.name}</span>
                  <span className="shrink-0 text-muted">{a.kind}</span>
                </li>
              ))}
            </ul>
          ) : <p className="text-sm text-muted">Aucun média pour l'instant.</p>}
        </div>
        <div className="card">
          <h2 className="mb-3 font-semibold">Activité récente</h2>
          {data?.recentActivity.length ? (
            <ul className="space-y-2">
              {data.recentActivity.map((a) => (
                <li key={a.id} className="flex justify-between gap-2 text-sm">
                  <span>{ACTION_LABELS[a.action] ?? a.action}</span>
                  <time className="shrink-0 text-muted">{new Date(a.createdAt).toLocaleString("fr-BE", { dateStyle: "short", timeStyle: "short" })}</time>
                </li>
              ))}
            </ul>
          ) : <p className="text-sm text-muted">Rien pour l'instant.</p>}
        </div>
      </section>
    </>
  );
}
