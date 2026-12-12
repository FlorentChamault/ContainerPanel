import { useCallback, useEffect, useState } from "react";
import type { AuditEntry, AuditPage } from "@containerpanel/shared";
import { Button, EmptyState, ErrorText, Loading, Panel, PanelHeader, StatusDot, Table, Td, Th, Tr } from "../ui";
import { api } from "../../lib/api";

/** `version` : à changer pour recharger le journal après une action faite sur la même page. */
export default function AuditLog({ version }: { version: number }) {
  const [entries, setEntries] = useState<AuditEntry[] | null>(null);
  const [next, setNext] = useState<number | null>(null);
  const [error, setError] = useState(false);

  const load = useCallback(async (before: number | null) => {
    setError(false);
    try {
      const page = await api.get<AuditPage>(`/api/system/audit${before !== null ? `?before=${before}` : ""}`);
      setEntries((current) => (before !== null && current ? [...current, ...page.entries] : page.entries));
      setNext(page.next);
    } catch {
      setError(true);
    }
  }, []);

  useEffect(() => {
    load(null);
  }, [load, version]);

  return (
    <Panel>
      <PanelHeader
        title="Journal d'audit"
        description="Connexions et actions faites depuis le panel, conservées un an. Aussi écrit dans journald (journalctl -u containerpanel-api)."
        actions={
          <Button size="sm" variant="ghost" onClick={() => load(null)}>
            Actualiser
          </Button>
        }
      />
      {error && (
        <div className="p-3.5">
          <ErrorText>Impossible de lire le journal.</ErrorText>
        </div>
      )}
      {entries === null ? (
        !error && (
          <div className="p-3.5">
            <Loading />
          </div>
        )
      ) : entries.length === 0 ? (
        <EmptyState>Aucune action enregistrée pour le moment.</EmptyState>
      ) : (
        <Table>
          <thead>
            <tr>
              <Th>Date</Th>
              <Th>Action</Th>
              <Th>Cible</Th>
              <Th>Compte</Th>
              <Th>Adresse</Th>
              <Th>Résultat</Th>
            </tr>
          </thead>
          <tbody>
            {entries.map((e) => (
              <Tr key={e.id}>
                <Td className="whitespace-nowrap font-mono text-[11.5px]">{new Date(e.at).toLocaleString()}</Td>
                <Td>{e.label}</Td>
                <Td className="break-words text-slate-400">{e.target ?? "—"}</Td>
                <Td className="text-slate-400">{e.actor ?? "—"}</Td>
                <Td className="whitespace-nowrap font-mono text-[11.5px]">{e.ip}</Td>
                <Td className="whitespace-nowrap">
                  <StatusDot tone={e.ok ? "ok" : "crit"}>{e.ok ? "réussi" : `échec (${e.status})`}</StatusDot>
                </Td>
              </Tr>
            ))}
          </tbody>
        </Table>
      )}
      {next !== null && (
        <div className="border-t border-slate-800 p-2.5 text-center">
          <Button size="sm" onClick={() => load(next)}>
            Plus ancien
          </Button>
        </div>
      )}
    </Panel>
  );
}
