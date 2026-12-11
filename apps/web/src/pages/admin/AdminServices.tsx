import { useState } from "react";
import { RotateCw } from "lucide-react";
import { Button, PageHeader, Panel } from "../../components/ui";
import { api, ApiError } from "../../lib/api";

const SERVICES = [{ name: "caddy", label: "Caddy", description: "Reverse proxy — routage des domaines vers vos projets." }];

export default function AdminServices() {
  const [pending, setPending] = useState<string | null>(null);
  const [result, setResult] = useState<{ name: string; ok: boolean; message: string } | null>(null);

  async function restart(name: string) {
    setPending(name);
    setResult(null);
    try {
      await api.post(`/api/system/services/${name}/restart`);
      setResult({ name, ok: true, message: "Redémarré avec succès." });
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
