import { useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, ArrowLeft, FlaskConical, KeyRound, PlugZap, ShieldCheck, ShieldOff } from "lucide-react";
import { Link } from "react-router";
import {
  GENERATION_KIND_LABELS, PROVIDER_STATUS_LABELS, type ProviderAccountInfo, type ProviderAdapterInfo, type ProviderAccountStatus,
} from "@drama/shared";
import { api, errorMessage } from "../lib/api";
import { PageHeader } from "../components/PageHeader";
import { ErrorText } from "../components/ui";

interface ListResponse { encryption: "ready" | "not_configured"; adapters: ProviderAdapterInfo[] }
interface CheckResponse { account: ProviderAccountInfo; check?: { ok: boolean; error?: { code: string; message: string } } }

const STATUS_CLS: Record<ProviderAccountStatus, string> = {
  not_configured: "bg-line text-muted",
  active: "bg-emerald-500/20 text-emerald-300",
  error: "bg-red-500/20 text-red-300",
  quota_exhausted: "bg-amber-500/20 text-amber-300",
};
const ERROR_LABELS: Record<string, string> = {
  auth_invalid: "Clé refusée par le fournisseur",
  credential_unreadable: "Clé illisible sur ce serveur : enregistre-la à nouveau",
  master_key_lost: "Clé perdue lors d'un changement de clé maîtresse : enregistre-la à nouveau",
  provider_5xx: "Fournisseur en panne au dernier test",
  quota_exhausted: "Quota épuisé pour le moment",
};

export function ProvidersPage() {
  const list = useQuery({ queryKey: ["providers"], queryFn: () => api.get<ListResponse>("/api/providers") });
  return (
    <>
      <Link to="/settings" className="mb-3 inline-flex min-h-12 items-center gap-2 text-muted hover:text-cream"><ArrowLeft size={20} />Réglages</Link>
      <PageHeader title="Fournisseurs IA" subtitle="Clés API chiffrées sur le serveur, jamais renvoyées ni affichées." />
      {list.data?.encryption === "not_configured" && (
        <p role="alert" className="mb-4 rounded-xl bg-red-500/15 p-3 text-sm text-red-300">
          Le chiffrement n'est pas configuré sur ce serveur : aucune clé ne peut être enregistrée.
        </p>
      )}
      {list.isError && <ErrorText error={errorMessage(list.error)} />}
      {list.data && list.data.adapters.length === 0 && (
        <section className="card text-sm text-muted">
          Aucun fournisseur n'est encore intégré sur ce serveur. Les premiers vrais fournisseurs (Cloudflare, PixVerse, Piper) arrivent aux étapes 4.4 à 4.6.
        </section>
      )}
      <div className="grid items-stretch gap-3 lg:grid-cols-2">
        {list.data?.adapters.map((a) => <ProviderCard key={a.id} adapter={a} canSave={list.data.encryption === "ready"} />)}
      </div>
    </>
  );
}

function ProviderCard({ adapter, canSave }: { adapter: ProviderAdapterInfo; canSave: boolean }) {
  const qc = useQueryClient();
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const account = adapter.account;
  const status: ProviderAccountStatus = account?.status ?? "not_configured";
  // Phase 4.6 : moteur LOCAL (voix) — aucune clé à saisir, aucun appel réseau, aucun coût.
  const local = adapter.auth === "none";
  const refresh = () => qc.invalidateQueries({ queryKey: ["providers"] });
  const onDone = (r: CheckResponse) => {
    setError(null);
    // Un échec de vérification est déjà affiché en rouge par l'état du compte : pas de doublon.
    setNote(r.check ? (r.check.ok ? "Connexion vérifiée." : null) : "Clé révoquée.");
    void refresh();
  };
  const onFail = (e: unknown) => { setNote(null); setError(errorMessage(e)); };

  const save = useMutation({
    mutationFn: (fields: { apiKey: string; accountId?: string }) => account
      ? api.post<CheckResponse>(`/api/provider-accounts/${account.id}/credentials`, fields)
      : api.post<CheckResponse>("/api/provider-accounts", { adapterId: adapter.id, ...fields }),
    onSuccess: onDone, onError: onFail,
  });
  const check = useMutation({ mutationFn: () => api.post<CheckResponse>(`/api/provider-accounts/${account!.id}/check`), onSuccess: onDone, onError: onFail });
  const revoke = useMutation({ mutationFn: () => api.post<CheckResponse>(`/api/provider-accounts/${account!.id}/revoke`, { confirm: true }), onSuccess: onDone, onError: onFail });

  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = e.currentTarget;
    const data = new FormData(form);
    const apiKey = String(data.get("apiKey") ?? "").trim();
    const accountId = String(data.get("accountId") ?? "").trim();
    form.reset(); // les identifiants ne restent pas dans la page
    if (apiKey) save.mutate({ apiKey, ...(accountId ? { accountId } : {}) });
  };
  const busy = save.isPending || check.isPending || revoke.isPending;

  return (
    <section className="card flex h-full flex-col gap-3" aria-label={adapter.label}>
      <div className="flex items-start justify-between gap-3">
        <div>
          <h2 className="flex items-center gap-2 text-lg font-semibold"><PlugZap size={20} className="text-brand-2" />{adapter.label}</h2>
          <p className="text-sm text-muted">{adapter.kinds.map((k) => GENERATION_KIND_LABELS[k]).join(" · ")} · {adapter.models} modèle(s)</p>
        </div>
        {local
          ? <span data-testid="provider-status" className="shrink-0 rounded-md bg-line px-2 py-1 text-xs font-semibold">Moteur local</span>
          : <span data-testid="provider-status" className={`shrink-0 rounded-md px-2 py-1 text-xs font-semibold ${STATUS_CLS[status]}`}>{PROVIDER_STATUS_LABELS[status]}</span>}
      </div>
      {adapter.simulated && (
        <p className="flex items-center gap-2 rounded-xl bg-line/60 p-3 text-sm"><FlaskConical size={18} className="shrink-0 text-brand-2" />Simulateur de test : aucune génération réelle, aucun coût, aucun appel externe.</p>
      )}
      {!adapter.simulated && !adapter.supportsIdempotency && (
        <p className="flex gap-2 rounded-xl bg-amber-500/10 p-3 text-sm text-amber-200"><AlertTriangle size={18} className="shrink-0" />
          Pas de protection contre les doublons chez ce fournisseur : si une réponse se perd, la génération passe en « résultat inconnu » et rien n'est relancé sans ton accord.</p>
      )}
      <details className="rounded-xl border border-line p-3 text-sm" data-testid="provider-capabilities">
        <summary className="min-h-8 cursor-pointer font-medium">Capacités et limites</summary>
        <ul className="mt-2 space-y-1 text-muted">
          <li>Réponse : {adapter.capabilities.async ? "tâche suivie (asynchrone)" : "immédiate"} · images de référence : {adapter.capabilities.referenceImages ? "oui" : "non"}</li>
          <li>Coût réel renvoyé : {adapter.capabilities.reportsActualCost ? "oui" : "non (coût publié utilisé)"} · annulation : {adapter.supportsCancel ? "oui" : "non"}</li>
          <li>Prompt : {adapter.limits.maxPromptChars.toLocaleString("fr-BE")} caractères max · débit : {adapter.limits.requestsPerMinute ? `${adapter.limits.requestsPerMinute}/min` : "non publié"}</li>
          <li>Offre gratuite : {adapter.limits.freeAllocation ?? "aucune"} · délai max : {adapter.limits.requestTimeoutSec} s</li>
          {adapter.usageTerms && <li>Conditions : {adapter.usageTerms}</li>}
          {adapter.notes.map((n) => <li key={n}>• {n}</li>)}
          {adapter.evidence.confirmed.length > 0 && <li className="pt-2 font-semibold text-cream">Confirmé par la documentation officielle</li>}
          {adapter.evidence.confirmed.map((c) => (
            <li key={c.fact} data-testid="evidence-confirmed">✓ {c.fact} — <a className="underline" href={c.source} target="_blank" rel="noreferrer">source</a> ({new Date(c.checkedAt).toLocaleDateString("fr-BE")})</li>
          ))}
          {adapter.evidence.assumptions.length > 0 && <li className="pt-2 font-semibold text-amber-200">Hypothèses (non confirmées)</li>}
          {adapter.evidence.assumptions.map((a) => <li key={a} data-testid="evidence-assumption" className="text-amber-200">? {a}</li>)}
          {adapter.docsUrl && <li><a className="underline" href={adapter.docsUrl} target="_blank" rel="noreferrer">Documentation</a>{adapter.verifiedAt ? ` (vérifiée le ${new Date(adapter.verifiedAt).toLocaleDateString("fr-BE")})` : ""}</li>}
        </ul>
      </details>
      {local && (
        <p className="rounded-xl bg-ink p-3 text-sm" data-testid="provider-local">Moteur vocal local : aucune clé, aucun appel réseau, aucun crédit. Les voix, langues, réglages et licences sont dans « Capacités et limites » et dans la fiche vocale des personnages.</p>
      )}
      {!local && (<>
      <p className="text-sm">
        {account?.credential
          ? <>Clé enregistrée <span className="font-mono">••••{account.credential.last4}</span> · le {new Date(account.credential.createdAt).toLocaleDateString("fr-BE")}</>
          : <span className="text-muted">Aucune clé enregistrée.</span>}
      </p>
      {account?.lastErrorCode && <p className="text-sm text-red-300">{ERROR_LABELS[account.lastErrorCode] ?? "Dernière vérification en échec"}</p>}
      {note && <p role="status" className="text-sm text-emerald-300">{note}</p>}
      <ErrorText error={error} />

      <form onSubmit={submit} className="mt-auto space-y-2" autoComplete="off">
        {adapter.credentialFields.filter((f) => f.name === "accountId").map((f) => (
          <div key={f.name}>
            <label className="label" htmlFor={`acc-${adapter.id}`}>{f.label}</label>
            <input id={`acc-${adapter.id}`} name="accountId" type="text" className="input font-mono" autoComplete="off" spellCheck={false}
              autoCapitalize="off" pattern={f.pattern.replace(/^\^|\$$/g, "")} required disabled={!canSave || busy} aria-describedby={`acc-help-${adapter.id}`} />
            <p id={`acc-help-${adapter.id}`} className="mt-1 text-xs text-muted">{f.help}</p>
          </div>
        ))}
        <label className="label" htmlFor={`key-${adapter.id}`}>{account?.credential ? "Remplacer la clé" : "Clé API"}</label>
        <input id={`key-${adapter.id}`} name="apiKey" type="password" className="input font-mono" autoComplete="off" spellCheck={false}
          autoCapitalize="off" minLength={8} maxLength={4096} required disabled={!canSave || busy} placeholder="Colle la clé ici" />
        <button className="btn-primary w-full" disabled={!canSave || busy}><KeyRound size={20} />Enregistrer la clé</button>
      </form>
      <div className="grid grid-cols-2 gap-2">
        <button className="btn-ghost" disabled={!account?.credential || busy} onClick={() => check.mutate()}><ShieldCheck size={20} />Tester</button>
        <button className="btn-ghost" disabled={!account?.credential || busy}
          onClick={() => { if (confirm(`Révoquer la clé de « ${adapter.label} » ? Elle sera effacée du serveur.`)) revoke.mutate(); }}>
          <ShieldOff size={20} />Révoquer
        </button>
      </div>
      </>)}
    </section>
  );
}
