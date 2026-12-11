import { EmptyState, PageHeader, Panel } from "../../components/ui";

export default function AdminBackups() {
  return (
    <div>
      <PageHeader title="Backups" />
      <Panel>
        <EmptyState>
          Pas encore implémenté — snapshots de volumes et dumps de base de données par projet, à venir ici.
        </EmptyState>
      </Panel>
    </div>
  );
}
