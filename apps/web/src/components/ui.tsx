import { useEffect, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Plus, X } from "lucide-react";

/** Panneau modal : tiroir du bas sur téléphone, fenêtre centrée sur ordinateur. */
export function Sheet({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => { window.removeEventListener("keydown", onKey); document.body.style.overflow = prev; };
  }, [onClose]);
  // Rendue à la racine : le flou (backdrop-filter) d'une carte parente enfermerait sinon la fenêtre dans la carte.
  return createPortal(
    <div className="fixed inset-0 z-40 flex items-end justify-center bg-black/65 backdrop-blur-sm md:items-center" onClick={onClose}>
      <div role="dialog" aria-modal="true" aria-label={title}
        className="glass max-h-[90dvh] w-full overflow-y-auto rounded-t-[2rem] border-b-0 p-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] md:max-w-2xl md:rounded-[2rem] md:border-b"
        onClick={(e) => e.stopPropagation()}>
        <div className="mx-auto -mt-1 mb-3 h-1.5 w-12 rounded-full bg-white/15 md:hidden" />
        <div className="mb-4 flex items-center justify-between gap-3">
          <h2 className="display text-xl font-semibold">{title}</h2>
          <button aria-label="Fermer" className="btn-ghost min-h-11 px-3" onClick={onClose}><X size={20} /></button>
        </div>
        {children}
      </div>
    </div>,
    document.body,
  );
}

export function Field({ label, name, defaultValue, required, maxLength, placeholder, type = "text" }: {
  label: string; name: string; defaultValue?: string | number | null; required?: boolean; maxLength?: number; placeholder?: string; type?: string;
}) {
  return (
    <div>
      <label className="label" htmlFor={name}>{label}</label>
      <input className="input" id={name} name={name} type={type} defaultValue={defaultValue ?? ""} required={required}
        maxLength={maxLength} placeholder={placeholder} step={type === "number" ? "any" : undefined} />
    </div>
  );
}

export function Area({ label, name, defaultValue, rows = 3, maxLength, placeholder }: {
  label: string; name: string; defaultValue?: string | null; rows?: number; maxLength?: number; placeholder?: string;
}) {
  return (
    <div>
      <label className="label" htmlFor={name}>{label}</label>
      <textarea className="input py-3" id={name} name={name} rows={rows} defaultValue={defaultValue ?? ""} maxLength={maxLength} placeholder={placeholder} />
    </div>
  );
}

/** Édition d'une liste de courtes phrases (ex. éléments à ne jamais modifier). */
export function ListEditor({ label, value, onChange, placeholder }: {
  label: string; value: string[]; onChange: (v: string[]) => void; placeholder?: string;
}) {
  const [draft, setDraft] = useState("");
  const add = () => {
    const v = draft.trim();
    if (v && !value.includes(v)) onChange([...value, v]);
    setDraft("");
  };
  return (
    <div>
      <span className="label">{label}</span>
      <ul className="mb-2 space-y-2">
        {value.map((item) => (
          <li key={item} className="flex items-center justify-between gap-2 rounded-xl border border-line px-3 py-2">
            <span>{item}</span>
            <button type="button" aria-label={`Retirer ${item}`} className="p-1 text-muted hover:text-red-300" onClick={() => onChange(value.filter((x) => x !== item))}>
              <X size={18} />
            </button>
          </li>
        ))}
      </ul>
      <div className="flex gap-2">
        <input className="input" value={draft} placeholder={placeholder} maxLength={300}
          onChange={(e) => setDraft(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); add(); } }} />
        <button type="button" className="btn-ghost shrink-0 px-3" aria-label="Ajouter" onClick={add}><Plus size={20} /></button>
      </div>
    </div>
  );
}

export function ErrorText({ error }: { error: string | null }) {
  return error ? <p role="alert" className="rounded-xl bg-red-500/15 p-3 text-sm text-red-300">{error}</p> : null;
}

const STATUS = {
  draft: { label: "Brouillon", cls: "bg-line text-muted" },
  validated: { label: "Validée", cls: "bg-emerald-500/20 text-emerald-300" },
  rejected: { label: "Rejetée", cls: "bg-red-500/20 text-red-300" },
} as const;
export function StatusBadge({ status }: { status: keyof typeof STATUS }) {
  const s = STATUS[status];
  return <span className={`rounded-md px-2 py-0.5 text-xs font-medium ${s.cls}`}>{s.label}</span>;
}

/** Lit un champ texte d'un formulaire : vide => null (pour effacer). */
export const formText = (f: FormData, k: string) => {
  const v = String(f.get(k) ?? "").trim();
  return v === "" ? null : v;
};


/**
 * État vide : une invitation, pas un constat. Illustration en cartes de verre en éventail (qui flottent),
 * icône dans un halo, titre d'affiche, une phrase, action principale facultative.
 */
export function Empty({ icon: Icon, title, text, action }: { icon: (p: { size?: number; strokeWidth?: number }) => ReactNode; title: string; text?: string; action?: ReactNode }) {
  return (
    <div className="card relative overflow-hidden px-6 pb-9 pt-10 text-center">
      <div aria-hidden className="pointer-events-none absolute left-1/2 top-6 h-48 w-72 -translate-x-1/2 rounded-full opacity-70 blur-3xl"
        style={{ background: "radial-gradient(circle, rgb(255 106 43 / 0.55), transparent 70%)" }} />
      <div aria-hidden className="relative mx-auto mb-7 h-32 w-56 animate-float">
        <span className="glass absolute left-2 top-5 h-24 w-20 -rotate-[14deg] rounded-2xl opacity-60" />
        <span className="glass absolute right-2 top-5 h-24 w-20 rotate-[14deg] rounded-2xl opacity-60" />
        <span className="glass absolute left-1/2 top-0 grid h-28 w-24 -translate-x-1/2 place-items-center rounded-[1.4rem]">
          <svg className="absolute inset-0 h-full w-full" fill="none"><rect x="6" y="6" rx="16" style={{ width: "calc(100% - 12px)", height: "calc(100% - 12px)" }} stroke="rgb(255 160 96 / 0.55)" strokeWidth="1.2" strokeDasharray="5 7" className="animate-dash" /></svg>
          <span className="relative z-10 grid h-12 w-12 place-items-center rounded-2xl text-white"
            style={{ background: "linear-gradient(160deg,#ff9a5c,#ff6a2b 50%,#c93c12)", boxShadow: "var(--shadow-glow), inset 0 1px 0 rgb(255 255 255 / 0.4)" }}>
            <Icon size={24} strokeWidth={1.8} />
          </span>
        </span>
      </div>
      <p className="display relative z-10 text-[2.1rem] leading-[1]">{title}</p>
      {text && <p className="relative z-10 mx-auto mt-3 max-w-sm text-[15px] leading-relaxed text-cream/70">{text}</p>}
      {action && <div className="relative z-10 mt-6 flex justify-center">{action}</div>}
    </div>
  );
}
