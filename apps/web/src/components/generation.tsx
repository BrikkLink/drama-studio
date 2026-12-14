/** Composants communs aux écrans de génération (même rendu sur le S26 et sur Chrome PC). */
import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "react-router";
import { AlertTriangle, Clapperboard, FlaskConical, Play } from "lucide-react";
import {
  ASPECT_LABELS, COST_NATURE_LABELS, GENERATION_STATUS_LABELS, type BudgetCheck, type CostNature, type GenerationDetail, type GenerationStatus,
} from "@drama/shared";
import { ApiError, api, errorMessage } from "../lib/api";
import { ErrorText } from "./ui";
import { VoicePicker } from "./voice-versions";

const STATUS_CLS: Record<GenerationStatus, string> = {
  queued: "bg-line text-muted", preparing: "bg-sky-500/20 text-sky-300", running: "bg-amber-500/20 text-amber-300",
  succeeded: "bg-emerald-500/20 text-emerald-300", failed: "bg-red-500/20 text-red-300", cancelled: "bg-line text-muted",
};
export function GenerationStatusBadge({ status }: { status: GenerationStatus }) {
  return <span data-testid="generation-status" className={`shrink-0 rounded-md px-2 py-1 text-xs font-semibold ${STATUS_CLS[status]}`}>{GENERATION_STATUS_LABELS[status]}</span>;
}
export function SimulatedBadge() {
  return <span className="inline-flex shrink-0 items-center gap-1 rounded-md bg-line px-2 py-1 text-xs font-semibold"><FlaskConical size={14} />SIMULÉ</span>;
}
export const formatMoney = (amount: number | null, nature: CostNature, currency = "EUR") =>
  amount === null ? "prix non communiqué" : `${amount.toLocaleString("fr-BE", { style: "currency", currency, minimumFractionDigits: 2, maximumFractionDigits: 4 })}${nature === "simulated" ? " (simulé)" : ""}`;

interface VideoSpecInfo {
  textToVideo: boolean; imageToVideo: boolean; durationsSec: number[]; defaultDurationSec: number;
  resolutions: string[]; defaultResolution: string; aspectRatios: string[]; defaultAspectRatio: string;
}
type VideoState = { duration_sec: number; resolution: string; aspect_ratio: string; video_mode: "auto" | "text" | "image" };

/** Options vidéo NORMALISÉES (mêmes pour tous les fournisseurs vidéo) : format, durée, résolution, point de départ. */
function VideoOptions({ spec, value, onChange, startImage }: {
  spec: VideoSpecInfo; value: VideoState; onChange: (v: VideoState) => void; startImage: { label: string } | null | undefined;
}) {
  const imageMode = value.video_mode === "image" || (value.video_mode === "auto" && Boolean(startImage));
  return (
    <fieldset className="space-y-3 rounded-xl border border-line p-3" data-testid="video-options">
      <legend className="flex items-center gap-2 px-1 font-semibold"><Clapperboard size={18} className="text-brand-2" />Vidéo</legend>
      <div className="grid gap-3 sm:grid-cols-2">
        <div>
          <label className="label" htmlFor="v-mode">Départ</label>
          <select id="v-mode" className="input" value={value.video_mode} onChange={(e) => onChange({ ...value, video_mode: e.target.value as VideoState["video_mode"] })}>
            <option value="auto">Automatique</option>
            {spec.textToVideo && <option value="text">Texte seul</option>}
            {spec.imageToVideo && <option value="image">Image de référence</option>}
          </select>
        </div>
        <div>
          <label className="label" htmlFor="v-aspect">Format</label>
          <select id="v-aspect" className="input" value={value.aspect_ratio} disabled={imageMode} onChange={(e) => onChange({ ...value, aspect_ratio: e.target.value })}>
            {spec.aspectRatios.map((a) => <option key={a} value={a}>{ASPECT_LABELS[a] ?? a}</option>)}
          </select>
        </div>
        <div>
          <label className="label" htmlFor="v-duration">Durée</label>
          <select id="v-duration" className="input" value={value.duration_sec} onChange={(e) => onChange({ ...value, duration_sec: Number(e.target.value) })}>
            {spec.durationsSec.map((d) => <option key={d} value={d}>{d} s</option>)}
          </select>
        </div>
        <div>
          <label className="label" htmlFor="v-res">Résolution</label>
          <select id="v-res" className="input" value={value.resolution} onChange={(e) => onChange({ ...value, resolution: e.target.value })}>
            {spec.resolutions.map((r) => <option key={r} value={r}>{r}</option>)}
          </select>
        </div>
      </div>
      <p className="text-sm text-muted" data-testid="video-start">
        {imageMode
          ? (startImage ? `Image de départ : ${startImage.label} (référence validée, envoyée en copie, jamais modifiée). Le format suit cette image.` : "Aucune image de référence validée disponible.")
          : "Départ : texte seul (aucune image envoyée)."}
      </p>
    </fieldset>
  );
}

interface Estimate {
  startImage?: { assetId: string; assetVersion: number; label: string } | null;
  simulated: boolean; nature: CostNature; estimate: { amount: number; currency: string; unit: string; quantity: number } | null;
  budgets: BudgetCheck[]; blocked: boolean; message: string | null; warnings: string[];
}

/** Lancer une génération depuis un aperçu complet : estimation, budgets, confirmation. Une clé par intention (pas de doublon). */
export function LaunchGeneration({ context }: { context: Record<string, unknown> }) {
  const navigate = useNavigate();
  const [est, setEst] = useState<Estimate | null>(null);
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [overBudget, setOverBudget] = useState<string | null>(null);
  const models = useQuery({ queryKey: ["provider-models"], queryFn: () => api.get<{ items: Array<{ adapterId: string; modelId: string; capabilities: { video?: VideoSpecInfo; voice?: unknown } }> }>("/api/providers/models") });
  const caps = models.data?.items.find((m) => `${m.adapterId}/${m.modelId}` === context.model)?.capabilities;
  const spec = caps?.video;
  // Phase 4.6 : modèle de voix → la voix du personnage (version en service, ou un brouillon à écouter).
  const isVoice = Boolean(caps?.voice);
  const [voice, setVoice] = useState<{ voiceId: string; versionId?: string } | null>(null);
  const [video, setVideo] = useState<VideoState | null>(null);
  useEffect(() => {
    if (spec && !video) setVideo({ duration_sec: spec.defaultDurationSec, resolution: spec.defaultResolution, aspect_ratio: spec.defaultAspectRatio, video_mode: "auto" });
  }, [spec, video]);
  const body = () => ({ ...context, ...(isVoice && voice ? { voice } : {}), ...(spec && video ? { video: {
    duration_sec: video.duration_sec, resolution: video.resolution, aspect_ratio: video.aspect_ratio, ...(video.video_mode !== "auto" ? { video_mode: video.video_mode } : {}),
  } } : {}) });

  const estimate = async () => {
    setError(null); setOverBudget(null); setBusy(true);
    try {
      setEst(await api.post<Estimate>("/api/generations/estimate", body()));
      setKey(crypto.randomUUID()); // une clé pour CETTE intention de lancement : un double appui ne crée rien de plus
    } catch (e) { setEst(null); setError(errorMessage(e)); } finally { setBusy(false); }
  };
  // Options vidéo modifiées après l'estimation : nouvelle estimation (et nouvelle clé : c'est une autre demande).
  const videoKey = JSON.stringify([video, voice]);
  useEffect(() => { if (est) void estimate(); }, [videoKey]); // eslint-disable-line react-hooks/exhaustive-deps
  const launch = async (confirmBudgetOverride = false) => {
    setError(null); setBusy(true);
    try {
      const r = await api.post<{ generation: GenerationDetail }>("/api/generations", { ...body(), idempotencyKey: key, confirmBudgetOverride });
      navigate(`/production/${r.generation.id}`);
    } catch (e) {
      if (e instanceof ApiError && e.code === "budget_exceeded") setOverBudget(e.message);
      else setError(errorMessage(e));
    } finally { setBusy(false); }
  };

  const options = spec && video ? <VideoOptions spec={spec} value={video} onChange={setVideo} startImage={est?.startImage} />
    : isVoice ? <VoicePicker characterId={(context.characterId as string | undefined) ?? null} value={voice} onChange={setVoice} /> : null;
  if (!est) return (
    <>
      {options}
      <button className="btn-primary w-full" disabled={busy || (isVoice && !voice)} onClick={() => void estimate()}><Play size={20} />Lancer la génération…</button>
      <ErrorText error={error} />
    </>
  );
  return (
    <div className="space-y-3 rounded-xl border border-brand p-3" data-testid="launch-panel">
      {options}
      <div className="flex items-center justify-between gap-2">
        <p className="font-semibold">Coût estimé : {formatMoney(est.estimate?.amount ?? null, est.nature, est.estimate?.currency)}</p>
        {est.simulated && <SimulatedBadge />}
      </div>
      {est.simulated
        ? <p className="text-sm text-muted">Fournisseur simulé : aucun appel externe, aucun crédit consommé, aucune dépense réelle.</p>
        : <p className="text-sm text-amber-200">Fournisseur réel : cette génération peut consommer des crédits ou être facturée.</p>}
      {est.budgets.map((b) => (
        <p key={b.budgetId} className={`text-sm ${b.exceeded ? "text-red-300" : "text-muted"}`}>
          Budget {b.scope === "user" ? "du compte" : b.scope === "project" ? `projet « ${b.targetName} »` : `épisode « ${b.targetName} »`} ({COST_NATURE_LABELS[b.nature].toLowerCase()}) :
          {" "}{b.currencyMismatch ? `devise différente (${est.estimate?.currency} ≠ ${b.currency}), confirmation requise` : `${b.projected === null ? "?" : b.projected.toFixed(2)} / ${b.limit.toFixed(2)} ${b.currency === "USD" ? "$" : "€"}`}
        </p>
      ))}
      {overBudget && (
        <p role="alert" className="flex gap-2 rounded-xl bg-red-500/15 p-3 text-sm text-red-300"><AlertTriangle size={18} className="shrink-0" />{overBudget}</p>
      )}
      <ErrorText error={error} />
      <div className="grid grid-cols-2 gap-2">
        <button className="btn-ghost" disabled={busy} onClick={() => { setEst(null); setOverBudget(null); }}>Annuler</button>
        {overBudget
          ? <button className="btn-primary" disabled={busy} onClick={() => void launch(true)}>Dépasser le budget</button>
          : <button className="btn-primary" disabled={busy} onClick={() => void launch(false)}><Play size={20} />Confirmer</button>}
      </div>
    </div>
  );
}
