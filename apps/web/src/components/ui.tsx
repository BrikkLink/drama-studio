import { useEffect, useState, type ReactNode } from "react";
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
  return (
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
    </div>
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


/** État vide : une invitation, pas un constat. Icône dans un halo ambre, titre, une phrase, action facultative. */
export function Empty({ icon: Icon, title, text, action }: { icon: (p: { size?: number }) => ReactNode; title: string; text?: string; action?: ReactNode }) {
  return (
    <div className="card relative overflow-hidden px-6 py-10 text-center">
      <div aria-hidden className="pointer-events-none absolute left-1/2 top-0 h-40 w-64 -translate-x-1/2 -translate-y-1/3 rounded-full opacity-50 blur-3xl"
        style={{ background: "radial-gradient(circle, #e2632a 0%, transparent 70%)" }} />
      <span className="relative mx-auto mb-4 grid h-14 w-14 place-items-center rounded-2xl border border-line-2 bg-white/5 text-brand-2"><Icon size={26} /></span>
      <p className="display relative text-xl font-semibold">{title}</p>
      {text && <p className="relative mx-auto mt-1.5 max-w-sm text-sm text-muted">{text}</p>}
      {action && <div className="relative mt-5 flex justify-center">{action}</div>}
    </div>
  );
}
