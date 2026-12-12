import { useState } from "react";
import type { Service } from "@containerpanel/shared";
import { Checkbox, ErrorText, Panel, PanelHeader } from "./ui";
import { api, ApiError } from "../lib/api";

export default function ZeroDowntimePanel({
  projectId,
  services,
  onChange,
}: {
  projectId: string;
  services: Service[];
  onChange: (service: Service) => void;
}) {
  const [pending, setPending] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function toggle(service: Service, enabled: boolean) {
    if (
      enabled &&
      !confirm(
        `Activer le remplacement sans coupure de « ${service.name} » ?\n\n` +
          "À chaque rebuild ou redémarrage, deux conteneurs du service tourneront ensemble un moment, avec la même base de données" +
          (service.zeroDowntime.sharedWritable.length > 0 ? ` et les mêmes fichiers (${service.zeroDowntime.sharedWritable.join(", ")}).` : ".") +
          "\n\nN'activez pas cette option si l'application ne supporte pas de tourner en double (tâches planifiées internes, verrou sur un fichier…).",
      )
    )
      return;
    setPending(service.name);
    setError(null);
    try {
      onChange(await api.put<Service>(`/api/projects/${projectId}/services/${service.name}/zero-downtime`, { enabled }));
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Échec de l'enregistrement.");
    } finally {
      setPending(null);
    }
  }

  return (
    <Panel>
      <PanelHeader
        title="Remplacement sans coupure"
        description="Au rebuild et au redémarrage, la nouvelle version démarre à côté de l'ancienne. Caddy bascule seulement quand son healthcheck réussit ; sinon, l'ancienne reste en service."
      />
      <div className="space-y-2.5 p-3.5">
        {services.map((s) => {
          const { enabled, blocker, sharedWritable } = s.zeroDowntime;
          return (
            <div key={s.name}>
              <Checkbox
                label={s.name}
                checked={enabled}
                // Un réglage devenu sans effet doit pouvoir être désactivé.
                disabled={pending !== null || (!!blocker && !enabled)}
                onChange={(e) => toggle(s, e.target.checked)}
              />
              {blocker && (
                <p className={`ml-[22px] text-xs ${enabled ? "text-warn" : "text-slate-500"}`}>
                  {blocker}
                  {enabled && " L'option est sans effet : le remplacement se fait avec une courte coupure."}
                </p>
              )}
              {!blocker && enabled && sharedWritable.length > 0 && (
                <p className="ml-[22px] text-xs text-slate-400">Dossiers partagés pendant la bascule : {sharedWritable.join(", ")}</p>
              )}
            </div>
          );
        })}
        {error && <ErrorText>{error}</ErrorText>}
      </div>
    </Panel>
  );
}
