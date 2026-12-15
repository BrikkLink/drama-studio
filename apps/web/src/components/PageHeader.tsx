import { useLayoutEffect, useRef, type ReactNode } from "react";
import gsap from "gsap";

/** Titre de page avec une entrée douce (désactivée si l'utilisateur réduit les animations). */
export function PageHeader({ title, subtitle, action, eyebrow }: { title: string; subtitle?: string; action?: ReactNode; eyebrow?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (!ref.current || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const ctx = gsap.context(() => {
      gsap.from(ref.current!.children, { y: 14, opacity: 0, duration: 0.55, ease: "power3.out", stagger: 0.06 });
    });
    return () => ctx.revert();
  }, []);
  return (
    <div ref={ref} className="mb-6 flex items-end justify-between gap-3">
      <div>
        {eyebrow && <p className="eyebrow mb-1.5">{eyebrow}</p>}
        <h1 className="display text-shine text-[2rem] font-semibold leading-[1.05] md:text-[2.5rem]">{title}</h1>
        {subtitle && <p className="mt-1.5 text-muted">{subtitle}</p>}
      </div>
      {action}
    </div>
  );
}
