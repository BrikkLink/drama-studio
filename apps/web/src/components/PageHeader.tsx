import { useLayoutEffect, useRef, type ReactNode } from "react";
import gsap from "gsap";

/** Titre de page avec une entrée douce (désactivée si l'utilisateur réduit les animations). */
export function PageHeader({ title, subtitle, action }: { title: string; subtitle?: string; action?: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (!ref.current || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const ctx = gsap.context(() => {
      gsap.from(ref.current, { y: 12, opacity: 0, duration: 0.45, ease: "power2.out" });
    });
    return () => ctx.revert();
  }, []);
  return (
    <div ref={ref} className="mb-5 flex items-end justify-between gap-3">
      <div>
        <h1 className="text-2xl font-bold">{title}</h1>
        {subtitle && <p className="mt-1 text-muted">{subtitle}</p>}
      </div>
      {action}
    </div>
  );
}
