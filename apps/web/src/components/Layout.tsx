import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Link, NavLink, Outlet, useLocation } from "react-router";
import { Clapperboard, FolderPlus, MoreHorizontal, Plus, Upload, UserPlus, X } from "lucide-react";
import gsap from "gsap";
import { SECTIONS, type Section } from "../lib/sections";

const reduced = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

function Logo() {
  return (
    <Link to="/" className="flex items-center gap-3 px-2">
      <span className="relative grid h-10 w-10 place-items-center rounded-[14px] text-white"
        style={{ background: "linear-gradient(160deg,#ff9a5c,#ff6a2b 45%,#b8340f)", boxShadow: "var(--shadow-glow), inset 0 1px 0 rgb(255 255 255 / 0.4)" }}>
        <span className="display text-2xl italic leading-none">D</span>
      </span>
      <span className="leading-none">
        <span className="display block text-[1.45rem]">Drama <span className="italic text-brand-2">Studio</span></span>
        <span className="mt-1 block text-[11px] uppercase tracking-[0.18em] text-muted">Production IA</span>
      </span>
    </Link>
  );
}

function SideItem({ s }: { s: Section }) {
  return (
    <NavLink to={s.path} end={s.path === "/"}
      className={({ isActive }) => `group relative flex min-h-11 items-center gap-3 rounded-2xl px-3 text-[15px] font-medium transition-colors ${
        isActive ? "text-cream" : "text-muted hover:text-cream"}`}>
      {({ isActive }) => (
        <>
          {isActive && <span className="absolute inset-0 rounded-2xl border border-white/10 bg-gradient-to-r from-brand/20 to-white/[0.03]" />}
          {isActive && <span className="absolute inset-y-2.5 -left-1 w-1 rounded-full bg-brand-2" style={{ boxShadow: "0 0 14px 2px #ff6a2b" }} />}
          <span className={`relative transition-transform group-hover:scale-110 ${isActive ? "text-brand-2" : ""}`}><s.icon size={20} strokeWidth={1.7} /></span>
          <span className="relative flex-1">{s.label}</span>
        </>
      )}
    </NavLink>
  );
}

const QUICK = [
  { to: "/projects?new=1", label: "Nouveau projet", hint: "Une série, un film", icon: FolderPlus },
  { to: "/characters?new=1", label: "Nouveau personnage", hint: "Ta distribution", icon: UserPlus },
  { to: "/environments?new=1", label: "Nouveau décor", hint: "Lieux réutilisables", icon: Clapperboard },
  { to: "/assets", label: "Importer des médias", hint: "Images, vidéos, sons", icon: Upload },
];

/** Tiroir du bas en verre, avec entrée animée de ses tuiles. */
function Drawer({ title, onClose, children }: { title: string; onClose: () => void; children: React.ReactNode }) {
  const panel = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (!panel.current || reduced()) return;
    const ctx = gsap.context(() => {
      gsap.from(panel.current, { yPercent: 18, opacity: 0, duration: 0.5, ease: "expo.out" });
      gsap.from("[data-tile]", { y: 16, opacity: 0, duration: 0.5, ease: "expo.out", stagger: 0.03, delay: 0.05 });
    }, panel);
    return () => ctx.revert();
  }, []);
  return (
    <div className="fixed inset-0 z-30 bg-black/55 backdrop-blur-[3px] md:hidden" onClick={onClose}>
      <div ref={panel} className="glass absolute inset-x-2 bottom-2 max-h-[84dvh] overflow-y-auto rounded-[2rem] rounded-t-3xl p-4 pb-[max(1rem,env(safe-area-inset-bottom))]"
        onClick={(e) => e.stopPropagation()}>
        <div className="mx-auto mb-3 h-1.5 w-11 rounded-full bg-white/20" />
        <div className="mb-4 flex items-center justify-between px-1">
          <span className="display text-[1.9rem]">{title}</span>
          <button aria-label="Fermer" className="btn-ghost min-h-11 px-3" onClick={onClose}><X size={20} /></button>
        </div>
        {children}
      </div>
    </div>
  );
}

function Tile({ to, label, hint, Icon, onClick, active }: { to: string; label: string; hint: string; Icon: (p: { size?: number; strokeWidth?: number }) => React.ReactNode; onClick: () => void; active?: boolean }) {
  return (
    <Link data-tile to={to} onClick={onClick}
      className={`card card-hover flex min-h-[6.5rem] flex-col justify-between gap-3 p-3.5 ${active ? "bg-brand/15" : ""}`}>
      <span className={`relative z-10 grid h-10 w-10 place-items-center rounded-xl ${active ? "bg-brand/25 text-brand-2" : "bg-white/[0.06] text-cream"}`}><Icon size={20} strokeWidth={1.7} /></span>
      <span className="relative z-10">
        <span className="block text-[15px] font-medium leading-tight">{label}</span>
        <span className="block text-xs text-muted">{hint}</span>
      </span>
    </Link>
  );
}

/** Barre du bas : îlot de verre, indicateur qui glisse sous la section active, bouton « Créer » central. */
function BottomBar({ onMore, onCreate }: { onMore: () => void; onCreate: () => void }) {
  const primary = SECTIONS.filter((s) => s.primary);
  const slots = [primary[0]!, primary[1]!, null, primary[2]!] as Array<Section | null>;
  const { pathname } = useLocation();
  const bar = useRef<HTMLElement>(null);
  const pill = useRef<HTMLSpanElement>(null);
  const activeIdx = slots.findIndex((s) => s && (s.path === "/" ? pathname === "/" : pathname.startsWith(s.path)));

  useLayoutEffect(() => {
    const el = bar.current?.querySelector<HTMLElement>(`[data-slot="${activeIdx}"]`);
    if (!pill.current) return;
    if (!el) { gsap.to(pill.current, { opacity: 0, duration: 0.2 }); return; }
    const x = el.offsetLeft + el.offsetWidth / 2 - 26;
    if (reduced()) gsap.set(pill.current, { x, opacity: 1 });
    else gsap.to(pill.current, { x, opacity: 1, duration: 0.55, ease: "expo.out" });
  }, [activeIdx]);

  return (
    <nav ref={bar} className="glass fixed inset-x-3 bottom-[max(0.75rem,env(safe-area-inset-bottom))] z-20 grid h-[4.5rem] grid-cols-5 items-center rounded-[1.75rem] px-1 md:hidden"
      style={{ boxShadow: "var(--shadow-glass), 0 20px 50px -12px rgb(0 0 0 / 0.95)" }}>
      <span ref={pill} aria-hidden className="pointer-events-none absolute left-0 top-2 h-9 w-[52px] rounded-full opacity-0"
        style={{ background: "radial-gradient(closest-side, rgb(255 106 43 / 0.45), rgb(255 106 43 / 0.12) 60%, transparent)", filter: "blur(2px)" }} />
      {slots.map((s, i) => s ? (
        <NavLink key={s.path} to={s.path} end={s.path === "/"} data-slot={i}
          className={({ isActive }) => `relative flex h-full flex-col items-center justify-center gap-1 text-[10.5px] font-medium transition-colors ${isActive ? "text-cream" : "text-muted"}`}>
          {({ isActive }) => (<><span className={`transition-transform duration-300 ${isActive ? "-translate-y-0.5 text-brand-2" : ""}`}><s.icon size={22} strokeWidth={1.7} /></span>{s.label}</>)}
        </NavLink>
      ) : (
        <span key="fab" className="flex justify-center">
          <button aria-label="Création rapide" onClick={onCreate}
            className="relative -mt-7 grid h-[3.6rem] w-[3.6rem] place-items-center rounded-[1.3rem] text-white transition-transform active:scale-90"
            style={{ background: "linear-gradient(160deg,#ff9a5c,#ff6a2b 45%,#c93c12)", boxShadow: "0 14px 30px -8px rgb(255 106 43 / 0.8), inset 0 1px 0 rgb(255 255 255 / 0.45), 0 0 0 5px rgb(5 4 7 / 0.9)" }}>
            <Plus size={28} strokeWidth={2.2} />
          </button>
        </span>
      ))}
      <button onClick={onMore} data-slot={4} className="flex h-full flex-col items-center justify-center gap-1 text-[10.5px] font-medium text-muted">
        <MoreHorizontal size={22} strokeWidth={1.7} />
        Plus
      </button>
    </nav>
  );
}

/** Transition douce à chaque changement de page. */
function useRouteFade() {
  const ref = useRef<HTMLElement>(null);
  const { pathname } = useLocation();
  useEffect(() => {
    if (!ref.current || reduced()) return;
    const t = gsap.fromTo(ref.current, { opacity: 0, y: 14, filter: "blur(6px)" }, { opacity: 1, y: 0, filter: "blur(0px)", duration: 0.55, ease: "expo.out", clearProps: "transform,filter" });
    return () => { t.kill(); };
  }, [pathname]);
  return ref;
}

export function Layout() {
  const [sheet, setSheet] = useState<null | "more" | "create">(null);
  const main = useRouteFade();
  const { pathname } = useLocation();
  const close = () => setSheet(null);

  return (
    <div className="min-h-dvh md:flex">
      <aside className="glass sticky top-3 m-3 hidden h-[calc(100dvh-1.5rem)] w-64 shrink-0 flex-col gap-0.5 overflow-y-auto rounded-[2rem] p-4 md:flex">
        <div className="mb-7 mt-2"><Logo /></div>
        {SECTIONS.map((s) => <SideItem key={s.path} s={s} />)}
      </aside>

      <main ref={main} className="mx-auto w-full max-w-6xl flex-1 px-4 pb-36 pt-[max(1.25rem,env(safe-area-inset-top))] md:px-8 md:pb-12 md:pt-9">
        <Outlet />
      </main>

      <BottomBar onMore={() => setSheet("more")} onCreate={() => setSheet("create")} />

      {sheet === "more" && (
        <Drawer title="Toutes les sections" onClose={close}>
          <div className="grid grid-cols-2 gap-2.5">
            {SECTIONS.map((s) => (
              <Tile key={s.path} to={s.path} label={s.label} hint={s.hint} Icon={s.icon} onClick={close}
                active={s.path === "/" ? pathname === "/" : pathname.startsWith(s.path)} />
            ))}
          </div>
        </Drawer>
      )}
      {sheet === "create" && (
        <Drawer title="Créer" onClose={close}>
          <div className="grid grid-cols-2 gap-2.5">
            {QUICK.map((q) => <Tile key={q.to} to={q.to} label={q.label} hint={q.hint} Icon={q.icon} onClick={close} />)}
          </div>
        </Drawer>
      )}
    </div>
  );
}
