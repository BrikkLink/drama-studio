import { useState } from "react";
import { NavLink, Outlet } from "react-router";
import { MoreHorizontal, X } from "lucide-react";
import { SECTIONS } from "../lib/sections";

function NavItem({ path, label, Icon, phase, onClick }: {
  path: string; label: string; Icon: (p: { size?: number }) => React.ReactNode; phase: number | null; onClick?: () => void;
}) {
  return (
    <NavLink
      to={path}
      end={path === "/"}
      onClick={onClick}
      className={({ isActive }) =>
        `flex min-h-12 items-center gap-3 rounded-xl px-3 font-medium transition ${
          isActive ? "bg-brand/15 text-brand-2" : "text-cream hover:bg-panel"
        }`}
    >
      <Icon size={22} />
      <span className="flex-1">{label}</span>
      {phase !== null && <span className="rounded-md bg-line px-2 py-0.5 text-xs text-muted">Phase {phase}</span>}
    </NavLink>
  );
}

export function Layout() {
  const [moreOpen, setMoreOpen] = useState(false);
  const primary = SECTIONS.filter((s) => s.primary);

  return (
    <div className="min-h-dvh md:flex">
      {/* Desktop / tablette : barre latérale complète */}
      <aside className="sticky top-0 hidden h-dvh w-64 shrink-0 flex-col gap-1 border-r border-line p-4 md:flex">
        <div className="mb-4 px-3 text-lg font-bold tracking-wide">
          DRAMA <span className="text-brand">STUDIO</span>
        </div>
        {SECTIONS.map((s) => <NavItem key={s.path} path={s.path} label={s.label} Icon={s.icon} phase={s.phase} />)}
      </aside>

      <main className="mx-auto w-full max-w-5xl flex-1 px-4 pb-28 pt-[max(1rem,env(safe-area-inset-top))] md:pb-8">
        <Outlet />
      </main>

      {/* Mobile : barre du bas, 4 cases de largeur égale */}
      <nav className="fixed inset-x-0 bottom-0 z-20 grid grid-cols-4 border-t border-line bg-ink/95 pb-[env(safe-area-inset-bottom)] backdrop-blur md:hidden">
        {primary.map((s) => (
          <NavLink key={s.path} to={s.path} end={s.path === "/"}
            className={({ isActive }) => `flex min-h-16 flex-col items-center justify-center gap-1 text-xs font-medium ${isActive ? "text-brand-2" : "text-muted"}`}>
            <s.icon size={24} />
            {s.label}
          </NavLink>
        ))}
        <button onClick={() => setMoreOpen(true)} className="flex min-h-16 flex-col items-center justify-center gap-1 text-xs font-medium text-muted">
          <MoreHorizontal size={24} />
          Plus
        </button>
      </nav>

      {moreOpen && (
        <div className="fixed inset-0 z-30 bg-black/60 md:hidden" onClick={() => setMoreOpen(false)}>
          <div className="absolute inset-x-0 bottom-0 max-h-[80dvh] overflow-y-auto rounded-t-3xl border-t border-line bg-ink p-4 pb-[max(1rem,env(safe-area-inset-bottom))]"
            onClick={(e) => e.stopPropagation()}>
            <div className="mb-3 flex items-center justify-between">
              <span className="text-lg font-bold">Toutes les sections</span>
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
