import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Fingerprint, LogOut, PlugZap, Trash2 } from "lucide-react";
import { Link } from "react-router";
import type { PasskeyInfo } from "@drama/shared";
import { api, ApiError } from "../lib/api";
import { addPasskey, deviceName, passkeySupported } from "../lib/passkey";
import { PageHeader } from "../components/PageHeader";
import { useLogout, useSession } from "../lib/session";
import { CostsAndBudgets } from "../components/budgets";

export function SettingsPage() {
  const qc = useQueryClient();
  const { data: user } = useSession();
  const logout = useLogout();
  const [error, setError] = useState<string | null>(null);
  const passkeys = useQuery({ queryKey: ["passkeys"], queryFn: () => api.get<{ items: PasskeyInfo[] }>("/api/auth/passkeys") });

  const add = useMutation({
    mutationFn: () => addPasskey(deviceName()),
    onMutate: () => setError(null),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["passkeys"] }),
    onError: (e) => setError(e instanceof ApiError ? e.message : "Erreur"),
  });
  const remove = useMutation({
    mutationFn: (id: string) => api.post(`/api/auth/passkeys/${encodeURIComponent(id)}/remove`),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["passkeys"] }),
  });

  return (
    <>
      <PageHeader title="Réglages" />
      <div className="grid gap-3 lg:grid-cols-2">
        <section className="card space-y-3">
          <h2 className="flex items-center gap-2 font-semibold"><Fingerprint size={20} className="text-brand-2" />Empreinte digitale</h2>
          <p className="text-sm text-muted">Connexion sans rien taper. Tu restes de toute façon connecté 1 an sur ce téléphone.</p>
          {passkeys.data?.items.length ? (
            <ul className="space-y-2">
              {passkeys.data.items.map((p) => (
                <li key={p.id} className="flex items-center justify-between gap-2 rounded-xl border border-line p-3">
                  <div>
                    <p className="font-medium">{p.name}</p>
                    <p className="text-xs text-muted">
                      Ajoutée le {new Date(p.createdAt).toLocaleDateString("fr-BE")}
                      {p.lastUsedAt && ` · utilisée le ${new Date(p.lastUsedAt).toLocaleDateString("fr-BE")}`}
                    </p>
                  </div>
                  <button aria-label={`Retirer ${p.name}`} className="rounded-lg p-2 text-muted hover:text-red-300"
                    onClick={() => { if (confirm(`Retirer l'empreinte « ${p.name} » ?`)) remove.mutate(p.id); }}>
                    <Trash2 size={18} />
                  </button>
                </li>
              ))}
            </ul>
          ) : passkeys.isSuccess && <p className="text-sm">Aucune empreinte enregistrée.</p>}
          {error && <p role="alert" className="text-sm text-red-300">{error}</p>}
          {passkeySupported()
            ? <button className="btn-primary w-full" onClick={() => add.mutate()} disabled={add.isPending}><Fingerprint size={20} />Ajouter ce téléphone</button>
            : <p className="text-sm text-muted">Ce navigateur ne gère pas les empreintes.</p>}
        </section>

        <section className="card space-y-2">
          <h2 className="font-semibold">Compte</h2>
          <p><span className="text-muted">Nom : </span>{user?.displayName}</p>
          <p><span className="text-muted">Email : </span>{user?.email}</p>
          <button className="btn-ghost mt-2 w-full" onClick={() => void logout()}><LogOut size={20} />Se déconnecter</button>
        </section>

        <CostsAndBudgets />

        <section className="card space-y-2 lg:col-span-2">
          <h2 className="font-semibold">Fournisseurs IA &amp; clés API</h2>
          <p className="text-sm text-muted">Clés stockées chiffrées sur le serveur, jamais renvoyées au navigateur.</p>
          <Link to="/settings/providers" className="btn-ghost w-full"><PlugZap size={20} />Gérer les fournisseurs</Link>
        </section>
      </div>
    </>
  );
}
