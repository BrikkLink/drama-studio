import { LogOut } from "lucide-react";
import { PageHeader } from "../components/PageHeader";
import { useLogout, useSession } from "../lib/session";

export function SettingsPage() {
  const { data: user } = useSession();
  const logout = useLogout();
  return (
    <>
      <PageHeader title="Réglages" />
      <div className="grid gap-3 lg:grid-cols-2">
        <section className="card space-y-2">
          <h2 className="font-semibold">Compte</h2>
          <p><span className="text-muted">Nom : </span>{user?.displayName}</p>
          <p><span className="text-muted">Email : </span>{user?.email}</p>
          <button className="btn-ghost mt-2 w-full" onClick={() => void logout()}><LogOut size={20} />Se déconnecter</button>
        </section>
        <section className="card space-y-2">
          <h2 className="font-semibold">Fournisseurs IA &amp; clés API</h2>
          <p className="text-sm text-muted">Aucun fournisseur connecté. La gestion sécurisée des clés (stockées chiffrées sur le serveur, jamais dans le navigateur) arrive en phase 4.</p>
        </section>
      </div>
    </>
  );
}
