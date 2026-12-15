import { useRef, useState } from "react";
import { Empty } from "../components/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ImagePlus, Archive, Download, Info, Music, Search, Star, Upload } from "lucide-react";
import { ACCEPTED_EXTENSIONS, type MediaKind } from "@drama/shared";
import { api, ApiError, uploadFile } from "../lib/api";
import { PageHeader } from "../components/PageHeader";
import { AssetDetailSheet } from "../components/AssetDetailSheet";

interface AssetItem { id: string; name: string; kind: MediaKind; createdAt: string; latestVersion: number; isFavorite: boolean }
interface UploadLine { key: string; name: string; pct: number; status: "upload" | "ok" | "dup" | "error"; message?: string }

const FILTERS: Array<{ value: "" | MediaKind; label: string }> = [
  { value: "", label: "Tout" }, { value: "image", label: "Images" }, { value: "video", label: "Vidéos" }, { value: "audio", label: "Audio" },
];

function Preview({ a }: { a: AssetItem }) {
  const src = `/api/assets/${a.id}/versions/${a.latestVersion}/file`;
  if (a.kind === "image") return <img src={src} alt={a.name} loading="lazy" className="aspect-square w-full rounded-xl bg-ink object-cover" />;
  if (a.kind === "video") return <video src={src} controls preload="metadata" playsInline className="aspect-square w-full rounded-xl bg-black object-contain" />;
  return (
    <div className="flex aspect-square w-full flex-col items-center justify-center gap-3 rounded-xl bg-ink p-2">
      <Music size={36} className="text-brand-2" />
      <audio src={src} controls preload="none" className="w-full" />
    </div>
  );
}

export function AssetsPage() {
  const qc = useQueryClient();
  const input = useRef<HTMLInputElement>(null);
  const [kind, setKind] = useState<"" | MediaKind>("");
  const [q, setQ] = useState("");
  const [lines, setLines] = useState<UploadLine[]>([]);
  const [dragging, setDragging] = useState(false);
  const [fav, setFav] = useState(false);
  const [tag, setTag] = useState("");
  const [col, setCol] = useState("");
  const [open, setOpen] = useState<string | null>(null);
  const tags = useQuery({ queryKey: ["tags"], queryFn: () => api.get<{ items: Array<{ tag: string; n: number }> }>("/api/tags") });
  const cols = useQuery({ queryKey: ["collections"], queryFn: () => api.get<{ items: Array<{ id: string; name: string; n: number }> }>("/api/collections") });

  const params = new URLSearchParams();
  if (kind) params.set("kind", kind);
  if (q.trim()) params.set("q", q.trim());
  if (fav) params.set("favorite", "true");
  if (tag) params.set("tag", tag);
  if (col) params.set("collectionId", col);
  const { data, isLoading } = useQuery({
    queryKey: ["assets", kind, q.trim(), fav, tag, col],
    queryFn: () => api.get<{ items: AssetItem[] }>(`/api/assets?${params}`),
  });

  const archive = useMutation({
    mutationFn: (id: string) => api.post(`/api/assets/${id}/archive`),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ["assets"] }); void qc.invalidateQueries({ queryKey: ["dashboard"] }); },
  });

  const update = (key: string, patch: Partial<UploadLine>) => setLines((ls) => ls.map((l) => (l.key === key ? { ...l, ...patch } : l)));

  async function importFiles(files: FileList | File[]) {
    const list = Array.from(files);
    const entries = list.map((f, i) => ({ key: `${Date.now()}-${i}`, name: f.name, pct: 0, status: "upload" as const }));
    setLines((ls) => [...entries, ...ls]);
    // Un fichier à la fois : plus fiable sur une connexion mobile.
    for (const [i, file] of list.entries()) {
      const key = entries[i]!.key;
      try {
        const res = await uploadFile(file, (pct) => update(key, { pct }));
        update(key, { pct: 100, status: res.duplicate ? "dup" : "ok", message: res.duplicate ? `Déjà présent : « ${res.asset.name} »` : undefined });
      } catch (e) {
        update(key, { status: "error", message: e instanceof ApiError ? e.message : "Échec" });
      }
    }
    void qc.invalidateQueries({ queryKey: ["assets"] });
    void qc.invalidateQueries({ queryKey: ["dashboard"] });
  }

  return (
    <>
      <PageHeader title="Asset Vault" subtitle="Images, vidéos et sons" action={
        <button className="btn-primary" onClick={() => input.current?.click()}><Upload size={20} />Importer</button>
      } />
      <input ref={input} type="file" multiple hidden accept={ACCEPTED_EXTENSIONS.join(",")}
        onChange={(e) => { if (e.target.files?.length) void importFiles(e.target.files); e.target.value = ""; }} />

      <div
        onDragOver={(e) => { e.preventDefault(); setDragging(true); }}
        onDragLeave={() => setDragging(false)}
        onDrop={(e) => { e.preventDefault(); setDragging(false); if (e.dataTransfer.files.length) void importFiles(e.dataTransfer.files); }}
        className={`card mb-4 hidden border-dashed text-center text-muted md:block ${dragging ? "border-brand text-cream" : ""}`}
      >
        Glisse tes fichiers ici — PNG, JPG, WEBP, SVG, MP4, MOV, MP3, WAV, AAC, FLAC
      </div>

      {lines.length > 0 && (
        <ul className="card mb-4 space-y-3" aria-live="polite">
          {lines.slice(0, 8).map((l) => (
            <li key={l.key}>
              <div className="flex justify-between gap-2 text-sm">
                <span className="truncate">{l.name}</span>
                <span className={l.status === "error" ? "text-red-300" : l.status === "dup" ? "text-amber-300" : "text-muted"}>
                  {l.status === "upload" ? `${l.pct} %` : l.status === "ok" ? "Importé" : l.status === "dup" ? "Doublon" : "Refusé"}
                </span>
              </div>
              {l.status === "upload" && <div className="mt-1 h-1.5 rounded bg-line"><div className="h-full rounded bg-brand" style={{ width: `${l.pct}%` }} /></div>}
              {l.message && <p className="mt-1 text-xs text-muted">{l.message}</p>}
            </li>
          ))}
        </ul>
      )}

      <div className="mb-4 space-y-3">
        <label className="relative block">
          <Search size={20} className="pointer-events-none absolute left-4 top-1/2 -translate-y-1/2 text-muted" />
          <input className="input pl-12" placeholder="Rechercher par nom" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Rechercher" />
        </label>
        <div className="grid grid-cols-4 gap-2">
          {FILTERS.map((f) => (
            <button key={f.value} onClick={() => setKind(f.value)}
              className={`btn min-h-11 px-2 text-sm ${kind === f.value ? "bg-brand text-cream" : "border border-line"}`}>{f.label}</button>
          ))}
        </div>
        <div className="grid grid-cols-3 gap-2">
          <button aria-pressed={fav} onClick={() => setFav(!fav)} className={`btn min-h-11 px-2 text-sm ${fav ? "bg-brand text-cream" : "border border-line"}`}><Star size={16} />Favoris</button>
          <select aria-label="Filtrer par tag" className="input min-h-11" value={tag} onChange={(e) => setTag(e.target.value)}>
            <option value="">Tags</option>{tags.data?.items.map((t) => <option key={t.tag} value={t.tag}>{t.tag} ({t.n})</option>)}
          </select>
          <select aria-label="Filtrer par collection" className="input min-h-11" value={col} onChange={(e) => setCol(e.target.value)}>
            <option value="">Collections</option>{cols.data?.items.map((c) => <option key={c.id} value={c.id}>{c.name} ({c.n})</option>)}
          </select>
        </div>
      </div>

      {isLoading ? <p className="text-muted">Chargement…</p> : data?.items.length ? (
        <ul className="grid auto-rows-fr grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
          {data.items.map((a) => (
            <li key={a.id} className="card flex flex-col gap-2 p-2">
              <div className="relative">
                <Preview a={a} />
                <a aria-label={`Télécharger ${a.name}`} href={`/api/assets/${a.id}/versions/${a.latestVersion}/file`} download
                  className="glass absolute right-2 top-2 z-20 grid h-10 w-10 place-items-center rounded-xl text-cream"><Download size={18} /></a>
              </div>
              <div className="flex items-center justify-between gap-1 px-1">
                <span className="truncate text-sm font-medium" title={a.name}>{a.isFavorite && <Star size={14} className="mr-1 inline fill-brand-2 text-brand-2" />}{a.name}</span>
                <button aria-label={`Détails de ${a.name}`} className="shrink-0 rounded-lg p-2 text-muted hover:text-cream" onClick={() => setOpen(a.id)}><Info size={18} /></button>
                <button aria-label={`Archiver ${a.name}`} className="shrink-0 rounded-lg p-2 text-muted hover:text-cream"
                  onClick={() => { if (confirm(`Archiver « ${a.name} » ? Le fichier est conservé.`)) archive.mutate(a.id); }}>
                  <Archive size={18} />
                </button>
              </div>
            </li>
          ))}
        </ul>
      ) : (kind || q || fav || tag || col ? <p className="card text-muted">Aucun média pour ce filtre.</p> : <Empty icon={ImagePlus} title="Ton coffre est vide" text="Dépose ici tes images de référence, tes vidéos et tes sons. Chaque version est gardée intacte, pour toujours."
          action={<button className="btn-primary px-6" onClick={() => input.current?.click()}><ImagePlus size={18} />Choisir des fichiers</button>} />)}
      {open && <AssetDetailSheet id={open} onClose={() => setOpen(null)} />}
    </>
  );
}
