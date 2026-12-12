import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { Archive, RotateCcw } from "lucide-react";
import type { BackupOverview, BackupSnapshot, ProjectBackupInfo, ProjectBackupSettings, ProjectSnapshots } from "@containerpanel/shared";
import { Button, Checkbox, EmptyState, ErrorText, Loading, Panel, PanelHeader, StatusDot, Table, Tag, Td, Th, Tr } from "../ui";
import { api, ApiError } from "../../lib/api";
import { formatBytes } from "../../lib/format";
import RestorePanel from "./RestorePanel";
import { RunsTable, formatDate, triggerLabel, useBackupOverview } from "./shared";

const ENGINES = { postgres: "PostgreSQL", mysql: "MySQL / MariaDB" } as const;

export default function ProjectBackups({ projectId, projectName }: { projectId: string; projectName: string }) {
  const { overview, setOverview, busy } = useBackupOverview();
  const [info, setInfo] = useState<ProjectBackupInfo | null>(null);
  const [snapshots, setSnapshots] = useState<ProjectSnapshots | null>(null);
  const [selected, setSelected] = useState<BackupSnapshot | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadInfo = useCallback(
    () =>
      api
        .get<ProjectBackupInfo>(`/api/projects/${projectId}/backups`)
        .then(setInfo)
        .catch((err) => setError(err instanceof ApiError ? err.message : "Impossible de lire les sauvegardes du projet.")),
    [projectId],
  );

  // Au chargement, puis à la fin de chaque opération.
  useEffect(() => {
    if (busy) return;
    loadInfo();
    api
      .get<ProjectSnapshots>(`/api/projects/${projectId}/backups/snapshots`)
      .then(setSnapshots)
      .catch((err) => setSnapshots({ snapshots: [], errors: [{ destinationName: "Dépôts", error: (err as Error).message }] }));
  }, [busy, loadInfo, projectId]);

  async function saveSettings(settings: ProjectBackupSettings) {
    const previous = info?.settings;
    setError(null);
    setInfo((i) => i && { ...i, settings });
    try {
      await api.put(`/api/projects/${projectId}/backups/settings`, settings);
    } catch (err) {
      if (previous) setInfo((i) => i && { ...i, settings: previous });
      setError(err instanceof ApiError ? err.message : "Échec de l'enregistrement.");
    }
  }

  async function backupNow() {
    setError(null);
    try {
      setOverview(await api.post<BackupOverview>(`/api/projects/${projectId}/backups/run`));
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Échec du lancement de la sauvegarde.");
    }
  }

  if (!info || !overview) return error ? <ErrorText>{error}</ErrorText> : <Loading />;
  const { settings } = info;
  const noDestination = !overview.destinations.some((d) => d.enabled);

  function toggleVolume(key: string, included: boolean) {
    const others = settings.excludedVolumes.filter((v) => v !== key);
    saveSettings({ ...settings, excludedVolumes: included ? others : [...others, key] });
  }

  return (
    <div className="space-y-5">
      {error && <ErrorText>{error}</ErrorText>}
      {overview.currentJob && (
        <Panel className="px-3.5 py-2.5">
          <StatusDot tone="warn" pulse>
            {overview.currentJob.kind === "restore" ? "Restauration" : "Sauvegarde"} de {overview.currentJob.projectSlug ?? "ContainerPanel"} :{" "}
            {overview.currentJob.step}
          </StatusDot>
        </Panel>
      )}

      <Panel>
        <PanelHeader
          title="Contenu sauvegardé"
          actions={
            <Button size="sm" onClick={backupNow} disabled={busy || noDestination}>
              <Archive size={13} />
              Sauvegarder maintenant
            </Button>
          }
        />
        <div className="space-y-3 p-3.5 text-[13px]">
          {noDestination && (
            <p className="text-xs text-warn">
              Aucune destination active :{" "}
              <Link to="/admin/backups" className="underline">
                configurez les sauvegardes
              </Link>
              .
            </p>
          )}
          <Checkbox
            label="Inclure ce projet dans les sauvegardes automatiques"
            checked={settings.enabled}
            onChange={(e) => saveSettings({ ...settings, enabled: e.target.checked })}
          />
          <ul className="space-y-1.5">
            <li>Dossier du projet (code, .env, docker-compose.yml, config Caddy), sans node_modules ni caches</li>
            {info.databases.map((d) => (
              <li key={d.service}>
                Base <b>{d.service}</b> <Tag>{ENGINES[d.engine]}</Tag>{" "}
                <span className="text-slate-400">{d.running ? "dump à chaud" : "arrêtée : copie de son volume"}</span>
              </li>
            ))}
            {info.volumes
              // Le volume d'une base en marche est déjà couvert par son dump.
              .filter((v) => v.exists && !info.databases.some((d) => d.running && d.service === v.database))
              .map((v) => (
                <li key={v.key}>
                  <Checkbox
                    label={
                      <>
                        Volume <span className="font-mono text-xs">{v.key}</span>
                      </>
                    }
                    checked={!settings.excludedVolumes.includes(v.key)}
                    onChange={(e) => toggleVolume(v.key, e.target.checked)}
                  />
                </li>
              ))}
          </ul>
          {info.uncovered.length > 0 && (
            <div className="text-xs text-warn">
              Non sauvegardé :
              <ul className="mt-1 space-y-0.5 font-mono text-[11.5px]">
                {info.uncovered.map((u) => (
                  <li key={`${u.service}:${u.target}`} className="break-all">
                    {u.service} : {u.target} ({u.source})
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      </Panel>

      {selected && (
        <RestorePanel
          key={selected.id + selected.destinationId}
          projectId={projectId}
          projectName={projectName}
          snapshot={selected}
          busy={busy}
          onClose={() => setSelected(null)}
          onStarted={(o) => {
            setSelected(null);
            setOverview(o);
          }}
        />
      )}

      <Panel>
        <PanelHeader title="Sauvegardes disponibles" />
        {snapshots?.errors.map((e) => (
          <p key={e.destinationName} className="border-b border-slate-800 px-3.5 py-2.5 text-xs text-crit">
            {e.destinationName} : {e.error}
          </p>
        ))}
        {!snapshots ? (
          <div className="p-3.5">
            <Loading label="Lecture des dépôts…" />
          </div>
        ) : snapshots.snapshots.length === 0 ? (
          <EmptyState>Aucune sauvegarde de ce projet.</EmptyState>
        ) : (
          <Table>
            <thead>
              <tr>
                <Th>Date</Th>
                <Th>Destination</Th>
                <Th>Origine</Th>
                <Th>Taille</Th>
                <Th>
                  <span className="sr-only">Actions</span>
                </Th>
              </tr>
            </thead>
            <tbody>
              {snapshots.snapshots.map((s) => (
                <Tr key={s.destinationId + s.id}>
                  <Td className="whitespace-nowrap font-mono text-[11.5px]">{formatDate(s.time)}</Td>
                  <Td>{s.destinationName}</Td>
                  <Td>{triggerLabel(s.trigger)}</Td>
                  <Td className="whitespace-nowrap font-mono text-[11.5px]">{s.sizeBytes !== null ? formatBytes(s.sizeBytes) : "—"}</Td>
                  <Td className="text-right">
                    <Button size="sm" onClick={() => setSelected(s)} disabled={busy}>
                      <RotateCcw size={12} />
                      Restaurer…
                    </Button>
                  </Td>
                </Tr>
              ))}
            </tbody>
          </Table>
        )}
      </Panel>

      <Panel>
        <PanelHeader title="Historique" />
        <RunsTable runs={info.runs} showProject={false} />
      </Panel>
    </div>
  );
}
