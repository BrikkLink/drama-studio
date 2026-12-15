/**
 * Ambiance globale du studio :
 * - <Backdrop/> : fond vivant (trois halos braise / champagne / indigo qui dérivent lentement) — c'est lui
 *   que le verre floute, d'où la sensation de matériau ;
 * - useAmbience() : défilement Lenis sur souris / pavé tactile uniquement (le doigt garde le défilement natif
 *   d'Android) et projecteur des cartes interactives (variables --mx / --my), tout coupé si l'utilisateur
 *   réduit les animations.
 */
import { useEffect } from "react";
import Lenis from "lenis";
import gsap from "gsap";

export function Backdrop() {
  return (
    <div aria-hidden className="pointer-events-none fixed inset-0 -z-10 overflow-hidden bg-night">
      <div className="absolute -left-[20vw] -top-[25vh] h-[75vh] w-[75vh] animate-drift-a rounded-full opacity-60 blur-[90px]"
        style={{ background: "radial-gradient(circle, #ff6a2b 0%, #c9361a 35%, transparent 70%)" }} />
      <div className="absolute -right-[25vw] top-[20vh] h-[70vh] w-[70vh] animate-drift-b rounded-full opacity-35 blur-[100px]"
        style={{ background: "radial-gradient(circle, #3b3f9e 0%, #1b1d4a 40%, transparent 70%)" }} />
      <div className="absolute -bottom-[30vh] left-[15vw] h-[65vh] w-[65vh] animate-drift-c rounded-full opacity-30 blur-[100px]"
        style={{ background: "radial-gradient(circle, #f1dfb8 0%, #a8673a 35%, transparent 70%)" }} />
      <div className="absolute inset-0" style={{ background: "linear-gradient(180deg, rgb(5 4 7 / 0.1), rgb(5 4 7 / 0.55) 70%, rgb(5 4 7 / 0.8))" }} />
    </div>
  );
}

export function useAmbience() {
  useEffect(() => {
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const fine = window.matchMedia("(hover: hover) and (pointer: fine)").matches;
    const cleanups: Array<() => void> = [];

    if (!reduced && fine) {
      const lenis = new Lenis({ lerp: 0.11, smoothWheel: true });
      const tick = (t: number) => lenis.raf(t * 1000);
      gsap.ticker.add(tick);
      gsap.ticker.lagSmoothing(0);
      cleanups.push(() => { gsap.ticker.remove(tick); lenis.destroy(); });
    }
    if (fine) {
      const move = (e: PointerEvent) => {
        const el = (e.target as Element | null)?.closest?.<HTMLElement>(".card-hover");
        if (!el) return;
        const r = el.getBoundingClientRect();
        el.style.setProperty("--mx", `${e.clientX - r.left}px`);
        el.style.setProperty("--my", `${e.clientY - r.top}px`);
      };
      document.addEventListener("pointermove", move, { passive: true });
      cleanups.push(() => document.removeEventListener("pointermove", move));
    }
    return () => cleanups.forEach((c) => c());
  }, []);
}
