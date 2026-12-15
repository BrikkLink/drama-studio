/**
 * Phase 7 — Sound Lab : bibliothèque sonore (musique, ambiances, bruitages, dialogues) rangée par catégorie,
 * nettoyage d'un fichier audio par le worker média (bruit, graves, aigus, silences, volume). Le mixage se fait
 * dans le Final Cut. Les voix des personnages se règlent dans leur fiche (aucun clonage vocal).
 */
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router";
import { Plus, Sparkles, Star } from "lucide-react";
import { ASSET_CATEGORY_LABELS, MEDIA_JOB_STATUS_LABELS } from "@drama/shared";
import { api, errorMessage, fileUrl } from "../lib/api";
import { AssetPicker } from "../components/AssetPicker";
import { PageHeader } from "../components/PageHeader";
import { ErrorText } from "../components/ui";
import type { MediaJob } from "./MediaPage";

const TABS = ["music", "ambiance", "sfx", "dialogue", "none"] as const;
type Tab = (typeof TABS)[number];
const TAB_LABEL: Record<Tab, string> = { music: "Musique", ambiance: "Ambiances", sfx: "Bruitages", dialogue: "Dialogues", none: "À ranger" };
interface Item { id: string; name: string; category: string | null; isFavorite: boolean; latestVersion: number }

export function SoundLabPage() {
  const qc = useQueryClient();
  const [tab, setTab] = useState<Tab>("music");
  const [picking, setPicking] = useState<null | "import" | "clean">(null);
  const [src, setSrc] = useState<{ id: string; name: string } | null>(null);
  const [opt, setOpt] = useState({ denoise: true, highpassHz: 80, lowpassHz: 0, trimSilence: false, normalize: true });
  const [error, setError] = useState<string | null>(null);
  const list = useQuery({ queryKey: ["sound", tab], queryFn: () => api.get<{ items: Item[] }>(`/api/assets?kind=audio${tab === "none" ? "" : `&category=${tab}`}`) });
  const jobs = useQuery({
    queryKey: ["media-jobs", "clean"], queryFn: () => api.get<{ items: MediaJob[] }>("/api/media-jobs?limit=30"),
    refetchInterval: (x) => (x.state.data?.items.some((j) => j.op === "clean_audio" && ["pending", "running"].includes(j.status)) ? 1500 : false),
  });
  const items = (list.data?.items ?? []).filter((a) => (tab === "none" ? !a.category : true));
  const patch = async (id: string, body: Record<string, unknown>) => {
    setError(null);
    try { await api.patch(`/api/assets/${id}`, body); await qc.invalidateQueries({ queryKey: ["sound"] }); } catch (e) { setError(errorMessage(e)); }
  };
  return (
    <>
      <PageHeader title="Sound Lab" subtitle="Ta bibliothèque sonore et le nettoyage des sons. Le mixage se fait dans le Final Cut." />
      <section className="card mb-4 space-y-3" aria-labelledby="lib-title">
        <h2 id="lib-title" className="text-lg font-semibold">Bibliothèque</h2>
        <div className="grid grid-cols-3 gap-2 sm:grid-cols-5" role="tablist">
          {TABS.map((t) => <button key={t} role="tab" aria-selected={tab === t} className={`btn min-h-11 text-sm ${tab === t ? "bg-brand text-cream" : "border border-line"}`} onClick={() => setTab(t)}>{TAB_LABEL[t]}</button>)}
        </div>
        <ul className="space-y-2">
          {items.map((a) => (
            <li key={a.id} className="rounded-xl border border-line p-3" data-testid="sound">
              <div className="flex items-center justify-between gap-2">
                <p className="min-w-0 truncate font-medium">{a.name}</p>
                <button aria-label={a.isFavorite ? `Retirer ${a.name} des favoris` : `Mettre ${a.name} en favori`} className="flex min-h-11 min-w-11 items-center justify-center" onClick={() => void patch(a.id, { isFavorite: !a.isFavorite })}>
                  <Star size={20} className={a.isFavorite ? "fill-brand-2 text-brand-2" : "text-muted"} /></button>
              </div>
              <audio controls preload="none" className="mt-2 w-full" src={fileUrl(a.id, a.latestVersion)} aria-label={`Écouter ${a.name}`} />
              <select aria-label={`Catégorie de ${a.name}`} className="input mt-2" value={a.category ?? ""} onChange={(e) => void patch(a.id, { category: e.target.value || null })}>
                <option value="">Non rangé</option>{(["music", "ambiance", "sfx", "dialogue"] as const).map((c) => <option key={c} value={c}>{ASSET_CATEGORY_LABELS[c]}</option>)}
              </select>
            </li>
          ))}
          {items.length === 0 && <p className="text-muted">Rien dans « {TAB_LABEL[tab]} ».</p>}
        </ul>
        <button className="btn-ghost min-h-12 w-full" onClick={() => setPicking("import")}><Plus size={18} />Importer un son{tab !== "none" ? ` (${TAB_LABEL[tab]})` : ""}</button>
      </section>

      <section className="card mb-4 space-y-3" aria-labelledby="clean-title">
        <h2 id="clean-title" className="text-lg font-semibold">Nettoyage</h2>
        <p className="text-sm text-muted">Crée un NOUVEAU fichier propre ; l'original reste intact.</p>
        <button className="btn-ghost min-h-12 w-full justify-start" onClick={() => setPicking("clean")}>{src ? src.name : "Choisir un son…"}</button>
        <div className="grid gap-2 sm:grid-cols-2">
          <label className="flex min-h-12 items-center gap-2 text-sm"><input type="checkbox" className="h-6 w-6 accent-[#c8501e]" checked={opt.denoise} onChange={(e) => setOpt({ ...opt, denoise: e.target.checked })} />Réduire le bruit de fond</label>
          <label className="flex min-h-12 items-center gap-2 text-sm"><input type="checkbox" className="h-6 w-6 accent-[#c8501e]" checked={opt.normalize} onChange={(e) => setOpt({ ...opt, normalize: e.target.checked })} />Volume normalisé</label>
          <label className="flex min-h-12 items-center gap-2 text-sm"><input type="checkbox" className="h-6 w-6 accent-[#c8501e]" checked={opt.trimSilence} onChange={(e) => setOpt({ ...opt, trimSilence: e.target.checked })} />Couper les silences du début et de la fin</label>
          <div><label className="label" htmlFor="hp">Graves (souffle, vent)</label>
            <select id="hp" className="input" value={opt.highpassHz} onChange={(e) => setOpt({ ...opt, highpassHz: Number(e.target.value) })}><option value={0}>Garder</option><option value={80}>Couper sous 80 Hz</option><option value={120}>Couper sous 120 Hz</option></select></div>
        </div>
        <button className="btn-primary min-h-12 w-full" disabled={!src} onClick={() => void (async () => {
          setError(null);
          try { await api.post("/api/media-jobs", { idempotencyKey: crypto.randomUUID(), spec: { op: "clean_audio", source: { assetId: src!.id }, options: opt } }); await qc.invalidateQueries({ queryKey: ["media-jobs"] }); } catch (e) { setError(errorMessage(e)); }
        })()}><Sparkles size={18} />Nettoyer</button>
        <ul className="space-y-2">
          {jobs.data?.items.filter((j) => j.op === "clean_audio").map((j) => (
            <li key={j.id} className="rounded-xl border border-line p-3 text-sm" data-testid="clean-job">
              <p className="font-medium">Nettoyage · {MEDIA_JOB_STATUS_LABELS[j.status]}</p>
              {j.lastErrorMessage && j.status !== "completed" && <p className="text-amber-200">{j.lastErrorMessage}</p>}
              {j.output && <audio controls preload="metadata" className="mt-2 w-full" src={fileUrl(j.output.id, j.output.version)} aria-label="Son nettoyé" />}
            </li>
          ))}
        </ul>
      </section>

      <section className="card mb-4 text-sm" aria-label="Voix">
        <p>Les <b>voix des personnages</b> (versions figées, licences) se règlent dans chaque <Link className="text-brand-2 underline" to="/characters">fiche personnage</Link>. Aucun clonage vocal.</p>
      </section>
      <ErrorText error={error} />
      {picking === "import" && <AssetPicker kind="audio" title="Importer un son" onClose={() => setPicking(null)} onPick={async (id) => { if (tab !== "none") await patch(id, { category: tab }); else await qc.invalidateQueries({ queryKey: ["sound"] }); }} />}
      {picking === "clean" && <AssetPicker kind="audio" title="Son à nettoyer" onClose={() => setPicking(null)} onPick={(id, name) => setSrc({ id, name })} />}
    </>
  );
}
