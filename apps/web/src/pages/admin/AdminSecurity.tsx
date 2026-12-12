import { useState } from "react";
import { useAuth } from "../../auth/AuthContext";
import AuditLog from "../../components/security/AuditLog";
import TwoFactorPanel from "../../components/security/TwoFactorPanel";
import { PageHeader, Panel, PanelHeader } from "../../components/ui";

export default function AdminSecurity() {
  const { email } = useAuth();
  const [changes, setChanges] = useState(0);

  return (
    <div className="space-y-5">
      <PageHeader title="Sécurité" />
      <Panel>
        <PanelHeader title="Compte administrateur" />
        <div className="space-y-1 p-3.5">
          <p className="font-mono text-[13px]">{email}</p>
          <p className="text-xs text-slate-400">
            Compte unique. L'adresse et le mot de passe se changent dans le fichier .env du panel (ADMIN_EMAIL, ADMIN_PASSWORD), suivi
            d'un redémarrage du service.
          </p>
        </div>
      </Panel>
      <TwoFactorPanel onChange={() => setChanges((n) => n + 1)} />
      <AuditLog version={changes} />
    </div>
  );
}
