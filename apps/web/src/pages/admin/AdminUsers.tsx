import { useAuth } from "../../auth/AuthContext";
import { PageHeader, Panel, PanelHeader } from "../../components/ui";

export default function AdminUsers() {
  const { email } = useAuth();

  return (
    <div className="space-y-3">
      <PageHeader title="Users" />
      <Panel>
        <PanelHeader title="Compte administrateur" />
        <p className="p-3.5 font-mono text-[13px]">{email}</p>
      </Panel>
      <p className="text-xs text-slate-400">
        Gestion multi-utilisateurs pas encore implémentée — pour l'instant un seul compte admin (défini en .env).
      </p>
    </div>
  );
}
