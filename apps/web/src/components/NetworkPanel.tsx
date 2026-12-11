import { useEffect, useState } from "react";
import type { NetworkInfoResult } from "@containerpanel/shared";
import { api, ApiError } from "../lib/api";
import { Button, ErrorText, Loading, Panel, PanelHeader, StatusDot } from "./ui";

export default function NetworkPanel({ projectId }: { projectId: string }) {
  const [info, setInfo] = useState<NetworkInfoResult | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function load() {
    setError(null);
    try {
      setInfo(await api.get<NetworkInfoResult>(`/api/projects/${projectId}/network`));
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Impossible de charger l'état du réseau.");
    }
  }

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId]);

  async function handleCreate() {
    setError(null);
    setPending(true);
    try {
      setInfo(await api.post<NetworkInfoResult>(`/api/projects/${projectId}/network`));
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Erreur lors de la création du réseau.");
    } finally {
      setPending(false);
    }
  }

  async function handleRemove() {
    if (!confirm("Supprimer le réseau partagé ? Les services encore connectés dessus perdront cette communication inter-services.")) {
      return;
    }
    setError(null);
    setPending(true);
    try {
      await api.delete(`/api/projects/${projectId}/network`);
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Erreur lors de la suppression du réseau.");
    } finally {
      setPending(false);
    }
  }

  return (
    <Panel>
      <PanelHeader
        title="Réseau partagé"
        actions={
          info &&
          (info.exists ? (
            <Button variant="danger" size="sm" onClick={handleRemove} disabled={pending}>
              Supprimer le réseau
            </Button>
          ) : (
            <Button variant="primary" size="sm" onClick={handleCreate} disabled={pending}>
              Créer le réseau
            </Button>
          ))
        }
      />
      <div className="space-y-2.5 p-3.5">
        <p className="text-xs text-slate-400">
          Réseau Docker partagé entre les services de ce projet et de ses sous-projets — permet de communiquer entre
          eux par nom de conteneur plutôt que par 127.0.0.1:port. Les nouveaux services y sont rattachés
          automatiquement s'il existe déjà.
        </p>
        {!info ? (
          error ? <ErrorText>{error}</ErrorText> : <Loading />
        ) : (
          <>
            <div className="flex items-center gap-3">
              <span className="font-mono text-xs text-slate-200">{info.name}</span>
              <StatusDot tone={info.exists ? "ok" : "neutral"}>{info.exists ? "actif" : "non créé"}</StatusDot>
            </div>
            {info.exists && info.containers.length > 0 && (
              <ul className="space-y-0.5 font-mono text-[11.5px] text-slate-400">
                {info.containers.map((c) => (
                  <li key={c}>· {c}</li>
                ))}
              </ul>
            )}
            {error && <ErrorText>{error}</ErrorText>}
          </>
        )}
      </div>
    </Panel>
  );
}
