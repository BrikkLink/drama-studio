/**
 * Phase 2b — fiche d'un fichier de l'Asset Vault : métadonnées (nom, description, catégorie, licence, favori),
 * tags, collections, versions (téléchargement de chacune, nouvelle version). Le fichier d'une version ne change jamais.
 */
import { useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Download, Plus, Star, Upload, X } from "lucide-react";
import { ASSET_CATEGORIES, ASSET_CATEGORY_LABELS } from "@drama/shared";
import { api, errorMessage, fileUrl, formatBytes } from "../lib/api";
import { ErrorText, Sheet } from "./ui";

interface Detail {
  asset: { id: string; name: string; kind: string; description: string | null; category: string | null; license: string | null; isFavorite: boolean; sourceProvider: string | null };
  versions: Array<{ id: string; version: number; sizeBytes: number; format: string; width: number | null; height: number | null; durationMs: number | null; createdAt: string; originalName: string }>;
  tags: string[]; collections: Array<{ id: string; name: string }>;
}

export function AssetDetailSheet({ id, onClose }: { id: string; onClose: () => void }) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["asset", id], queryFn: () => api.get<Detail>(`/api/assets/${id}`) });
  const cols = useQuery({ queryKey: ["collections"], queryFn: () => api.get<{ items: Array<{ id: string; name: string; n: number }> }>("/api/collections") });
  const [tag, setTag] = useState("");
  const [newCol, setNewCol] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const file = useRef<HTMLInputElement>(null);
  const refresh = async () => { await qc.invalidateQueries({ queryKey: ["asset", id] }); await qc.invalidateQueries({ queryKey: ["assets"] }); await qc.invalidateQueries({ queryKey: ["collections"] }); await qc.invalidateQueries({ queryKey: ["tags"] }); };
  const run = async (fn: () => Promise<unknown>, ok?: string) => { setError(null); setMsg(null); try { await fn(); await refresh(); if (ok) setMsg(ok); } catch (e) { setError(errorMessage(e) === "Erreur inattendue" && e instanceof Error ? e.message : errorMessage(e)); } };
  const d = q.data;
  if (!d) return <Sheet title="Fichier" onClose={onClose}><p className="text-muted">Chargement…</p></Sheet>;
  const a = d.asset;
  const field = (k: "name" | "description" | "license", label: string, multiline = false) => (
    <div><label className="label" htmlFor={`am-${k}`}>{label}</label>
      {multiline
        ? <textarea id={`am-${k}`} className="input min-h-20 py-2" defaultValue={a[k] ?? ""} maxLength={2000} onBlur={(e) => { const v = e.target.value.trim(); if (v !== (a[k] ?? "")) void run(() => api.patch(`/api/assets/${id}`, { [k]: v || null })); }} />
        : <input id={`am-${k}`} className="input" defaultValue={a[k] ?? ""} maxLength={k === "name" ? 200 : 500} onBlur={(e) => { const v = e.target.value.trim(); if (v !== (a[k] ?? "") && (v || k !== "name")) void run(() => api.patch(`/api/assets/${id}`, { [k]: v || null })); }} />}
    </div>
  );
  return (
    <Sheet title={a.name} onClose={onClose}>
      <div className="space-y-3">
        <button className="btn-ghost min-h-12 w-full" onClick={() => void run(() => api.patch(`/api/assets/${id}`, { isFavorite: !a.isFavorite }))}>
          <Star size={18} className={a.isFavorite ? "fill-brand-2 text-brand-2" : ""} />{a.isFavorite ? "Favori" : "Mettre en favori"}</button>
        {field("name", "Nom")}
        {field("description", "Description", true)}
        <div><label className="label" htmlFor="am-cat">Catégorie</label>
          <select id="am-cat" className="input" value={a.category ?? ""} onChange={(e) => void run(() => api.patch(`/api/assets/${id}`, { category: e.target.value || null }))}>
            <option value="">Aucune</option>{ASSET_CATEGORIES.map((c) => <option key={c} value={c}>{ASSET_CATEGORY_LABELS[c]}</option>)}
          </select></div>
        {field("license", "Licence ou conditions d'utilisation")}
        {a.sourceProvider && <p className="text-xs text-muted">Origine : {a.sourceProvider}</p>}

        <div>
          <p className="label">Tags</p>
          <div className="flex flex-wrap gap-2" aria-label="Tags">
            {d.tags.map((t) => (
              <span key={t} className="inline-flex items-center gap-1 rounded-full bg-line px-3 py-1 text-sm">{t}
                <button aria-label={`Retirer le tag ${t}`} className="p-1" onClick={() => void run(() => api.put(`/api/assets/${id}/tags`, { tags: d.tags.filter((x) => x !== t) }))}><X size={14} /></button></span>
            ))}
          </div>
          <form className="mt-2 flex gap-2" onSubmit={(e) => { e.preventDefault(); if (tag.trim()) void run(() => api.put(`/api/assets/${id}/tags`, { tags: [...d.tags, tag] })).then(() => setTag("")); }}>
            <input aria-label="Nouveau tag" className="input" value={tag} maxLength={40} onChange={(e) => setTag(e.target.value)} placeholder="ex. café, nuit, lina" />
            <button className="btn-ghost min-h-12 px-4" type="submit" aria-label="Ajouter le tag"><Plus size={18} /></button>
          </form>
        </div>

        <div>
          <p className="label">Collections</p>
          <div className="space-y-1">
            {cols.data?.items.map((c) => {
              const inIt = d.collections.some((x) => x.id === c.id);
              return (
                <label key={c.id} className="flex min-h-11 items-center gap-2 text-sm">
                  <input type="checkbox" className="h-6 w-6 accent-[#c8501e]" checked={inIt}
                    onChange={() => void run(() => (inIt ? api.post(`/api/collections/${c.id}/items/${id}/remove`) : api.post(`/api/collections/${c.id}/items`, { assetId: id })))} />
                  {c.name} <span className="text-muted">({c.n})</span></label>
              );
            })}
          </div>
          <form className="mt-2 flex gap-2" onSubmit={(e) => { e.preventDefault(); if (newCol.trim()) void run(async () => { const r = await api.post<{ collection: { id: string } }>("/api/collections", { name: newCol.trim() }); await api.post(`/api/collections/${r.collection.id}/items`, { assetId: id }); }).then(() => setNewCol("")); }}>
            <input aria-label="Nouvelle collection" className="input" value={newCol} maxLength={100} onChange={(e) => setNewCol(e.target.value)} placeholder="Nouvelle collection" />
            <button className="btn-ghost min-h-12 px-4" type="submit" aria-label="Créer la collection"><Plus size={18} /></button>
          </form>
        </div>

        <div>
          <p className="label">Versions (chacune est conservée telle quelle)</p>
          <ul className="space-y-2">
            {d.versions.map((v) => (
              <li key={v.id} className="flex items-center justify-between gap-2 rounded-xl border border-line p-2 text-sm" data-testid="asset-version">
                <span>v{v.version} · {v.format.toUpperCase()} · {formatBytes(v.sizeBytes)}{v.width ? ` · ${v.width}×${v.height}` : ""}{v.durationMs ? ` · ${(v.durationMs / 1000).toFixed(1).replace(".", ",")} s` : ""}</span>
                <a className="btn-ghost min-h-11 px-3" href={fileUrl(id, v.version)} download aria-label={`Télécharger la version ${v.version}`}><Download size={18} /></a>
              </li>
            ))}
          </ul>
          <input ref={file} type="file" hidden onChange={(e) => {
            const f = e.target.files?.[0]; e.target.value = "";
            if (!f) return;
            void run(async () => {
              const fd = new FormData(); fd.append("file", f);
              const r = await fetch(`/api/assets/${id}/versions`, { method: "POST", body: fd, credentials: "same-origin" });
              const j = await r.json();
              if (!r.ok) throw new Error(j.message ?? "Échec");
              setMsg(j.duplicate ? `Identique à la version ${j.version} : rien ajouté` : `Version ${j.version} ajoutée`);
            });
          }} />
          <button className="btn-ghost mt-2 min-h-12 w-full" onClick={() => file.current?.click()}><Upload size={18} />Ajouter une nouvelle version</button>
          <p className="mt-1 text-xs text-muted">Les plans, références et productions qui utilisent une ancienne version la gardent.</p>
        </div>
        {msg && <p className="text-sm text-emerald-200">{msg}</p>}
        <ErrorText error={error} />
      </div>
    </Sheet>
  );
}
