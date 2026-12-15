import { useLayoutEffect, useRef } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router";
import gsap from "gsap";
import {
  ArrowRight, ArrowUpRight, Clapperboard, Film, FolderPlus, Image as ImageIcon, Music, Sparkles, Upload, UserPlus, Video, Workflow,
} from "lucide-react";
import type { CostSummary, DashboardStats, MediaKind } from "@drama/shared";
import { api, formatBytes } from "../lib/api";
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


const DOMAINS: Record<string, string> = {
  shot: "Plan", scene: "Scène", sequence: "Séquence", episode: "Épisode", timeline: "Montage", production: "Production",
  generation: "Génération", art_direction: "Bible artistique", asset: "Média", budget: "Budget", credential: "Clé fournisseur",
  lipsync: "Lip sync", performance: "Performance", media: "Traitement média", coherence: "Profil de cohérence", cost: "Coût",
  character: "Personnage", environment: "Décor", project: "Projet",
};
const VERBS: Array<[RegExp, string]> = [
  [/create|add|saved|new_version|version_create|from_production/, "ajout"], [/update|replaced|sample/, "modification"],
  [/archive|remove|revoked/, "retrait"], [/validate/, "validation"], [/reject/, "rejet"], [/reorder/, "nouvel ordre"],
  [/lock$/, "verrouillage"], [/unlock/, "déverrouillage"], [/duplicate/, "duplication"], [/cancel/, "annulation"],
  [/retry/, "relance"], [/export/, "export"], [/current/, "version active changée"], [/refund/, "remboursement"],
  [/resolve/, "résultat inconnu tranché"],
];
/** Libellé lisible d'une action du journal, même pour celles qui n'ont pas de traduction dédiée. */
function describe(action: string) {
  if (ACTION_LABELS[action]) return ACTION_LABELS[action];
  const [dom, rest = ""] = action.split(".");
  const d = DOMAINS[dom ?? ""];
  const v = VERBS.find(([r]) => r.test(rest))?.[1];
  return d ? (v ? `${d} · ${v}` : d) : "Action dans le studio";
}

interface Project { id: string; name: string; description: string | null; createdAt: string }
interface AssetItem { id: string; name: string; kind: MediaKind; latestVersion: number }

const reduced = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;
const hue = (s: string) => [...s].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 360, 17);

function CountUp({ value }: { value: number }) {
  const ref = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (reduced() || value === 0) { el.textContent = String(value); return; }
    const o = { v: 0 };
    const t = gsap.to(o, { v: value, duration: 1.3, ease: "expo.out", delay: 0.2, onUpdate: () => { el.textContent = String(Math.round(o.v)); } });
    return () => { t.kill(); };
  }, [value]);
  return <span ref={ref} className="tabular-nums">{value}</span>;
}

function greeting() {
  const h = new Date().getHours();
  return h < 5 ? "Bonne nuit" : h < 12 ? "Bonjour" : h < 18 ? "Bon après-midi" : "Bonsoir";
}

/* ---------- Affiche ---------- */
function Hero({ name, project, episodes }: { name: string; project: Project | null; episodes: number }) {
  const today = new Date().toLocaleDateString("fr-BE", { weekday: "long", day: "numeric", month: "long" });
  const h = project ? hue(project.name) : 22;
  return (
    <section data-reveal className="card relative mb-4 overflow-hidden p-0 md:mb-5">
      {/* Fond de l'affiche : lumière de plateau, propre à la série */}
      <div aria-hidden className="absolute inset-0"
        style={{ background: `radial-gradient(90% 70% at 85% 0%, hsl(${h} 90% 55% / 0.38), transparent 60%), radial-gradient(70% 60% at 0% 100%, hsl(${(h + 200) % 360} 60% 45% / 0.22), transparent 60%)` }} />
      <div aria-hidden className="absolute inset-x-0 top-[13px] h-px bg-gradient-to-r from-transparent via-white/25 to-transparent" />
      <div aria-hidden className="absolute inset-x-6 top-0 flex justify-between opacity-30">
        {Array.from({ length: 14 }, (_, i) => <span key={i} className="mt-[3px] h-[5px] w-3 rounded-[2px] bg-white" />)}
      </div>

      <div className="relative p-6 pt-9 md:p-9 md:pt-11">
        <p className="eyebrow mb-3 flex items-center gap-2"><span className="h-1.5 w-1.5 animate-pulse-dot rounded-full bg-brand-2" />{today}</p>
        <h1 className="text-[3.1rem] leading-[0.92] md:text-[4.6rem]">
          <span className="sr-only">Salut {name}</span>
          <span aria-hidden className="text-cream/90">{greeting()},</span><br aria-hidden />
          <span aria-hidden className="text-shine italic">{name}.</span>
        </h1>

        {project ? (
          <div className="mt-7 flex flex-col gap-5 md:flex-row md:items-end md:justify-between">
            <div>
              <p className="text-[13px] uppercase tracking-[0.16em] text-muted">Série en cours</p>
              <p className="display mt-1.5 text-[2.2rem] text-cream md:text-5xl">{project.name}</p>
              <p className="mt-1 text-sm text-muted">{episodes} épisode{episodes > 1 ? "s" : ""} · reprends là où tu t'es arrêté</p>
            </div>
            <div className="flex gap-2.5">
              <Link to={`/projects/${project.id}`} className="btn-primary flex-1 whitespace-nowrap md:flex-none">Ouvrir la série <ArrowRight size={18} /></Link>
              <Link to="/storyboard" className="btn-ghost shrink-0 whitespace-nowrap px-4">Storyboard</Link>
            </div>
          </div>
        ) : (
          <div className="mt-6">
            <p className="max-w-md text-[15px] leading-relaxed text-cream/75">Ton plateau est prêt. Crée ta première série, ajoute ta distribution et tes décors, puis écris le premier épisode.</p>
            <Link to="/projects?new=1" className="btn-primary mt-5">Créer ma première série <ArrowRight size={18} /></Link>
          </div>
        )}
      </div>
    </section>
  );
}

/* ---------- En production : un seul bloc, le plus lisible après l'affiche ---------- */
function Production({ d }: { d: DashboardStats }) {
  const items = [
    { label: "Productions en cours", value: d.productionsRunning, to: "/production", icon: Workflow },
    { label: "Générations en attente", value: d.generationsPending, to: "/production", icon: Sparkles },
    { label: "Traitements média en cours", value: d.mediaJobsActive, to: "/production/media", icon: Film },
  ];
  const live = items.reduce((n, i) => n + i.value, 0);
  return (
    <section data-reveal className="card mb-4 p-5 md:mb-5">
      <div className="mb-4 flex items-center justify-between gap-3">
        <div>
          <h2 className="text-[1.75rem] leading-none">En production</h2>
          <p className="mt-1.5 flex items-center gap-2 text-sm text-muted">
            <span className={`h-2 w-2 rounded-full ${live ? "animate-pulse-dot bg-brand-2" : "bg-white/25"}`} />
            {live ? `${live} tâche${live > 1 ? "s" : ""} en cours sur ton serveur` : "Le plateau est calme"}
          </p>
        </div>
        <Link to="/production" aria-label="Production Room" className="btn-ghost min-h-10 shrink-0 px-3.5 text-sm">Voir <ArrowUpRight size={16} /></Link>
      </div>
      <div className="grid gap-2 sm:grid-cols-3">
        {items.map((i) => (
          <Link key={i.label} to={i.to} className="card card-hover flex items-center gap-3.5 p-3.5">
            <span className={`relative z-10 grid h-11 w-11 shrink-0 place-items-center rounded-2xl ${i.value ? "bg-brand/25 text-brand-2" : "bg-white/[0.06] text-muted"}`}><i.icon size={20} strokeWidth={1.7} /></span>
            <span className="relative z-10 min-w-0">
              <span className="block truncate text-[13px] text-muted">{i.label}</span>
              <span className="block text-[1.65rem] font-medium leading-tight"><CountUp value={i.value} /></span>
            </span>
          </Link>
        ))}
      </div>
    </section>
  );
}

/* ---------- Actions rapides : chacune sa teinte ---------- */
const ACTIONS = [
  { to: "/projects?new=1", label: "Nouveau projet", hint: "Une série, un film", icon: FolderPlus, tint: "255 106 43" },
  { to: "/characters?new=1", label: "Nouveau personnage", hint: "Ta distribution", icon: UserPlus, tint: "241 190 120" },
  { to: "/assets", label: "Importer des médias", hint: "Images, vidéos, sons", icon: Upload, tint: "130 140 255" },
  { to: "/environments?new=1", label: "Nouveau décor", hint: "Lieux réutilisables", icon: Clapperboard, tint: "95 210 170" },
];
function Actions() {
  return (
    <section className="mb-7 grid grid-cols-2 gap-3 lg:grid-cols-4">
      {ACTIONS.map((a) => (
        <Link key={a.to} to={a.to} data-reveal className="card card-hover group flex min-h-[8.5rem] flex-col justify-between overflow-hidden p-4">
          <span aria-hidden className="absolute -right-8 -top-10 h-32 w-32 rounded-full opacity-60 blur-2xl transition-opacity duration-500 group-hover:opacity-100"
            style={{ background: `radial-gradient(circle, rgb(${a.tint} / 0.45), transparent 70%)` }} />
          <span className="relative z-10 flex items-start justify-between">
            <span className="grid h-11 w-11 place-items-center rounded-2xl border border-white/10"
              style={{ background: `linear-gradient(160deg, rgb(${a.tint} / 0.4), rgb(${a.tint} / 0.08))`, color: `rgb(${a.tint})` }}>
              <a.icon size={21} strokeWidth={1.8} />
            </span>
            <ArrowUpRight size={18} className="text-muted opacity-0 transition-all duration-300 group-hover:-translate-y-0.5 group-hover:translate-x-0.5 group-hover:opacity-100" />
          </span>
          <span className="relative z-10">
            <span className="block text-[15px] font-medium leading-tight">{a.label}</span>
            <span className="mt-0.5 block text-xs text-muted">{a.hint}</span>
          </span>
        </Link>
      ))}
    </section>
  );
}

/* ---------- Chiffres du studio : poids visuel volontairement plus faible ---------- */
function Studio({ d, spent }: { d: DashboardStats; spent: string }) {
  const stats = [
    ["Projets", d.projects], ["Personnages", d.characters], ["Décors", d.environments], ["Épisodes", d.episodes],
    ["Scènes", d.scenes], ["Ressources", d.assets], ["Productions terminées", d.productionsCompleted], ["Montages", d.timelines],
  ] as const;
  return (
    <section className="mb-7">
      <h2 className="mb-3 text-[1.75rem] leading-none">Ton studio</h2>
      <div data-reveal className="card p-0">
        <div className="overflow-hidden rounded-t-[var(--radius-card)]">
          <div data-testid="stats" className="-mb-px -mr-px grid grid-cols-2 md:grid-cols-4">
            {stats.map(([label, v]) => (
              <div key={label} data-stat className="relative z-10 flex flex-col justify-between gap-1 border-b border-r border-white/[0.06] p-4">
                <span className="text-[13px] leading-tight text-muted">{label}</span>
                <span className="text-[1.9rem] font-light leading-none tracking-tight text-cream"><CountUp value={v} /></span>
              </div>
            ))}
          </div>
        </div>
        <div className="relative z-10 flex flex-wrap items-center justify-between gap-x-6 gap-y-1.5 px-4 py-3 text-sm">
          <span className="text-muted">Stockage utilisé <b className="ml-1 font-medium text-cream">{formatBytes(d.storageBytes)}</b></span>
          <span className="text-muted">Dépensé en générations réelles <b className="ml-1 font-medium text-cream">{spent}</b></span>
        </div>
      </div>
    </section>
  );
}

function Thumb({ a }: { a: AssetItem }) {
  const src = `/api/assets/${a.id}/versions/${a.latestVersion}/file`;
  const Icon = a.kind === "audio" ? Music : a.kind === "video" ? Video : ImageIcon;
  return (
    <Link to="/assets" data-reveal className="group relative block aspect-[4/5] overflow-hidden rounded-[1.25rem] border border-white/10 bg-ink shadow-[0_20px_40px_-24px_rgb(0_0_0/0.9)]">
      {a.kind === "image"
        ? <img src={src} alt={a.name} loading="lazy" className="h-full w-full object-cover transition duration-700 ease-out group-hover:scale-110" />
        : a.kind === "video"
          ? <video src={src} muted playsInline preload="metadata" className="h-full w-full object-cover transition duration-700 group-hover:scale-110" />
          : <span className="grid h-full w-full place-items-center text-brand-2" style={{ background: "radial-gradient(80% 60% at 50% 30%, rgb(255 106 43 / 0.3), transparent 70%), #0c0a0e" }}><Icon size={30} strokeWidth={1.6} /></span>}
      <span className="absolute inset-x-0 bottom-0 truncate bg-gradient-to-t from-black/90 to-transparent px-2.5 pb-2 pt-8 text-xs font-medium">{a.name}</span>
    </Link>
  );
}

export function DashboardPage() {
  const { data: user } = useSession();
  const { data, error } = useQuery({ queryKey: ["dashboard"], queryFn: () => api.get<DashboardStats>("/api/dashboard") });
  const projects = useQuery({ queryKey: ["projects"], queryFn: () => api.get<{ items: Project[] }>("/api/projects") });
  const assets = useQuery({ queryKey: ["assets", "dashboard"], queryFn: () => api.get<{ items: AssetItem[] }>("/api/assets") });
  const costs = useQuery({ queryKey: ["costs", "summary"], queryFn: () => api.get<{ items: CostSummary[] }>("/api/costs/summary") });
  const root = useRef<HTMLDivElement>(null);
  const ready = !!data && !projects.isLoading;

  useLayoutEffect(() => {
    if (!ready || !root.current || reduced()) return;
    const ctx = gsap.context(() => {
      gsap.from("[data-reveal]", { y: 28, opacity: 0, scale: 0.985, duration: 0.9, ease: "expo.out", stagger: 0.055, clearProps: "opacity,transform" });
    }, root);
    return () => ctx.revert();
  }, [ready]);

  const real = costs.data?.items.find((c) => c.nature === "real" && c.currency === "EUR");
  const spent = real ? real.net.toLocaleString("fr-BE", { style: "currency", currency: "EUR" }) : "…";
  const recent = (assets.data?.items ?? []).slice(0, 6);

  return (
    <div ref={root}>
      <Hero name={user?.displayName ?? ""} project={projects.data?.items[0] ?? null} episodes={data?.episodes ?? 0} />
      {error && <p role="alert" className="card mb-4 text-red-300">Impossible de charger le tableau de bord.</p>}
      {data && <Production d={data} />}
      <Actions />
      {data && (
        <>
          <Studio d={data} spent={spent} />
          <div className="grid gap-x-6 lg:grid-cols-[1.4fr_1fr]">
            <section className="mb-7">
              <div className="mb-3 flex items-baseline justify-between">
                <h2 className="text-[1.75rem] leading-none">Derniers médias</h2>
                {recent.length > 0 && <Link to="/assets" className="text-sm font-medium text-brand-2">Asset Vault</Link>}
              </div>
              {recent.length ? (
                <div className="grid grid-cols-3 gap-2.5">{recent.map((a) => <Thumb key={a.id} a={a} />)}</div>
              ) : (
                <Link to="/assets" data-reveal className="card card-hover flex items-center gap-4">
                  <span className="relative z-10 grid h-12 w-12 shrink-0 place-items-center rounded-2xl bg-white/[0.06] text-brand-2"><Upload size={22} /></span>
                  <span className="relative z-10"><b className="block font-medium">Importe tes premiers médias</b><span className="text-sm text-muted">Références, vidéos et sons, rangés dans l'Asset Vault.</span></span>
                </Link>
              )}
            </section>
            <section className="mb-7">
              <h2 className="mb-3 text-[1.75rem] leading-none">Activité récente</h2>
              <div data-reveal className="card p-2">
                {data.recentActivity.length ? (
                  <ol className="relative z-10">
                    {data.recentActivity.slice(0, 7).map((a, i) => (
                      <li key={a.id} className="relative flex items-center gap-3 rounded-xl px-2.5 py-2.5 text-sm">
                        <span className="relative flex h-full w-3 justify-center">
                          <span className={`h-2 w-2 rounded-full ${i === 0 ? "bg-brand-2 shadow-[0_0_10px_#ff6a2b]" : "bg-white/25"}`} />
                        </span>
                        <span className="min-w-0 flex-1 truncate">{describe(a.action)}</span>
                        <time className="shrink-0 text-xs tabular-nums text-muted">{new Date(a.createdAt).toLocaleString("fr-BE", { dateStyle: "short", timeStyle: "short" })}</time>
                      </li>
                    ))}
                  </ol>
                ) : <p className="relative z-10 p-3 text-sm text-muted">Rien pour l'instant.</p>}
              </div>
            </section>
          </div>
        </>
      )}
    </div>
  );
}
