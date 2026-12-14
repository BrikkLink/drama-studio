/**
 * Phase 4.7 — bible artistique de la série (page projet). Multi-styles : plusieurs bibles possibles, une principale.
 * Une version validée est figée ; la version en service ne change que par un choix explicite.
 */
import { useState, type FormEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, CopyPlus, Image as ImageIcon, Palette, Pencil, Plus, Star, X } from "lucide-react";
import {
  ART_DIRECTION_PRESETS, ART_STYLE_FAMILIES, ART_STYLE_LABELS, type ArtDirectionFields, type ArtDirectionInfo, type ArtDirectionVersionInfo,
} from "@drama/shared";
import { api, errorMessage, fileUrl } from "../lib/api";
import { AssetPicker } from "./AssetPicker";
import { Area, ErrorText, Field, Sheet, StatusBadge, formText } from "./ui";

type PresetKey = keyof typeof ART_DIRECTION_PRESETS;
type SheetState =
  | { type: "new" }
  | { type: "edit"; ad: ArtDirectionInfo; version: ArtDirectionVersionInfo }
  | { type: "version"; ad: ArtDirectionInfo; from: ArtDirectionVersionInfo }
  | { type: "ref"; ad: ArtDirectionInfo; version: ArtDirectionVersionInfo };

export function ArtDirectionPanel({ projectId }: { projectId: string }) {
  const qc = useQueryClient();
  const key = ["art-directions", projectId];
  const { data } = useQuery({ queryKey: key, queryFn: () => api.get<{ artDirections: ArtDirectionInfo[] }>(`/api/projects/${projectId}/art-directions`) });
  const [sheet, setSheet] = useState<SheetState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const run = async (fn: () => Promise<unknown>) => {
    setError(null);
    try { await fn(); await qc.invalidateQueries({ queryKey: key }); return true; } catch (e) { setError(errorMessage(e)); return false; }
  };
  const list = data?.artDirections ?? [];

  return (
    <section className="card mb-4 space-y-3" aria-labelledby="bible-title">
      <div className="flex items-center justify-between gap-3">
        <h2 id="bible-title" className="flex items-center gap-2 font-semibold"><Palette size={20} />Bible artistique</h2>
        <button className="btn-primary min-h-11 text-sm" onClick={() => setSheet({ type: "new" })}><Plus size={18} />Nouvelle bible</button>
      </div>
      <ErrorText error={error} />
      {list.length === 0 && <p className="text-muted">Aucune bible : le style de la série n'est pas encore fixé. Les plans ne pourront pas être verrouillés.</p>}
      {list.map((ad) => {
        const current = ad.versions.find((v) => v.id === ad.currentVersionId) ?? null;
        return (
          <article key={ad.id} className="space-y-3 rounded-xl border border-line p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-lg font-semibold">{ad.name}{ad.isPrimary && <span className="ml-2 rounded-md bg-brand/20 px-2 py-0.5 text-xs text-brand">Principale</span>}</p>
              {!ad.isPrimary && (
                <button className="btn-ghost min-h-11 text-sm" onClick={() => void run(() => api.patch(`/api/art-directions/${ad.id}`, { isPrimary: true }))}>
                  <Star size={18} />En faire la bible principale
                </button>
              )}
            </div>
            <p className="text-sm">{current ? <>En service : <b>version {current.version}</b> · {ART_STYLE_LABELS[current.styleFamily]}</> : <span className="text-amber-300">Aucune version validée en service</span>}</p>
            <ol className="space-y-2">
              {[...ad.versions].reverse().map((v) => (
                <li key={v.id} className="space-y-2 rounded-xl bg-panel p-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-medium">Version {v.version}</span>
                    <StatusBadge status={v.status} />
                    {v.isCurrent && <span className="rounded-md bg-emerald-500/20 px-2 py-0.5 text-xs text-emerald-300">En service</span>}
                    <span className="text-xs text-muted">{ART_STYLE_LABELS[v.styleFamily]} · {v.aspectRatio}</span>
                  </div>
                  <p className="text-sm text-muted">{v.stylePrompt}</p>
                  {v.references.length > 0 && (
                    <ul className="grid grid-cols-4 gap-2 sm:grid-cols-6">
                      {v.references.map((r) => (
                        <li key={r.id} className="relative">
                          <img src={fileUrl(r.assetId, r.assetVersion)} alt={r.note ?? "Référence de style"} className="aspect-square w-full rounded-lg object-cover" />
                          {v.status === "draft" && (
                            <button aria-label="Retirer cette référence de style" className="absolute right-1 top-1 rounded-full bg-black/70 p-2"
                              onClick={() => void run(() => api.post(`/api/art-directions/${ad.id}/versions/${v.id}/references/${r.id}/remove`))}><X size={16} /></button>
                          )}
                        </li>
                      ))}
                    </ul>
                  )}
                  <div className="flex flex-wrap gap-2">
                    {v.status === "draft" && <>
                      <button className="btn-ghost min-h-11 text-sm" onClick={() => setSheet({ type: "edit", ad, version: v })}><Pencil size={18} />Modifier</button>
                      <button className="btn-ghost min-h-11 text-sm" onClick={() => setSheet({ type: "ref", ad, version: v })}><ImageIcon size={18} />Référence de style</button>
                      <button className="btn-primary min-h-11 text-sm" onClick={() => {
                        const makeCurrent = ad.currentVersionId === null || window.confirm("Valider ET mettre cette version en service ?\n(Annuler = la valider sans changer la version en service.)");
                        void run(() => api.post(`/api/art-directions/${ad.id}/versions/${v.id}/validate`, { makeCurrent }));
                      }}><Check size={18} />Valider</button>
                      <button className="btn-ghost min-h-11 text-sm text-red-300" onClick={() => { if (window.confirm("Rejeter cette version ? Elle ne pourra plus être modifiée.")) void run(() => api.post(`/api/art-directions/${ad.id}/versions/${v.id}/reject`)); }}>Rejeter</button>
                    </>}
                    {v.status === "validated" && !v.isCurrent && (
                      <button className="btn-ghost min-h-11 text-sm" onClick={() => { if (window.confirm(`Mettre la version ${v.version} en service ? Les plans verrouillés gardent leur version.`)) void run(() => api.post(`/api/art-directions/${ad.id}/current`, { versionId: v.id })); }}>
                        Mettre en service
                      </button>
                    )}
                    {v.status !== "draft" && (
                      <button className="btn-ghost min-h-11 text-sm" onClick={() => setSheet({ type: "version", ad, from: v })}><CopyPlus size={18} />Nouvelle version à partir de celle-ci</button>
                    )}
                  </div>
                </li>
              ))}
            </ol>
          </article>
        );
      })}

      {sheet?.type === "new" && (
        <BibleForm title="Nouvelle bible" withName onClose={() => setSheet(null)}
          onSubmit={(body) => run(() => api.post(`/api/projects/${projectId}/art-directions`, body))} />
      )}
      {sheet?.type === "edit" && (
        <BibleForm title={`Modifier la version ${sheet.version.version} (brouillon)`} initial={sheet.version} onClose={() => setSheet(null)}
          onSubmit={(body) => run(() => api.patch(`/api/art-directions/${sheet.ad.id}/versions/${sheet.version.id}`, body))} />
      )}
      {sheet?.type === "version" && (
        <BibleForm title={`Nouvelle version (d'après la ${sheet.from.version})`} initial={sheet.from} onClose={() => setSheet(null)}
          onSubmit={(body) => run(() => api.post(`/api/art-directions/${sheet.ad.id}/versions`, { ...body, basedOnVersionId: sheet.from.id }))} />
      )}
      {sheet?.type === "ref" && (
        <AssetPicker kind="image" title="Référence de style" onClose={() => setSheet(null)}
          onPick={async (assetId) => { if (await run(() => api.post(`/api/art-directions/${sheet.ad.id}/versions/${sheet.version.id}/references`, { assetId }))) setSheet(null); }} />
      )}
    </section>
  );
}

const TEXT_FIELDS: Array<[keyof ArtDirectionFields, string]> = [
  ["rendering", "Rendu et matières"], ["palette", "Palette"], ["lighting", "Lumière"], ["cameraLanguage", "Langage de caméra"],
  ["characterDesign", "Design des personnages"], ["environmentDesign", "Design des décors"], ["forbidden", "Interdits (à ne jamais produire)"],
];

function BibleForm({ title, initial, withName, onClose, onSubmit }: {
  title: string; initial?: ArtDirectionFields; withName?: boolean; onClose: () => void; onSubmit: (body: Record<string, unknown>) => Promise<boolean>;
}) {
  // Point de départ : la version d'origine, sinon le préréglage choisi (3D toon par défaut). Rien n'est validé ici.
  const [preset, setPreset] = useState<PresetKey>("3d_toon");
  const base: ArtDirectionFields = initial ?? ART_DIRECTION_PRESETS[preset];
  const [busy, setBusy] = useState(false);
  return (
    <Sheet title={title} onClose={onClose}>
      <form key={initial ? "v" : preset} className="space-y-3" onSubmit={async (e: FormEvent<HTMLFormElement>) => {
        e.preventDefault();
        const f = new FormData(e.currentTarget);
        const body: Record<string, unknown> = {
          styleFamily: String(f.get("styleFamily")), stylePrompt: String(f.get("stylePrompt") ?? "").trim(),
          aspectRatio: String(f.get("aspectRatio") ?? "9:16").trim(), note: formText(f, "note"),
        };
        for (const [k] of TEXT_FIELDS) body[k] = formText(f, k);
        if (withName) body.name = String(f.get("name") ?? "").trim();
        setBusy(true);
        const ok = await onSubmit(body);
        setBusy(false);
        if (ok) onClose();
      }}>
        {!initial && (
          <div>
            <label className="label" htmlFor="preset">Point de départ (modifiable)</label>
            <select id="preset" className="input" value={preset} onChange={(e) => setPreset(e.target.value as PresetKey)}>
              {(Object.keys(ART_DIRECTION_PRESETS) as PresetKey[]).map((k) => <option key={k} value={k}>{ART_DIRECTION_PRESETS[k].label}</option>)}
            </select>
          </div>
        )}
        {withName && <Field label="Nom de la bible" name="name" required maxLength={120} defaultValue={ART_DIRECTION_PRESETS[preset].label.split(" (")[0]} />}
        <div>
          <label className="label" htmlFor="styleFamily">Famille de style</label>
          <select id="styleFamily" name="styleFamily" className="input" defaultValue={base.styleFamily}>
            {ART_STYLE_FAMILIES.map((s) => <option key={s} value={s}>{ART_STYLE_LABELS[s]}</option>)}
          </select>
        </div>
        <Area label="Prompt de style permanent (obligatoire)" name="stylePrompt" defaultValue={base.stylePrompt} rows={4} maxLength={4000} />
        {TEXT_FIELDS.map(([k, label]) => <Area key={k} label={label} name={k} defaultValue={base[k] as string | null} rows={2} maxLength={2000} />)}
        <Field label="Format d'image (ex. 9:16)" name="aspectRatio" defaultValue={base.aspectRatio} required maxLength={5} />
        <Field label="Note de version" name="note" maxLength={500} />
        <button className="btn-primary min-h-12 w-full" disabled={busy}>{busy ? "Enregistrement…" : "Enregistrer le brouillon"}</button>
      </form>
    </Sheet>
  );
}
