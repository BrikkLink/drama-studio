import { useState, type FormEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api, ApiError } from "../lib/api";

export function AuthPage() {
  const qc = useQueryClient();
  const status = useQuery({ queryKey: ["auth-status"], queryFn: () => api.get<{ registrationOpen: boolean; hasUsers: boolean }>("/api/auth/status") });
  const firstRun = status.data && !status.data.hasUsers;
  const [mode, setMode] = useState<"login" | "register">("login");
  const isRegister = firstRun || mode === "register";
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    const f = new FormData(e.currentTarget);
    try {
      const res = await api.post<{ user: unknown }>(isRegister ? "/api/auth/register" : "/api/auth/login", {
        email: f.get("email"), password: f.get("password"),
        ...(isRegister ? { displayName: f.get("displayName") } : {}),
      });
      qc.setQueryData(["me"], res.user);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Erreur inattendue");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex min-h-dvh items-center justify-center px-5">
      <form onSubmit={submit} className="card w-full max-w-sm space-y-4 p-6">
        <div className="text-center">
          <div className="text-xl font-bold tracking-wide">DRAMA <span className="text-brand">STUDIO</span> AI</div>
          <p className="mt-2 text-muted">
            {firstRun ? "Première ouverture : crée ton compte administrateur." : isRegister ? "Créer un compte" : "Connexion"}
          </p>
        </div>
        {isRegister && (
          <div>
            <label className="label" htmlFor="displayName">Nom affiché</label>
            <input className="input" id="displayName" name="displayName" required maxLength={80} autoComplete="nickname" />
          </div>
        )}
        <div>
          <label className="label" htmlFor="email">Email</label>
          <input className="input" id="email" name="email" type="email" required autoComplete="email" />
        </div>
        <div>
          <label className="label" htmlFor="password">Mot de passe {isRegister && "(12 caractères min.)"}</label>
          <input className="input" id="password" name="password" type="password" required
            minLength={isRegister ? 12 : 1} autoComplete={isRegister ? "new-password" : "current-password"} />
        </div>
        {error && <p role="alert" className="rounded-xl bg-red-500/15 p-3 text-red-300">{error}</p>}
        <button className="btn-primary w-full" disabled={busy}>{busy ? "Patiente…" : isRegister ? "Créer le compte" : "Se connecter"}</button>
        {!firstRun && status.data?.registrationOpen && (
          <button type="button" className="w-full text-sm text-muted underline" onClick={() => setMode(isRegister ? "login" : "register")}>
            {isRegister ? "J'ai déjà un compte" : "Créer un compte"}
          </button>
        )}
      </form>
    </div>
  );
}
