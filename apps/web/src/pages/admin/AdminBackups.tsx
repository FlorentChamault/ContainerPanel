import { useState } from "react";
import { Archive, KeyRound, PlugZap, Plus, Trash2 } from "lucide-react";
import type { BackupDestination, BackupOverview } from "@containerpanel/shared";
import DestinationForm from "../../components/backups/DestinationForm";
import ScheduleForm from "../../components/backups/ScheduleForm";
import { RunsTable, formatDate, useBackupOverview } from "../../components/backups/shared";
import {
  Button,
  Checkbox,
  CodeBlock,
  EmptyState,
  ErrorText,
  IconButton,
  Loading,
  PageHeader,
  Panel,
  PanelHeader,
  StatusDot,
  Tag,
} from "../../components/ui";
import { api, ApiError } from "../../lib/api";

export default function AdminBackups() {
  const { overview, setOverview, refresh, busy } = useBackupOverview();
  const [adding, setAdding] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [testing, setTesting] = useState<string | null>(null);
  const [revealed, setRevealed] = useState<{ name: string; password: string } | null>(null);

  async function attempt(action: () => Promise<void>) {
    setError(null);
    setNotice(null);
    try {
      await action();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "L'opération a échoué.");
    }
  }

  const runAll = () => attempt(async () => setOverview(await api.post<BackupOverview>("/api/backups/run")));
  const toggle = (d: BackupDestination) =>
    attempt(async () => setOverview(await api.patch<BackupOverview>(`/api/backups/destinations/${d.id}`, { enabled: !d.enabled })));
  const reveal = (d: BackupDestination) =>
    attempt(async () => {
      const { password } = await api.post<{ password: string }>(`/api/backups/destinations/${d.id}/password`);
      setRevealed({ name: d.name, password });
    });
  const remove = (d: BackupDestination) => {
    if (
      !confirm(
        `Retirer la destination « ${d.name} » ?\n\nLes sauvegardes déjà envoyées ne sont pas effacées, mais le panel oublie le mot de passe du dépôt : sans lui, elles seront illisibles. Copiez-le d'abord.`,
      )
    )
      return;
    return attempt(async () => setOverview(await api.delete<BackupOverview>(`/api/backups/destinations/${d.id}`)));
  };
  const test = async (d: BackupDestination) => {
    setTesting(d.id);
    await attempt(async () => {
      await api.post(`/api/backups/destinations/${d.id}/test`);
      setNotice(`« ${d.name} » : connexion réussie.`);
    });
    setTesting(null);
  };

  if (!overview) return <Loading />;
  const active = overview.destinations.filter((d) => d.enabled);
  const onlySameDisk = active.length > 0 && active.every((d) => d.sameDisk);

  return (
    <div className="space-y-5">
      <PageHeader
        title="Backups"
        meta={overview.nextRunAt ? `prochaine : ${formatDate(overview.nextRunAt)}` : "aucune sauvegarde planifiée"}
        actions={
          <Button variant="primary" onClick={runAll} disabled={busy || active.length === 0}>
            <Archive size={13} />
            Tout sauvegarder
          </Button>
        }
      />

      {overview.currentJob && (
        <Panel className="px-3.5 py-2.5">
          <StatusDot tone="warn" pulse>
            {overview.currentJob.kind === "restore" ? "Restauration" : "Sauvegarde"} de {overview.currentJob.projectSlug ?? "ContainerPanel"} :{" "}
            {overview.currentJob.step}
          </StatusDot>
        </Panel>
      )}
      {error && <ErrorText>{error}</ErrorText>}
      {notice && <p className="text-[13px] text-ok">{notice}</p>}

      {revealed && (
        <Panel className="space-y-2 p-3.5">
          <p className="text-[13px]">
            <b>Mot de passe du dépôt « {revealed.name} »</b> : conservez-le hors de ce serveur. Les sauvegardes sont chiffrées ; si le
            serveur est perdu et ce mot de passe aussi, elles sont définitivement illisibles.
          </p>
          <CodeBlock>{revealed.password}</CodeBlock>
          <Button size="sm" onClick={() => setRevealed(null)}>
            Je l'ai noté
          </Button>
        </Panel>
      )}

      <Panel>
        <PanelHeader
          title="Destinations"
          description="Chaque sauvegarde est envoyée à toutes les destinations actives."
          actions={
            !adding && (
              <Button size="sm" onClick={() => setAdding(true)}>
                <Plus size={13} />
                Ajouter
              </Button>
            )
          }
        />
        {adding && (
          <DestinationForm
            onCancel={() => setAdding(false)}
            onCreated={(destination, password) => {
              setAdding(false);
              setRevealed({ name: destination.name, password });
              refresh();
            }}
          />
        )}
        {overview.destinations.length === 0 && !adding && (
          <EmptyState>Aucune destination. Ajoutez un stockage S3 ou un dossier du serveur pour commencer.</EmptyState>
        )}
        {overview.destinations.map((d) => (
          <div
            key={d.id}
            className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 px-3.5 py-3 last:border-b-0"
          >
            <div className="min-w-0">
              <div className="font-semibold">
                {d.name}
                <Tag className="ml-2">{d.type === "s3" ? "S3" : "local"}</Tag>
              </div>
              <div className="break-all font-mono text-[11px] text-slate-400">{d.location}</div>
            </div>
            <div className="flex items-center gap-2">
              <Checkbox label="Active" checked={d.enabled} onChange={() => toggle(d)} />
              <IconButton label="Tester la connexion" onClick={() => test(d)} disabled={testing !== null}>
                <PlugZap size={14} className={testing === d.id ? "animate-pulse" : ""} />
              </IconButton>
              <IconButton label="Afficher le mot de passe du dépôt" onClick={() => reveal(d)}>
                <KeyRound size={14} />
              </IconButton>
              <IconButton label="Retirer la destination" tone="danger" onClick={() => remove(d)} disabled={busy}>
                <Trash2 size={14} />
              </IconButton>
            </div>
          </div>
        ))}
        {onlySameDisk && (
          <p className="border-t border-slate-800 px-3.5 py-2.5 text-xs text-warn">
            Vos sauvegardes sont sur le même disque que vos projets : elles protègent d'une erreur, pas d'une panne du serveur. Ajoutez
            une destination S3 ou un autre disque.
          </p>
        )}
      </Panel>

      <Panel>
        <PanelHeader title="Planification et rétention" />
        <ScheduleForm initial={overview.settings} onSaved={setOverview} />
      </Panel>

      <Panel>
        <PanelHeader title="Dernières opérations" description="Pour restaurer, ouvrez l'onglet Sauvegardes du projet concerné." />
        <RunsTable runs={overview.runs} showProject />
      </Panel>
    </div>
  );
}
