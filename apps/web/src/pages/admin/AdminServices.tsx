import { useState } from "react";
import { RotateCw } from "lucide-react";
import type { ServiceRestartStatus } from "@containerpanel/shared";
import { Button, PageHeader, Panel } from "../../components/ui";
import { api, ApiError } from "../../lib/api";

const SERVICES = [{ name: "caddy", label: "Caddy", description: "Reverse proxy — routage des domaines vers vos projets." }];

const POLL_MS = 1000;
// Au-delà du délai de l'API (30 s), avec de la marge pour le retour de Caddy.
const POLL_TIMEOUT_MS = 45_000;

// Le panel passe par Caddy : pendant son redémarrage, les requêtes échouent
// (connexion refusée ou erreur 5xx). C'est attendu, on réessaie.
async function waitForRestart(name: string): Promise<ServiceRestartStatus> {
  const deadline = Date.now() + POLL_TIMEOUT_MS;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, POLL_MS));
    try {
      const status = await api.get<ServiceRestartStatus>(`/api/system/services/${name}/restart`);
      if (status.state !== "running") return status;
    } catch (err) {
      if (err instanceof ApiError && err.status < 500) throw err;
    }
  }
  return { state: "failed", message: `Le panel ne répond pas après ${POLL_TIMEOUT_MS / 1000} s : vérifiez « systemctl status ${name} » sur le serveur.` };
}

export default function AdminServices() {
  const [pending, setPending] = useState<string | null>(null);
  const [result, setResult] = useState<{ name: string; ok: boolean; message: string } | null>(null);

  async function restart(name: string) {
    setPending(name);
    setResult(null);
    try {
      await api.post(`/api/system/services/${name}/restart`);
      const status = await waitForRestart(name);
      setResult(
        status.state === "success"
          ? { name, ok: true, message: "Redémarré avec succès." }
          : { name, ok: false, message: status.message ?? "Échec du redémarrage." },
      );
    } catch (err) {
      setResult({ name, ok: false, message: err instanceof ApiError ? err.message : "Échec du redémarrage." });
    } finally {
      setPending(null);
    }
  }

  return (
    <div className="space-y-3">
      <PageHeader title="Services" />
      <p className="text-xs text-slate-400">
        Actions sur les services système du panel lui-même (pas les projets — voir la page d'un projet pour ses
        conteneurs).
      </p>
      {SERVICES.map((s) => (
        <Panel key={s.name} className="p-3.5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <div className="font-semibold">{s.label}</div>
              <div className="text-xs text-slate-400">{s.description}</div>
            </div>
            <Button onClick={() => restart(s.name)} disabled={pending === s.name}>
              <RotateCw size={13} className={pending === s.name ? "animate-spin" : ""} />
              {pending === s.name ? "Redémarrage…" : "Redémarrer"}
            </Button>
          </div>
          {result?.name === s.name && (
            <p className={`mt-2 text-xs ${result.ok ? "text-ok" : "text-crit"}`}>{result.message}</p>
          )}
        </Panel>
      ))}
    </div>
  );
}
