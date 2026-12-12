import { useCallback, useEffect, useState } from "react";
import type { BackupOverview, BackupRun } from "@containerpanel/shared";
import { EmptyState, StatusDot, type StatusTone, Table, Td, Th, Tr } from "../ui";
import { api } from "../../lib/api";
import { formatBytes } from "../../lib/format";

const RUN_STATUS: Record<BackupRun["status"], { tone: StatusTone; label: string }> = {
  running: { tone: "warn", label: "en cours" },
  success: { tone: "ok", label: "réussie" },
  warning: { tone: "warn", label: "avec avertissements" },
  failed: { tone: "crit", label: "échouée" },
};

const TRIGGERS: Record<string, string> = {
  schedule: "planifiée",
  manual: "manuelle",
  "pre-restore": "avant restauration",
};

export function triggerLabel(trigger: string | null): string {
  return trigger ? (TRIGGERS[trigger] ?? trigger) : "—";
}

export function formatDate(iso: string | null): string {
  return iso ? new Date(iso).toLocaleString() : "—";
}

/** État global des sauvegardes, rafraîchi plus vite pendant une opération. */
export function useBackupOverview() {
  const [overview, setOverview] = useState<BackupOverview | null>(null);
  const busy = !!overview?.currentJob;
  const refresh = useCallback(
    () =>
      api
        .get<BackupOverview>("/api/backups")
        .then(setOverview)
        .catch(() => {}),
    [],
  );
  useEffect(() => {
    refresh();
    const timer = setInterval(refresh, busy ? 1500 : 15_000);
    return () => clearInterval(timer);
  }, [busy, refresh]);
  return { overview, setOverview, refresh, busy };
}

export function RunsTable({ runs, showProject }: { runs: BackupRun[]; showProject: boolean }) {
  if (runs.length === 0) return <EmptyState>Aucune opération pour le moment.</EmptyState>;
  return (
    <Table>
      <thead>
        <tr>
          <Th>Début</Th>
          {showProject && <Th>Projet</Th>}
          <Th>Opération</Th>
          <Th>Résultat</Th>
          <Th>Données</Th>
          <Th>Ajouté</Th>
        </tr>
      </thead>
      <tbody>
        {runs.map((r) => (
          <Tr key={r.id}>
            <Td className="whitespace-nowrap font-mono text-[11.5px]">{formatDate(r.startedAt)}</Td>
            {showProject && <Td>{r.projectName}</Td>}
            <Td className="whitespace-nowrap">
              {r.kind === "restore" ? "Restauration" : "Sauvegarde"}
              {r.kind === "backup" && <span className="text-slate-400"> · {triggerLabel(r.trigger)}</span>}
            </Td>
            <Td>
              <StatusDot tone={RUN_STATUS[r.status].tone} pulse={r.status === "running"}>
                {RUN_STATUS[r.status].label}
              </StatusDot>
              {r.message && <p className="mt-1 max-w-xl whitespace-pre-wrap break-words text-xs text-slate-400">{r.message}</p>}
            </Td>
            <Td className="whitespace-nowrap font-mono text-[11.5px]">{r.bytesTotal !== null ? formatBytes(r.bytesTotal) : "—"}</Td>
            <Td className="whitespace-nowrap font-mono text-[11.5px]">{r.bytesAdded !== null ? formatBytes(r.bytesAdded) : "—"}</Td>
          </Tr>
        ))}
      </tbody>
    </Table>
  );
}
