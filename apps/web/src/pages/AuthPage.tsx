import { useState, type FormEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Fingerprint } from "lucide-react";
import type { PublicUser } from "@drama/shared";
import { api, ApiError } from "../lib/api";
import { addPasskey, deviceName, loginWithPasskey, passkeySupported } from "../lib/passkey";

interface Status { registrationOpen: boolean; hasUsers: boolean; setupCodeRequired: boolean }

export function AuthPage() {
  const qc = useQueryClient();
  const status = useQuery({ queryKey: ["auth-status"], queryFn: () => api.get<Status>("/api/auth/status") });
  const firstRun = status.data && !status.data.hasUsers;
  const [mode, setMode] = useState<"login" | "register">("login");
  const isRegister = Boolean(firstRun) || mode === "register";
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // Après création du compte : proposer l'empreinte avant d'entrer dans le studio.
  const [newUser, setNewUser] = useState<PublicUser | null>(null);
  const canPasskey = passkeySupported();

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    const f = new FormData(e.currentTarget);
    try {
      const res = await api.post<{ user: PublicUser }>(isRegister ? "/api/auth/register" : "/api/auth/login", {
        email: f.get("email"), password: f.get("password"),
        ...(isRegister ? { displayName: f.get("displayName"), setupCode: f.get("setupCode") ?? undefined } : {}),
      });
      if (isRegister && canPasskey) setNewUser(res.user);
      else qc.setQueryData(["me"], res.user);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Erreur inattendue");
    } finally {
      setBusy(false);
    }
  }

  async function passkeyLogin() {
    setError(null);
    setBusy(true);
    try {
      qc.setQueryData(["me"], await loginWithPasskey());
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Erreur inattendue");
    } finally {
      setBusy(false);
    }
  }

  async function enablePasskey() {
    setError(null);
    setBusy(true);
    try {
      await addPasskey(deviceName());
      qc.setQueryData(["me"], newUser);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Erreur inattendue");
    } finally {
      setBusy(false);
    }
  }

  const brand = (
    <div className="text-center text-xl font-bold tracking-wide">DRAMA <span className="text-brand">STUDIO</span> AI</div>
  );

  if (newUser) {
    return (
      <div className="flex min-h-dvh items-center justify-center px-5">
        <div className="card w-full max-w-sm space-y-5 p-6 text-center">
          {brand}
          <Fingerprint size={56} className="mx-auto text-brand-2" />
          <div>
            <p className="text-lg font-semibold">Compte créé</p>
            <p className="mt-2 text-muted">Active l'empreinte : la prochaine fois, tu poseras juste ton doigt, sans rien taper.</p>
          </div>
          {error && <p role="alert" className="rounded-xl bg-red-500/15 p-3 text-red-300">{error}</p>}
          <button className="btn-primary w-full" onClick={() => void enablePasskey()} disabled={busy}>
            <Fingerprint size={20} />{busy ? "Patiente…" : "Activer l'empreinte"}
          </button>
          <button className="w-full text-sm text-muted underline" onClick={() => qc.setQueryData(["me"], newUser)}>Plus tard</button>
        </div>
      </div>
    );
  }

  return (
    <div className="flex min-h-dvh items-center justify-center px-5 py-8">
      <div className="card w-full max-w-sm space-y-4 p-6">
        {brand}
        <p className="text-center text-muted">
          {firstRun ? "Première ouverture : crée ton compte." : isRegister ? "Créer un compte" : "Content de te revoir"}
        </p>

        {!isRegister && canPasskey && (
          <>
            <button className="btn-primary w-full" onClick={() => void passkeyLogin()} disabled={busy}>
              <Fingerprint size={22} />Entrer avec l'empreinte
            </button>
            <div className="flex items-center gap-3 text-xs text-muted"><span className="h-px flex-1 bg-line" />ou avec le mot de passe<span className="h-px flex-1 bg-line" /></div>
          </>
        )}

        <form onSubmit={submit} className="space-y-4">
          {isRegister && status.data?.setupCodeRequired && (
            <div>
              <label className="label" htmlFor="setupCode">Code d'installation</label>
              <input className="input" id="setupCode" name="setupCode" required autoComplete="off" />
            </div>
          )}
          {isRegister && (
            <div>
              <label className="label" htmlFor="displayName">Ton prénom ou pseudo</label>
              <input className="input" id="displayName" name="displayName" required maxLength={80} autoComplete="nickname" />
            </div>
          )}
          <div>
            <label className="label" htmlFor="email">Email</label>
            <input className="input" id="email" name="email" type="email" required autoComplete={isRegister ? "email" : "username webauthn"} />
          </div>
          <div>
            <label className="label" htmlFor="password">Mot de passe {isRegister && "(12 caractères min.)"}</label>
            <input className="input" id="password" name="password" type="password" required
              minLength={isRegister ? 12 : 1} autoComplete={isRegister ? "new-password" : "current-password"} />
          </div>
          {error && <p role="alert" className="rounded-xl bg-red-500/15 p-3 text-red-300">{error}</p>}
          <button className={isRegister || !canPasskey ? "btn-primary w-full" : "btn-ghost w-full"} disabled={busy}>
            {busy ? "Patiente…" : isRegister ? "Créer le compte" : "Se connecter"}
          </button>
        </form>

        {!firstRun && status.data?.registrationOpen && (
          <button type="button" className="w-full text-sm text-muted underline" onClick={() => setMode(isRegister ? "login" : "register")}>
            {isRegister ? "J'ai déjà un compte" : "Créer un compte"}
          </button>
        )}
      </div>
    </div>
  );
}
