/**
 * Composants COMMUNS des références visuelles versionnées (personnages, décors…).
 * Le comportement (versions, validation, retour arrière, confirmation 409) est identique partout.
 */
import { useState } from "react";
import { Archive, Check, History, ImagePlus, Star, X } from "lucide-react";
import { api, ApiError, errorMessage, fileUrl } from "../lib/api";
import { AssetPicker } from "./AssetPicker";
import { ErrorText, Sheet, StatusBadge } from "./ui";

export type RefStatus = "draft" | "validated" | "rejected";
export interface RefVersion {
  id: string; version: number; status: RefStatus; note: string | null; createdAt: string; validatedAt: string | null;
  assetId: string; assetVersion: number; width: number | null; height: number | null;
}
export interface BaseReference { id: string; label: string | null; isPriority: boolean; current: RefVersion | null; versions: RefVersion[] }

/** Rejoue l'action avec confirmation si le serveur protège une version validée (409). */
export async function withConfirm(run: (confirm: boolean) => Promise<unknown>) {
  try {
    await run(false);
  } catch (e) {
    if (e instanceof ApiError && e.code === "validated_reference") {
      if (!window.confirm(e.message)) return;
      await run(true);
    } else throw e;
  }
}

export function ReferenceTile({ title, r, onAdd, onOpen, aspect = "aspect-[3/4]" }: {
  title: string; r?: BaseReference; onAdd: () => void; onOpen: (r: BaseReference) => void; aspect?: string;
}) {
  if (!r?.current) {
    return (
      <button onClick={onAdd} className="card flex h-full w-full flex-col items-center justify-center gap-2 border-dashed p-2 text-center hover:border-brand">
        <span className={`flex ${aspect} w-full flex-col items-center justify-center gap-2 rounded-xl bg-ink text-muted`}>
          <ImagePlus size={28} /><span className="text-xs">Ajouter</span>
        </span>
        <span className="text-sm font-medium">{title}</span>
      </button>
    );
  }
  return (
    <button onClick={() => onOpen(r)} className="card flex h-full w-full flex-col gap-2 p-2 text-left hover:border-brand">
      <span className="relative block">
        <img src={fileUrl(r.current.assetId, r.current.assetVersion)} alt={title} loading="lazy" className={`${aspect} w-full rounded-xl bg-ink object-cover`} />
        {r.isPriority && <Star size={18} className="absolute left-2 top-2 fill-brand-2 text-brand-2" aria-label="Prioritaire" />}
      </span>
      <span className="flex items-center justify-between gap-1 px-1">
        <span className="truncate text-sm font-medium">{title}</span>
        <span className="shrink-0 text-xs text-muted">v{r.current.version}</span>
      </span>
      <span className="px-1"><StatusBadge status={r.current.status} /></span>
    </button>
  );
}

/** Détail d'une référence : versions, validation, rejet, retour arrière, nouvelle version, archivage. */
export function ReferenceSheet({ r, title, apiPrefix, onClose, onChange }: {
  r: BaseReference; title: string; apiPrefix: string; onClose: () => void; onChange: () => void;
}) {
  const [error, setError] = useState<string | null>(null);
  const [picking, setPicking] = useState(false);
  const [busy, setBusy] = useState(false);
  const act = async (fn: () => Promise<unknown>) => {
    setBusy(true); setError(null);
    try { await fn(); onChange(); onClose(); } catch (e) { setError(errorMessage(e)); } finally { setBusy(false); }
  };
  const base = `${apiPrefix}/${r.id}`;

  return (
    <Sheet title={title} onClose={onClose}>
      {r.current && <img src={fileUrl(r.current.assetId, r.current.assetVersion)} alt={title} className="mx-auto mb-3 max-h-80 rounded-2xl object-contain" />}
      <div className="mb-4 grid grid-cols-2 gap-2">
        <button className="btn-primary text-sm" disabled={busy} onClick={() => setPicking(true)}><ImagePlus size={18} />Nouvelle version</button>
        <button className="btn-ghost text-sm" disabled={busy} onClick={() => void act(() => api.patch(base, { isPriority: !r.isPriority }))}>
          <Star size={18} className={r.isPriority ? "fill-brand-2 text-brand-2" : ""} />{r.isPriority ? "Prioritaire" : "Rendre prioritaire"}
        </button>
      </div>

      <h3 className="mb-2 flex items-center gap-2 font-semibold"><History size={18} />Versions</h3>
      <ul className="space-y-2">
        {r.versions.map((v) => {
          const isCurrent = v.id === r.current?.id;
          return (
            <li key={v.id} className={`flex items-center gap-3 rounded-xl border p-2 ${isCurrent ? "border-brand" : "border-line"}`}>
              <img src={fileUrl(v.assetId, v.assetVersion)} alt={`version ${v.version}`} className="h-16 w-12 shrink-0 rounded-lg object-cover" />
              <div className="min-w-0 flex-1">
                <p className="flex flex-wrap items-center gap-2 text-sm font-medium">
                  v{v.version} <StatusBadge status={v.status} />{isCurrent && <span className="text-xs text-brand-2">utilisée</span>}
                </p>
                <p className="truncate text-xs text-muted">{new Date(v.createdAt).toLocaleString("fr-BE", { dateStyle: "short", timeStyle: "short" })}{v.note ? ` · ${v.note}` : ""}</p>
              </div>
              <div className="flex shrink-0 gap-1">
                {v.status !== "validated" && (
                  <button aria-label={`Valider la version ${v.version}`} title="Valider" className="rounded-lg p-2 text-emerald-300 hover:bg-panel" disabled={busy}
                    onClick={() => void act(() => api.post(`${base}/versions/${v.id}/validate`))}><Check size={18} /></button>
                )}
                {!isCurrent && v.status !== "rejected" && (
                  <button aria-label={`Utiliser la version ${v.version}`} title="Utiliser" className="rounded-lg p-2 hover:bg-panel" disabled={busy}
                    onClick={() => void act(() => withConfirm((confirm) => api.post(`${base}/current`, { versionId: v.id, confirmReplaceValidated: confirm })))}>
                    <History size={18} /></button>
                )}
                {!isCurrent && v.status !== "rejected" && (
                  <button aria-label={`Rejeter la version ${v.version}`} title="Rejeter" className="rounded-lg p-2 text-red-300 hover:bg-panel" disabled={busy}
                    onClick={() => void act(() => api.post(`${base}/versions/${v.id}/reject`))}><X size={18} /></button>
                )}
              </div>
            </li>
          );
        })}
      </ul>

      <div className="mt-4 space-y-3">
        <ErrorText error={error} />
        <button className="btn-ghost w-full text-sm" disabled={busy}
          onClick={() => {
            const validated = r.current?.status === "validated";
            if (!window.confirm(validated ? "Cette référence est VALIDÉE. L'archiver quand même ? (les fichiers restent dans l'Asset Vault)" : "Archiver cette référence ? Les fichiers restent dans l'Asset Vault.")) return;
            void act(() => api.post(`${base}/archive`, { confirm: validated }));
          }}>
          <Archive size={18} />Archiver la référence
        </button>
      </div>

      {picking && (
        <AssetPicker kind="image" title={`${title} — nouvelle version`} onClose={() => setPicking(false)}
          onPick={async (assetId) => {
            await withConfirm((confirm) => api.post(`${base}/versions`, { assetId, confirmReplaceValidated: confirm }));
            onChange();
            onClose();
          }} />
      )}
    </Sheet>
  );
}

/**
 * Ouvre le sélecteur d'image pour créer une référence, et la fiche d'une référence existante.
 * `create` dépend du module (personnage, décor…) ; tout le reste est commun.
 */
export function useReferenceActions<T extends { title: string }>(opts: {
  apiPrefix: string; onChange: () => void; create: (target: T, assetId: string) => Promise<unknown>; titleOf: (r: BaseReference) => string;
}) {
  const [picking, setPicking] = useState<T | null>(null);
  const [open, setOpen] = useState<BaseReference | null>(null);
  const ui = (
    <>
      {picking && (
        <AssetPicker kind="image" title={picking.title} onClose={() => setPicking(null)}
          onPick={async (assetId) => { await opts.create(picking, assetId); opts.onChange(); }} />
      )}
      {open && <ReferenceSheet r={open} title={opts.titleOf(open)} apiPrefix={opts.apiPrefix} onClose={() => setOpen(null)} onChange={opts.onChange} />}
    </>
  );
  return { setPicking, setOpen, ui };
}
