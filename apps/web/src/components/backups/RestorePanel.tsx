import { useEffect, useRef, useState } from "react";
import type { BackupOverview, BackupSnapshot, RestoreRequest, SnapshotContent } from "@containerpanel/shared";
import { Button, Checkbox, ErrorText, Loading, Panel, PanelHeader } from "../ui";
import { api, ApiError } from "../../lib/api";
import { formatBytes } from "../../lib/format";
import { formatDate } from "./shared";

export default function RestorePanel({
  projectId,
  projectName,
  snapshot,
  busy,
  onClose,
  onStarted,
}: {
  projectId: string;
  projectName: string;
  snapshot: BackupSnapshot;
  busy: boolean;
  onClose: () => void;
  onStarted: (overview: BackupOverview) => void;
}) {
  const [content, setContent] = useState<SnapshotContent | null>(null);
  const [files, setFiles] = useState(false);
  const [databases, setDatabases] = useState<string[]>([]);
  const [volumes, setVolumes] = useState<string[]>([]);
  const [safetyBackup, setSafetyBackup] = useState(true);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const root = useRef<HTMLDivElement>(null);

  useEffect(() => {
    root.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
    let cancelled = false;
    api
      .get<SnapshotContent>(`/api/projects/${projectId}/backups/snapshots/${snapshot.destinationId}/${snapshot.id}`)
      .then((c) => {
        if (cancelled) return;
        setContent(c);
        // Les données par défaut ; pas les fichiers, souvent gérés par git.
        setDatabases(c.databases.map((d) => d.service));
        setVolumes(c.volumes);
      })
      .catch((err) => !cancelled && setError(err instanceof ApiError ? err.message : "Impossible de lire la sauvegarde."));
    return () => {
      cancelled = true;
    };
  }, [projectId, snapshot]);

  const toggle = (list: string[], value: string, on: boolean) => (on ? [...list, value] : list.filter((v) => v !== value));
  const nothing = !files && databases.length === 0 && volumes.length === 0;

  async function restore() {
    const parts = [files && "les fichiers", ...databases.map((d) => `la base ${d}`), ...volumes.map((v) => `le volume ${v}`)].filter(Boolean);
    const ok = confirm(
      `Restaurer ${projectName} à son état du ${formatDate(snapshot.time)} ?\n\n` +
        `Sera remplacé : ${parts.join(", ")}.\nLes services du projet seront arrêtés pendant l'opération.` +
        (safetyBackup ? "" : "\n\nL'état actuel ne sera PAS sauvegardé avant : il sera perdu."),
    );
    if (!ok) return;
    const body: RestoreRequest = {
      destinationId: snapshot.destinationId,
      snapshotId: snapshot.id,
      files,
      databases,
      volumes,
      safetyBackup,
    };
    setPending(true);
    setError(null);
    try {
      onStarted(await api.post<BackupOverview>(`/api/projects/${projectId}/backups/restore`, body));
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Échec du lancement de la restauration.");
      setPending(false);
    }
  }

  return (
    <div ref={root}>
      <Panel>
        <PanelHeader title={`Restaurer la sauvegarde du ${formatDate(snapshot.time)}`} description={`Depuis « ${snapshot.destinationName} »`} />
        <div className="space-y-3 p-3.5 text-[13px]">
          {!content && !error && <Loading label="Lecture de la sauvegarde…" />}
          {content && (
            <>
              <div className="space-y-1.5">
                {content.databases.map((d) => (
                  <Checkbox
                    key={d.service}
                    label={
                      <>
                        Base <b>{d.service}</b>{" "}
                        <span className="text-slate-400">
                          ({[d.names.join(", "), formatBytes(d.bytes)].filter(Boolean).join(", ")})
                        </span>
                      </>
                    }
                    checked={databases.includes(d.service)}
                    onChange={(e) => setDatabases((l) => toggle(l, d.service, e.target.checked))}
                  />
                ))}
                {content.volumes.map((v) => (
                  <Checkbox
                    key={v}
                    label={
                      <>
                        Volume <span className="font-mono text-xs">{v}</span>
                      </>
                    }
                    checked={volumes.includes(v)}
                    onChange={(e) => setVolumes((l) => toggle(l, v, e.target.checked))}
                  />
                ))}
                <Checkbox
                  label="Fichiers du projet (code, .env, docker-compose.yml, config Caddy)"
                  checked={files}
                  onChange={(e) => setFiles(e.target.checked)}
                />
              </div>
              <div className="border-t border-slate-800 pt-3">
                <Checkbox
                  label="Sauvegarder l'état actuel avant de restaurer (recommandé)"
                  checked={safetyBackup}
                  onChange={(e) => setSafetyBackup(e.target.checked)}
                />
              </div>
            </>
          )}
          {error && <ErrorText>{error}</ErrorText>}
          <div className="flex gap-2">
            <Button variant="danger" onClick={restore} disabled={!content || nothing || pending || busy}>
              {pending ? "Lancement…" : "Restaurer"}
            </Button>
            <Button variant="ghost" onClick={onClose}>
              Annuler
            </Button>
          </div>
        </div>
      </Panel>
    </div>
  );
}
