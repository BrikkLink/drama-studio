import { useEffect, useRef, useState } from "react";
import { NavLink, Outlet, useLocation } from "react-router";
import { MoreHorizontal, X } from "lucide-react";
import gsap from "gsap";
import { SECTIONS } from "../lib/sections";

function Logo() {
  return (
    <div className="flex items-center gap-3 px-2">
      <span className="grid h-10 w-10 place-items-center rounded-2xl text-lg font-bold text-white"
        style={{ background: "linear-gradient(135deg,#f2843f,#c24a1a)", boxShadow: "var(--shadow-glow)" }}>D</span>
      <span className="leading-tight">
        <span className="display block text-lg font-semibold">Drama Studio</span>
        <span className="block text-xs text-muted">Production IA</span>
      </span>
    </div>
  );
}

function NavItem({ path, label, Icon, phase, onClick }: {
  path: string; label: string; Icon: (p: { size?: number; strokeWidth?: number }) => React.ReactNode; phase: number | null; onClick?: () => void;
}) {
  return (
    <NavLink to={path} end={path === "/"} onClick={onClick}
      className={({ isActive }) =>
        `group relative flex min-h-12 items-center gap-3 rounded-2xl px-3 font-medium transition ${
          isActive ? "bg-white/[0.07] text-cream" : "text-muted hover:bg-white/[0.04] hover:text-cream"}`}>
      {({ isActive }) => (
        <>
          {isActive && <span className="absolute inset-y-2 left-0 w-1 rounded-full bg-brand-2" style={{ boxShadow: "0 0 12px #f59b55" }} />}
          <span className={isActive ? "text-brand-2" : ""}><Icon size={21} strokeWidth={1.8} /></span>
          <span className="flex-1">{label}</span>
          {phase !== null && <span className="rounded-md bg-white/5 px-2 py-0.5 text-xs text-muted">Phase {phase}</span>}
        </>
      )}
    </NavLink>
  );
}

/** Transition douce à chaque changement de page (désactivée si l'utilisateur réduit les animations). */
function useRouteFade() {
  const ref = useRef<HTMLElement>(null);
  const { pathname } = useLocation();
  useEffect(() => {
    if (!ref.current || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const t = gsap.fromTo(ref.current, { opacity: 0, y: 10 }, { opacity: 1, y: 0, duration: 0.4, ease: "power2.out", clearProps: "transform" });
    return () => { t.kill(); };
  }, [pathname]);
  return ref;
}

export function Layout() {
  const [moreOpen, setMoreOpen] = useState(false);
  const primary = SECTIONS.filter((s) => s.primary);
  const main = useRouteFade();

  return (
    <div className="min-h-dvh md:flex">
      <aside className="glass sticky top-0 hidden h-dvh w-68 shrink-0 flex-col gap-1 border-y-0 border-l-0 p-4 md:flex">
        <div className="mb-6 mt-2"><Logo /></div>
        {SECTIONS.map((s) => <NavItem key={s.path} path={s.path} label={s.label} Icon={s.icon} phase={s.phase} />)}
      </aside>

      <main ref={main} className="mx-auto w-full max-w-6xl flex-1 px-4 pb-32 pt-[max(1.25rem,env(safe-area-inset-top))] md:px-8 md:pb-10 md:pt-8">
        <Outlet />
      </main>

      {/* Mobile : barre flottante en verre, 5 cases égales */}
      <nav className="glass fixed inset-x-3 bottom-[max(0.75rem,env(safe-area-inset-bottom))] z-20 grid grid-cols-4 rounded-[1.6rem] px-1 shadow-[0_18px_40px_-12px_rgb(0_0_0/0.9)] md:hidden"
        style={{ gridTemplateColumns: `repeat(${primary.length + 1}, minmax(0, 1fr))` }}>
        {primary.map((s) => (
          <NavLink key={s.path} to={s.path} end={s.path === "/"}
            className={({ isActive }) => `relative flex min-h-16 flex-col items-center justify-center gap-1 text-[11px] font-medium transition ${isActive ? "text-cream" : "text-muted"}`}>
            {({ isActive }) => (
              <>
                <span className={`grid h-8 w-12 place-items-center rounded-full transition ${isActive ? "bg-brand/20 text-brand-2" : ""}`}>
                  <s.icon size={22} strokeWidth={1.8} />
                </span>
                {s.label}
              </>
            )}
          </NavLink>
        ))}
        <button onClick={() => setMoreOpen(true)} className="flex min-h-16 flex-col items-center justify-center gap-1 text-[11px] font-medium text-muted">
          <span className="grid h-8 w-12 place-items-center rounded-full"><MoreHorizontal size={22} strokeWidth={1.8} /></span>
          Plus
        </button>
      </nav>

      {moreOpen && (
        <div className="fixed inset-0 z-30 bg-black/60 backdrop-blur-sm md:hidden" onClick={() => setMoreOpen(false)}>
          <div className="glass absolute inset-x-0 bottom-0 max-h-[82dvh] overflow-y-auto rounded-t-3xl border-b-0 p-4 pb-[max(1rem,env(safe-area-inset-bottom))]"
            onClick={(e) => e.stopPropagation()}>
            <div className="mx-auto mb-3 h-1.5 w-12 rounded-full bg-white/15" />
            <div className="mb-3 flex items-center justify-between">
              <span className="display text-xl font-semibold">Toutes les sections</span>
              <button aria-label="Fermer" className="btn-ghost min-h-11 px-3" onClick={() => setMoreOpen(false)}><X size={20} /></button>
            </div>
            <div className="flex flex-col gap-1">
              {SECTIONS.map((s) => (
                <NavItem key={s.path} path={s.path} label={s.label} Icon={s.icon} phase={s.phase} onClick={() => setMoreOpen(false)} />
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
