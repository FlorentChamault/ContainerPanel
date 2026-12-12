import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import type { Event } from "@containerpanel/shared";
import { EmptyState, Loading, PageHeader, Panel, Segmented } from "../../components/ui";
import { api } from "../../lib/api";

const LEVEL: Record<Event["level"], { label: string; bar: string; text: string }> = {
  info: { label: "info", bar: "bg-slate-400", text: "text-slate-400" },
  warning: { label: "warning", bar: "bg-warn", text: "text-warn" },
  critical: { label: "urgence", bar: "bg-crit", text: "text-crit" },
};

type Filter = "all" | Event["level"];
const FILTERS: { value: Filter; label: string }[] = [
  { value: "all", label: "tous" },
  { value: "critical", label: "urgence" },
  { value: "warning", label: "warning" },
  { value: "info", label: "info" },
];

/** Ligne d'event : barre colorée, titre, message (sauf en compact), horodatage, niveau. */
export function EventRow({ event, compact = false }: { event: Event; compact?: boolean }) {
  const lvl = LEVEL[event.level];
  return (
    <div className="grid grid-cols-[3px_minmax(0,1fr)_auto] items-stretch gap-3 border-b border-slate-800 px-3.5 py-2.5 last:border-b-0">
      <span className={`rounded-sm ${lvl.bar}`} aria-hidden />
      <div className="min-w-0">
        <div className="font-medium text-slate-200">{event.title}</div>
        {!compact && <p className="mt-0.5 text-xs text-slate-400">{event.message}</p>}
        <p className="mt-0.5 font-mono text-[11px] text-slate-500">{new Date(event.createdAt).toLocaleString()}</p>
      </div>
      <span className={`font-mono text-[10px] uppercase tracking-wider ${lvl.text}`}>{lvl.label}</span>
    </div>
  );
}

export default function AdminEvents() {
  const [events, setEvents] = useState<Event[] | null>(null);
  const [filter, setFilter] = useState<Filter>("all");

  async function load() {
    setEvents(await api.get<Event[]>("/api/system/events"));
  }

  useEffect(() => {
    load();
    const interval = setInterval(load, 15000);
    return () => clearInterval(interval);
  }, []);

  const visible = events?.filter((e) => filter === "all" || e.level === filter) ?? [];

  return (
    <div className="space-y-3">
      <PageHeader title="Events" />
      <div className="flex flex-wrap items-end justify-between gap-3">
        <p className="max-w-2xl text-xs text-slate-400">
          Seuils système franchis (CPU/mémoire/disque), services tombés/revenus, sauvegardes et connexions suspectes. Pour les
          recevoir sur votre téléphone :{" "}
          <Link to="/admin/notifications" className="text-accent hover:underline">
            Notifications
          </Link>
          .
        </p>
        <Segmented options={FILTERS} value={filter} onChange={setFilter} ariaLabel="Filtrer par niveau" />
      </div>
      {events === null ? (
        <Loading />
      ) : (
        <Panel>
          {visible.length === 0 ? (
            <EmptyState>{events.length === 0 ? "Aucun évènement pour le moment." : "Aucun évènement de ce niveau."}</EmptyState>
          ) : (
            visible.map((e) => <EventRow key={e.id} event={e} />)
          )}
        </Panel>
      )}
    </div>
  );
}
