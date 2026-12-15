import { useLayoutEffect, useRef } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router";
import gsap from "gsap";
import {
  ArrowRight, Clapperboard, Film, FolderPlus, Image as ImageIcon, Layers, Music, Sparkles, Upload, UserPlus, Users, Video, Workflow,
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

const reduced = () => typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
const fineHover = () => typeof window !== "undefined" && window.matchMedia("(hover: hover) and (pointer: fine)").matches;

/** Nombre qui compte jusqu'à sa valeur (une fois, à l'arrivée). */
function CountUp({ value }: { value: number }) {
  const ref = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (reduced() || value === 0) { el.textContent = String(value); return; }
    const o = { v: 0 };
    const t = gsap.to(o, { v: value, duration: 1.1, ease: "power3.out", onUpdate: () => { el.textContent = String(Math.round(o.v)); } });
    return () => { t.kill(); };
  }, [value]);
  return <span ref={ref}>{value}</span>;
}

/** Légère inclinaison 3D au survol (souris uniquement, jamais au doigt). */
function useTilt<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || reduced() || !fineHover()) return;
    const move = (e: PointerEvent) => {
      const r = el.getBoundingClientRect();
      const x = (e.clientX - r.left) / r.width - 0.5, y = (e.clientY - r.top) / r.height - 0.5;
      gsap.to(el, { rotateY: x * 6, rotateX: -y * 6, transformPerspective: 900, duration: 0.4, ease: "power2.out" });
      el.style.setProperty("--mx", `${(x + 0.5) * 100}%`); el.style.setProperty("--my", `${(y + 0.5) * 100}%`);
    };
    const leave = () => gsap.to(el, { rotateY: 0, rotateX: 0, duration: 0.6, ease: "power3.out" });
    el.addEventListener("pointermove", move); el.addEventListener("pointerleave", leave);
    return () => { el.removeEventListener("pointermove", move); el.removeEventListener("pointerleave", leave); };
  }, []);
  return ref;
}

function Hero({ name, project, episodes }: { name: string; project: Project | null; episodes: number }) {
  const ref = useTilt<HTMLDivElement>();
  return (
    <div ref={ref} data-reveal className="group/hero relative mb-5 overflow-hidden rounded-[2rem] border border-line-2 p-6 md:p-8"
      style={{ background: "linear-gradient(160deg,#1d1714 0%,#120e10 55%,#0c0b10 100%)", boxShadow: "0 40px 80px -40px rgb(226 99 42 / 0.45), inset 0 1px 0 rgb(255 255 255 / 0.08)" }}>
      {/* Aurore animée : deux halos qui dérivent lentement */}
      <div aria-hidden className="pointer-events-none absolute -right-24 -top-28 h-80 w-80 animate-aurora rounded-full opacity-70 blur-3xl"
        style={{ background: "radial-gradient(circle, #e2632a 0%, transparent 65%)" }} />
      <div aria-hidden className="pointer-events-none absolute -bottom-32 -left-16 h-72 w-72 animate-aurora rounded-full opacity-40 blur-3xl [animation-delay:-9s]"
        style={{ background: "radial-gradient(circle, #ead7b0 0%, transparent 65%)" }} />
      <div aria-hidden className="pointer-events-none absolute inset-0 opacity-0 transition-opacity duration-300 group-hover/hero:opacity-100"
        style={{ background: "radial-gradient(500px circle at var(--mx,50%) var(--my,50%), rgb(255 255 255 / 0.06), transparent 40%)" }} />
      {/* Pellicule décorative */}
      <div aria-hidden className="pointer-events-none absolute inset-x-0 top-0 h-3 opacity-25"
        style={{ background: "repeating-linear-gradient(90deg, #fff 0 10px, transparent 10px 22px)", maskImage: "linear-gradient(90deg, transparent, #000 20%, #000 80%, transparent)" }} />

      <div className="relative">
        <p className="eyebrow mb-2 flex items-center gap-2"><Sparkles size={14} /> Ton studio en un coup d'œil</p>
        <h1 className="display text-shine text-[2.6rem] font-semibold leading-[1] md:text-[3.4rem]">Salut {name}</h1>
        {project ? (
          <>
            <p className="mt-5 text-sm text-muted">Série en cours</p>
            <p className="display mt-1 text-2xl font-semibold text-cream md:text-3xl">{project.name}</p>
            <p className="mt-1 text-sm text-muted">{episodes} épisode{episodes > 1 ? "s" : ""} dans le studio</p>
            <div className="mt-5 flex flex-wrap gap-3">
              <Link to={`/projects/${project.id}`} className="btn-primary px-5">Ouvrir la série <ArrowRight size={18} /></Link>
              <Link to="/storyboard" className="btn-ghost px-5">Storyboard</Link>
            </div>
          </>
        ) : (
          <>
            <p className="mt-4 max-w-md text-muted">Lance ta première série : crée un projet, ajoute tes personnages et tes décors, puis écris ton premier épisode.</p>
            <div className="mt-5"><Link to="/projects?new=1" className="btn-primary px-5">Créer ma première série <ArrowRight size={18} /></Link></div>
          </>
        )}
      </div>
    </div>
  );
}

function Action({ to, label, hint, icon: Icon }: { to: string; label: string; hint: string; icon: typeof Upload }) {
  const ref = useTilt<HTMLAnchorElement>();
  return (
    <Link ref={ref} to={to} data-reveal className="card group flex min-h-28 flex-col justify-between gap-3 transition-colors hover:border-brand-2/40">
      <span className="grid h-11 w-11 place-items-center rounded-2xl text-white transition group-hover:scale-105"
        style={{ background: "linear-gradient(135deg,#f2843f,#c24a1a)", boxShadow: "0 8px 20px -6px rgb(226 99 42 / 0.6)" }}>
        <Icon size={21} />
      </span>
      <span>
        <span className="block font-semibold">{label}</span>
        <span className="block text-xs text-muted">{hint}</span>
      </span>
    </Link>
  );
}

/** Indicateur de production : un point qui pulse quand quelque chose tourne vraiment. */
function Live({ label, value, to, icon: Icon }: { label: string; value: number; to: string; icon: typeof Upload }) {
  const active = value > 0;
  return (
    <Link to={to} data-reveal className={`card flex items-center gap-4 transition-colors hover:border-brand-2/40 ${active ? "border-brand-2/40" : ""}`}>
      <span className={`grid h-12 w-12 shrink-0 place-items-center rounded-2xl ${active ? "bg-brand/20 text-brand-2" : "bg-white/5 text-muted"}`}><Icon size={22} /></span>
      <span className="min-w-0 flex-1">
        <span className="block text-sm text-muted">{label}</span>
        <span className="flex items-center gap-2 text-2xl font-semibold"><CountUp value={value} />
          {active && <span className="h-2 w-2 animate-pulse-dot rounded-full bg-brand-2" aria-label="en cours" />}
        </span>
      </span>
    </Link>
  );
}

function Stat({ label, value, icon: Icon }: { label: string; value: number | string; icon: typeof Upload }) {
  return (
    <div data-reveal className="card flex h-full flex-col justify-between gap-2 p-4">
      <span className="flex items-center gap-2 text-sm text-muted"><Icon size={15} className="text-gold/80" />{label}</span>
      <span className="text-[1.75rem] font-semibold leading-none tracking-tight">{typeof value === "number" ? <CountUp value={value} /> : value}</span>
    </div>
  );
}

function Section({ title, link, children }: { title: string; link?: { to: string; label: string }; children: React.ReactNode }) {
  return (
    <section className="mb-7">
      <div className="mb-3 flex items-baseline justify-between gap-3">
        <h2 className="display text-xl font-semibold">{title}</h2>
        {link && <Link to={link.to} className="text-sm font-medium text-brand-2">{link.label}</Link>}
      </div>
      {children}
    </section>
  );
}

function Thumb({ a }: { a: AssetItem }) {
  const src = `/api/assets/${a.id}/versions/${a.latestVersion}/file`;
  const Icon = a.kind === "audio" ? Music : a.kind === "video" ? Video : ImageIcon;
  return (
    <Link to="/assets" data-reveal className="group relative block aspect-[4/5] overflow-hidden rounded-2xl border border-line bg-ink">
      {a.kind === "image"
        ? <img src={src} alt={a.name} loading="lazy" className="h-full w-full object-cover transition duration-500 group-hover:scale-105" />
        : a.kind === "video"
          ? <video src={src} muted playsInline preload="metadata" className="h-full w-full object-cover" />
          : <span className="grid h-full w-full place-items-center bg-gradient-to-br from-brand/25 to-transparent text-brand-2"><Icon size={30} /></span>}
      <span className="absolute inset-x-0 bottom-0 truncate bg-gradient-to-t from-black/85 to-transparent px-2.5 pb-2 pt-6 text-xs font-medium">{a.name}</span>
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
  const ready = !!data;

  // Entrée en cascade des blocs, une seule fois quand les données sont là.
  useLayoutEffect(() => {
    if (!ready || !root.current || reduced()) return;
    const ctx = gsap.context(() => {
      gsap.from("[data-reveal]", { y: 22, opacity: 0, duration: 0.7, ease: "power3.out", stagger: 0.045, clearProps: "opacity,transform" });
    }, root);
    return () => ctx.revert();
  }, [ready]);

  const latest = projects.data?.items[0] ?? null;
  const real = costs.data?.items.find((c) => c.nature === "real" && c.currency === "EUR");
  const recent = (assets.data?.items ?? []).slice(0, 6);

  return (
    <div ref={root}>
      <Hero name={user?.displayName ?? ""} project={latest} episodes={data?.episodes ?? 0} />

      <section className="mb-7 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Action to="/projects?new=1" label="Nouveau projet" hint="Une série, un film" icon={FolderPlus} />
        <Action to="/characters?new=1" label="Nouveau personnage" hint="Ta distribution" icon={UserPlus} />
        <Action to="/assets" label="Importer des médias" hint="Images, vidéos, sons" icon={Upload} />
        <Action to="/environments?new=1" label="Nouveau décor" hint="Lieux réutilisables" icon={Clapperboard} />
      </section>

      {error && <p role="alert" className="card mb-4 text-red-300">Impossible de charger le tableau de bord.</p>}

      {data && (
        <>
          <Section title="En production" link={{ to: "/production", label: "Production Room" }}>
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              <Live label="Productions en cours" value={data.productionsRunning} to="/production" icon={Workflow} />
              <Live label="Générations en attente" value={data.generationsPending} to="/production" icon={Sparkles} />
              <Live label="Traitements média en cours" value={data.mediaJobsActive} to="/production/media" icon={Film} />
            </div>
          </Section>

          <Section title="Ton studio">
            <div data-testid="stats" className="grid auto-rows-fr grid-cols-2 gap-3 md:grid-cols-4">
              <Stat label="Projets" value={data.projects} icon={Layers} />
              <Stat label="Personnages" value={data.characters} icon={Users} />
              <Stat label="Décors" value={data.environments} icon={Clapperboard} />
              <Stat label="Épisodes" value={data.episodes} icon={Film} />
              <Stat label="Scènes" value={data.scenes} icon={Clapperboard} />
              <Stat label="Ressources" value={data.assets} icon={ImageIcon} />
              <Stat label="Productions terminées" value={data.productionsCompleted} icon={Workflow} />
              <Stat label="Montages" value={data.timelines} icon={Film} />
            </div>
            <div data-reveal className="card mt-3 flex flex-wrap items-center justify-between gap-x-6 gap-y-2 text-sm">
              <span><span className="text-muted">Stockage utilisé</span> <b className="ml-1">{formatBytes(data.storageBytes)}</b></span>
              <span><span className="text-muted">Dépensé en générations réelles</span>{" "}
                <b className="ml-1">{real ? `${real.net.toLocaleString("fr-BE", { style: "currency", currency: "EUR" })}` : "…"}</b></span>
            </div>
          </Section>

          <div className="grid gap-x-6 lg:grid-cols-[1.4fr_1fr]">
            <Section title="Derniers médias" link={recent.length ? { to: "/assets", label: "Asset Vault" } : undefined}>
              {recent.length ? (
                <div className="grid grid-cols-3 gap-2.5">{recent.map((a) => <Thumb key={a.id} a={a} />)}</div>
              ) : (
                <Link to="/assets" data-reveal className="card flex items-center gap-4 border-dashed hover:border-brand-2/40">
                  <span className="grid h-12 w-12 place-items-center rounded-2xl bg-white/5 text-brand-2"><Upload size={22} /></span>
                  <span><b className="block">Importe tes premiers médias</b><span className="text-sm text-muted">Références, vidéos, sons : tout se range dans l'Asset Vault.</span></span>
                </Link>
              )}
            </Section>
            <Section title="Activité récente">
              <div data-reveal className="card p-2">
                {data.recentActivity.length ? (
                  <ul>
                    {data.recentActivity.slice(0, 7).map((a) => (
                      <li key={a.id} className="flex items-center gap-3 rounded-xl px-2.5 py-2 text-sm">
                        <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-brand-2/70" />
                        <span className="min-w-0 flex-1 truncate">{describe(a.action)}</span>
                        <time className="shrink-0 text-xs text-muted">{new Date(a.createdAt).toLocaleString("fr-BE", { dateStyle: "short", timeStyle: "short" })}</time>
                      </li>
                    ))}
                  </ul>
                ) : <p className="p-3 text-sm text-muted">Rien pour l'instant.</p>}
              </div>
            </Section>
          </div>
        </>
      )}
    </div>
  );
}
