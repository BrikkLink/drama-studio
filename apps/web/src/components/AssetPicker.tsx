import { useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Film, Music, Upload } from "lucide-react";
import type { MediaKind } from "@drama/shared";
import { api, errorMessage, fileUrl, uploadFile } from "../lib/api";
import { ErrorText, Sheet } from "./ui";

interface AssetItem { id: string; name: string; kind: MediaKind; latestVersion: number }

const ACCEPT: Record<"image" | "audio" | "video", string> = {
  image: ".png,.jpg,.jpeg,.webp,.svg",
  audio: ".mp3,.wav,.aac,.flac",
  video: ".mp4,.mov",
};

/**
 * Choisir un fichier : importer un nouveau fichier dans l'Asset Vault, ou réutiliser un média existant.
 * Dans les deux cas on renvoie l'identifiant de la ressource : aucun fichier n'est copié.
 */
export function AssetPicker({ kind, title, onPick, onClose }: {
  kind: "image" | "audio" | "video"; title: string; onPick: (assetId: string, name: string) => Promise<void> | void; onClose: () => void;
}) {
  const qc = useQueryClient();
  const input = useRef<HTMLInputElement>(null);
  const [tab, setTab] = useState<"upload" | "vault">("upload");
  const [progress, setProgress] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [q, setQ] = useState("");
  const vault = useQuery({
    queryKey: ["assets", kind, q.trim()],
    queryFn: () => api.get<{ items: AssetItem[] }>(`/api/assets?kind=${kind}${q.trim() ? `&q=${encodeURIComponent(q.trim())}` : ""}`),
    enabled: tab === "vault",
  });

  async function pick(assetId: string, name = "") {
    setBusy(true);
    setError(null);
    try {
      await onPick(assetId, name);
      onClose();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  async function onFile(file: File) {
    setError(null);
    setProgress(0);
    try {
      const res = await uploadFile(file, setProgress);
      void qc.invalidateQueries({ queryKey: ["assets"] });
      void qc.invalidateQueries({ queryKey: ["dashboard"] });
      await pick(res.asset.id, res.asset.name ?? file.name); // doublon : on réutilise le fichier déjà présent
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setProgress(null);
    }
  }

  return (
    <Sheet title={title} onClose={onClose}>
      <div className="mb-4 grid grid-cols-2 gap-2">
        {(["upload", "vault"] as const).map((t) => (
          <button key={t} className={`btn min-h-11 text-sm ${tab === t ? "bg-brand text-cream" : "border border-line"}`} onClick={() => setTab(t)}>
            {t === "upload" ? "Nouveau fichier" : "Depuis l'Asset Vault"}
          </button>
        ))}
      </div>

      {tab === "upload" ? (
        <div className="space-y-3">
          <input ref={input} type="file" hidden accept={ACCEPT[kind]}
            onChange={(e) => { const f = e.target.files?.[0]; if (f) void onFile(f); e.target.value = ""; }} />
          <button className="btn-primary w-full" disabled={progress !== null || busy} onClick={() => input.current?.click()}>
            <Upload size={20} />{progress !== null ? `Envoi… ${progress} %` : kind === "image" ? "Choisir une photo" : kind === "video" ? "Choisir une vidéo" : "Choisir un fichier audio"}
          </button>
          {progress !== null && <div className="h-1.5 rounded bg-line"><div className="h-full rounded bg-brand" style={{ width: `${progress}%` }} /></div>}
          <p className="text-sm text-muted">Le fichier est rangé dans l'Asset Vault. S'il y est déjà, il est réutilisé tel quel.</p>
        </div>
      ) : (
        <div className="space-y-3">
          <input className="input" placeholder="Rechercher" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Rechercher un média" />
          {vault.isLoading ? <p className="text-muted">Chargement…</p> : vault.data?.items.length ? (
            <ul className="grid auto-rows-fr grid-cols-3 gap-2 sm:grid-cols-4">
              {vault.data.items.map((a) => (
                <li key={a.id}>
                  <button disabled={busy} onClick={() => void pick(a.id, a.name)} title={a.name}
                    className="group relative flex h-full w-full flex-col gap-1 rounded-xl border border-line p-1 text-left hover:border-brand">
                    {kind === "image"
                      ? <img src={fileUrl(a.id, a.latestVersion)} alt={a.name} loading="lazy" className="aspect-square w-full rounded-lg bg-panel object-cover" />
                      : <span className="flex aspect-square w-full items-center justify-center rounded-lg bg-panel">{kind === "video" ? <Film className="text-brand-2" /> : <Music className="text-brand-2" />}</span>}
                    <span className="truncate px-1 text-xs">{a.name}</span>
                    <Check size={18} className="absolute right-2 top-2 hidden rounded-full bg-brand p-0.5 group-hover:block" />
                  </button>
                </li>
              ))}
            </ul>
          ) : <p className="text-muted">Aucun média de ce type.</p>}
        </div>
      )}
      <div className="mt-3"><ErrorText error={error} /></div>
    </Sheet>
  );
}
