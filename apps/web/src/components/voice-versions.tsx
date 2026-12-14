/**
 * Phase 4.6 — fiche vocale VERSIONNÉE (Character Vault).
 * Le moteur, la voix, la langue, l'accent et la licence viennent du catalogue DÉCLARÉ par le moteur ; seuls les
 * réglages que le moteur prend en charge sont proposés. Une version validée est figée ; la voix « en service »
 * ne change que sur un choix explicite.
 */
import { useMemo, useState, type FormEvent } from "react";
import { useQuery } from "@tanstack/react-query";
import { AlertTriangle, BadgeCheck, Plus } from "lucide-react";
import type { VoiceVersionInfo } from "@drama/shared";
import { api, errorMessage, fileUrl } from "../lib/api";
import { ErrorText, Sheet } from "./ui";

interface DeclaredVoice {
  id: string; label: string; language: string; accent: string | null; gender: "female" | "male" | null; quality: string | null;
  license: VoiceVersionInfo["license"] | null;
}
interface Range { min: number; max: number; step: number; default: number }
interface VoiceSpecInfo {
  voices: DeclaredVoice[];
  params: { speed?: Range; variation?: Range };
  notExposed: Array<{ name: string; reason: string }>;
}
interface VoiceModel { adapterId: string; modelId: string; label: string; simulated: boolean; capabilities: { voice?: VoiceSpecInfo } }

const PARAM_LABELS: Record<string, string> = { speed: "Débit", variation: "Variation" };

export function licenseLine(l: VoiceVersionInfo["license"]) {
  return `Licence ${l.id}${l.status === "partial" ? " (à confirmer)" : ""}`;
}

export function useVoiceModels() {
  const q = useQuery({ queryKey: ["provider-models"], queryFn: () => api.get<{ items: VoiceModel[] }>("/api/providers/models") });
  return useMemo(() => (q.data?.items ?? []).filter((m) => m.capabilities.voice), [q.data]);
}

/** Bloc « versions » d'une voix (dans la carte de la voix). */
export function VoiceVersions({ characterId, voiceId, versions, cloned, onChange }: {
  characterId: string; voiceId: string; versions: VoiceVersionInfo[]; cloned: boolean; onChange: () => void;
}) {
  const [creating, setCreating] = useState(false);
  const [validating, setValidating] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const base = `/api/characters/${characterId}/voices/${voiceId}`;
  const current = versions.find((v) => v.isCurrent) ?? null;
  const act = async (fn: () => Promise<unknown>) => {
    setBusy(true); setError(null);
    try { await fn(); onChange(); } catch (e) { setError(errorMessage(e)); } finally { setBusy(false); }
  };
  return (
    <div className="space-y-2 rounded-xl border border-line p-3" data-testid="voice-versions">
      {current ? (
        <p className="flex items-start gap-2 text-sm" data-testid="voice-current">
          <BadgeCheck size={18} className="mt-0.5 shrink-0 text-emerald-300" />
          <span>En service sur tous les épisodes : <strong>version {current.version}</strong> · {current.adapterId} · {current.voiceKey} · {current.language}
            {current.params.speed !== undefined ? ` · débit ×${current.params.speed}` : ""}{current.params.variation !== undefined ? ` · variation ${current.params.variation}` : ""}</span>
        </p>
      ) : <p className="text-sm text-muted">Aucune version validée : cette voix ne peut pas encore servir aux générations.</p>}
      <ul className="space-y-2">
        {versions.slice().reverse().map((v) => (
          <li key={v.id} className="space-y-2 rounded-lg bg-ink p-2 text-sm" data-testid="voice-version">
            <p className="flex flex-wrap items-center gap-2">
              <span className="font-semibold">v{v.version}</span>
              <span className={`rounded-md px-2 py-0.5 text-xs ${v.status === "validated" ? "bg-emerald-500/20 text-emerald-200" : v.status === "rejected" ? "bg-line text-muted" : "bg-amber-500/20 text-amber-200"}`}>
                {v.status === "validated" ? "Validée · figée" : v.status === "rejected" ? "Rejetée" : "Brouillon"}</span>
              {v.isCurrent && <span className="rounded-md bg-brand/20 px-2 py-0.5 text-xs text-brand-2">En service</span>}
            </p>
            <p className="text-muted">{v.adapterId}/{v.modelId} · {v.voiceKey} · {v.language}{v.accent ? ` · accent ${v.accent}` : ""}
              {v.params.speed !== undefined ? ` · débit ×${v.params.speed}` : ""}{v.params.variation !== undefined ? ` · variation ${v.params.variation}` : ""}</p>
            <p className={v.license.status === "partial" || v.license.warnings.length ? "text-amber-200" : "text-muted"} data-testid="voice-license">{licenseLine(v.license)} — {v.license.appliesTo}</p>
            {v.sample && <audio src={fileUrl(v.sample.assetId, v.sample.version)} controls preload="none" className="w-full" />}
            {v.status === "draft" && validating !== v.id && (
              <div className="grid grid-cols-2 gap-2">
                <button className="btn-ghost text-sm" disabled={busy} onClick={() => setValidating(v.id)}>Valider…</button>
                <button className="btn-ghost text-sm" disabled={busy} onClick={() => { if (window.confirm(`Rejeter la version ${v.version} ?`)) void act(() => api.post(`${base}/versions/${v.id}/reject`, {})); }}>Rejeter</button>
              </div>
            )}
            {v.status === "draft" && validating === v.id && (
              <div className="space-y-2 rounded-lg border border-line p-2" data-testid="voice-validate">
                <p>Une version validée est figée définitivement.{current ? ` La version ${current.version} est en service.` : " Elle sera mise en service."}</p>
                <button className="btn-primary w-full text-sm" disabled={busy} onClick={() => act(() => api.post(`${base}/versions/${v.id}/validate`, { makeCurrent: true })).then(() => setValidating(null))}>
                  {current ? "Valider et mettre en service" : "Valider"}</button>
                {current && <button className="btn-ghost w-full text-sm" disabled={busy} onClick={() => act(() => api.post(`${base}/versions/${v.id}/validate`, { makeCurrent: false })).then(() => setValidating(null))}>
                  Valider sans la mettre en service</button>}
                <button className="btn-ghost w-full text-sm" onClick={() => setValidating(null)}>Annuler</button>
              </div>
            )}
            {v.status === "validated" && !v.isCurrent && (
              <button className="btn-ghost w-full text-sm" disabled={busy}
                onClick={() => { if (window.confirm(`Mettre la version ${v.version} en service pour les prochaines générations ? Les générations passées gardent leur version.`)) void act(() => api.post(`${base}/current`, { versionId: v.id })); }}>
                Mettre en service</button>
            )}
          </li>
        ))}
      </ul>
      {cloned
        ? <p className="text-sm text-muted">Voix clonée : aucun clonage n'est pris en charge, pas de version possible.</p>
        : <button className="btn-ghost w-full text-sm" onClick={() => setCreating(true)}><Plus size={18} />Nouvelle version</button>}
      <ErrorText error={error} />
      {creating && <VoiceVersionForm base={base} basedOn={current} onClose={() => setCreating(false)} onSaved={() => { setCreating(false); onChange(); }} />}
    </div>
  );
}

function VoiceVersionForm({ base, basedOn, onClose, onSaved }: { base: string; basedOn: VoiceVersionInfo | null; onClose: () => void; onSaved: () => void }) {
  const models = useVoiceModels();
  const [model, setModel] = useState(basedOn ? `${basedOn.adapterId}/${basedOn.modelId}` : "");
  const m = models.find((x) => `${x.adapterId}/${x.modelId}` === model) ?? null;
  const spec = m?.capabilities.voice ?? null;
  const [voiceKey, setVoiceKey] = useState(basedOn?.voiceKey ?? "");
  const voice = spec?.voices.find((v) => v.id === voiceKey) ?? null;
  const [params, setParams] = useState<Record<string, number>>(basedOn ? { ...basedOn.params } as Record<string, number> : {});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault(); setBusy(true); setError(null);
    // N'envoyer que les réglages que CE moteur déclare.
    const kept = Object.fromEntries(Object.entries(params).filter(([k]) => spec?.params[k as "speed" | "variation"]));
    try {
      await api.post(`${base}/versions`, { model, voiceKey, params: kept, ...(basedOn ? { basedOnVersionId: basedOn.id } : {}) });
      onSaved();
    } catch (err) { setError(errorMessage(err)); } finally { setBusy(false); }
  };
  return (
    <Sheet title="Nouvelle version de la voix" onClose={onClose}>
      <form onSubmit={submit} className="space-y-3" data-testid="voice-version-form">
        <label className="grid gap-1">Moteur vocal
          <select className="input" value={model} required onChange={(e) => { setModel(e.target.value); setVoiceKey(""); setParams({}); }} aria-label="Moteur vocal">
            <option value="">Choisir…</option>
            {models.map((x) => <option key={`${x.adapterId}/${x.modelId}`} value={`${x.adapterId}/${x.modelId}`}>{x.label}{x.simulated ? " (simulé)" : ""}</option>)}
          </select>
        </label>
        {spec && (
          <label className="grid gap-1">Voix (langue et accent déclarés par le moteur)
            <select className="input" value={voiceKey} required onChange={(e) => setVoiceKey(e.target.value)} aria-label="Voix">
              <option value="">Choisir…</option>
              {spec.voices.map((v) => (
                <option key={v.id} value={v.id} disabled={!v.license}>
                  {v.label} · {v.language}{v.accent ? ` · accent ${v.accent}` : ""}{v.license ? ` · ${v.license.id}` : " · licence inconnue (indisponible)"}
                </option>
              ))}
            </select>
          </label>
        )}
        {voice?.license && (
          <div className={`space-y-1 rounded-xl p-3 text-sm ${voice.license.status === "partial" || voice.license.warnings.length ? "bg-amber-500/10" : "bg-ink"}`} data-testid="voice-license-detail">
            <p className="font-semibold">{licenseLine(voice.license)}</p>
            <p className="text-muted">Porte sur : {voice.license.appliesTo}. Lue le {new Date(voice.license.checkedAt).toLocaleDateString("fr-BE")}.</p>
            {voice.license.attribution && <p>Mention à reprendre : {voice.license.attribution}</p>}
            {voice.license.warnings.map((w) => <p key={w} className="flex gap-2 text-amber-200"><AlertTriangle size={16} className="mt-0.5 shrink-0" />{w}</p>)}
          </div>
        )}
        {spec && (["speed", "variation"] as const).filter((k) => spec.params[k]).map((k) => {
          const r = spec.params[k]!;
          const v = params[k] ?? r.default;
          return (
            <label key={k} className="grid gap-1">{PARAM_LABELS[k]} : {v}
              <input type="range" min={r.min} max={r.max} step={r.step} value={v} aria-label={PARAM_LABELS[k]}
                onChange={(e) => setParams({ ...params, [k]: Number(e.target.value) })} className="h-11 accent-[#c8501e]" />
            </label>
          );
        })}
        {spec && (
          <div className="text-sm text-muted" data-testid="voice-unsupported">
            <p>Non pris en charge par ce moteur : {(["timbre", "émotions"] as const).join(", ")}{spec.params.variation ? "" : ", variation"}.</p>
            {spec.notExposed.map((n) => <p key={n.name}>Non proposé : {n.name} — {n.reason}</p>)}
          </div>
        )}
        <ErrorText error={error} />
        <button className="btn-primary w-full" disabled={busy || !voice}>{busy ? "Enregistrement…" : "Créer la version (brouillon)"}</button>
      </form>
    </Sheet>
  );
}

/** Choix de la voix du personnage au lancement d'une génération de voix. */
export function VoicePicker({ characterId, value, onChange }: { characterId: string | null; value: { voiceId: string; versionId?: string } | null; onChange: (v: { voiceId: string; versionId?: string } | null) => void }) {
  const q = useQuery({
    queryKey: ["character", characterId], enabled: Boolean(characterId),
    queryFn: () => api.get<{ voices: Array<{ id: string; name: string; currentVersionId: string | null; versions: VoiceVersionInfo[] }> }>(`/api/characters/${characterId}`),
  });
  if (!characterId) return <p className="text-sm text-amber-200" data-testid="voice-picker">Une voix appartient à un personnage : choisis d'abord le personnage.</p>;
  const voices = q.data?.voices ?? [];
  const options = voices.flatMap((v) => [
    ...(v.currentVersionId ? [{ key: v.id, label: `${v.name} — version en service (v${v.versions.find((x) => x.isCurrent)?.version})`, value: { voiceId: v.id } }] : []),
    ...v.versions.filter((x) => x.status === "draft").map((x) => ({ key: `${v.id}:${x.id}`, label: `${v.name} — essai du brouillon v${x.version}`, value: { voiceId: v.id, versionId: x.id } })),
  ]);
  const cur = value ? (value.versionId ? `${value.voiceId}:${value.versionId}` : value.voiceId) : "";
  return (
    <label className="grid gap-1" data-testid="voice-picker">Voix du personnage
      <select className="input" value={cur} aria-label="Voix du personnage" onChange={(e) => onChange(options.find((o) => o.key === e.target.value)?.value ?? null)}>
        <option value="">Choisir…</option>
        {options.map((o) => <option key={o.key} value={o.key}>{o.label}</option>)}
      </select>
      {options.length === 0 && <span className="text-sm text-muted">Aucune voix utilisable : crée et valide une version dans la fiche du personnage.</span>}
    </label>
  );
}
