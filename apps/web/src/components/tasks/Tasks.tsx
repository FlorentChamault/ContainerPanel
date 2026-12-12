import { useCallback, useEffect, useState } from "react";
import { ChevronDown, ChevronRight, Pencil, Play, Plus, Square, Trash2 } from "lucide-react";
import type { ScheduledTask, Service, TaskRun } from "@containerpanel/shared";
import { Button, EmptyState, ErrorText, IconButton, Loading, Panel, PanelHeader, StatusDot, type StatusTone, Tag } from "../ui";
import { api, ApiError } from "../../lib/api";
import TaskForm from "./TaskForm";
import { describeSchedule } from "./schedule";

const STATUS: Record<TaskRun["status"], { tone: StatusTone; label: string }> = {
  running: { tone: "warn", label: "en cours" },
  success: { tone: "ok", label: "réussie" },
  failed: { tone: "crit", label: "échouée" },
};

const isRunning = (task: ScheduledTask) => task.runs[0]?.status === "running";

function duration({ startedAt, finishedAt }: TaskRun): string {
  if (!finishedAt) return "";
  const seconds = Math.round((Date.parse(finishedAt) - Date.parse(startedAt)) / 1000);
  if (seconds < 1) return "< 1 s";
  return seconds < 60 ? `${seconds} s` : `${Math.floor(seconds / 60)} min ${seconds % 60} s`;
}

/** Tâches planifiées d'un projet : commandes lancées dans un service à heures fixes. */
export default function Tasks({ projectId, services }: { projectId: string; services: Service[] }) {
  const [tasks, setTasks] = useState<ScheduledTask[] | null>(null);
  // "new", ou l'identifiant de la tâche modifiée.
  const [editing, setEditing] = useState<string | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const url = `/api/projects/${projectId}/tasks`;
  const busy = !!tasks?.some(isRunning);

  const attempt = useCallback(async (action: () => Promise<void>) => {
    setError(null);
    try {
      await action();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "L'opération a échoué.");
    }
  }, []);
  const refresh = useCallback(async () => setTasks(await api.get<ScheduledTask[]>(url)), [url]);

  useEffect(() => {
    void attempt(refresh);
    const timer = setInterval(() => refresh().catch(() => {}), busy ? 2000 : 15_000);
    return () => clearInterval(timer);
  }, [attempt, refresh, busy]);

  const act = (task: ScheduledTask, action: "run" | "stop") =>
    attempt(async () => {
      setTasks(await api.post<ScheduledTask[]>(`${url}/${task.id}/${action}`));
      if (action === "run") setOpenId(task.id);
    });
  const remove = (task: ScheduledTask) => {
    if (!confirm(`Supprimer la tâche « ${task.name} » et son historique ?`)) return;
    return attempt(async () => {
      await api.delete(`${url}/${task.id}`);
      await refresh();
    });
  };
  const form = (task?: ScheduledTask) => (
    <TaskForm
      projectId={projectId}
      services={services.map((s) => s.name)}
      task={task}
      onCancel={() => setEditing(null)}
      onSaved={() => {
        setEditing(null);
        void attempt(refresh);
      }}
    />
  );

  if (services.length === 0) {
    return (
      <Panel>
        <EmptyState>Ajoutez d'abord un service : une tâche se lance dans l'un d'eux.</EmptyState>
      </Panel>
    );
  }
  return (
    <div className="space-y-3">
      {error && <ErrorText>{error}</ErrorText>}
      <Panel>
        <PanelHeader
          title="Tâches planifiées"
          description="Une commande lancée dans un service à heures fixes : nettoyage, envoi d'e-mails, import…"
          actions={
            editing !== "new" && (
              <Button size="sm" onClick={() => setEditing("new")}>
                <Plus size={13} />
                Ajouter
              </Button>
            )
          }
        />
        {editing === "new" && form()}
        {tasks === null ? (
          <div className="p-3.5">
            <Loading />
          </div>
        ) : (
          tasks.length === 0 && editing !== "new" && <EmptyState>Aucune tâche pour le moment.</EmptyState>
        )}
        {tasks?.map((task) =>
          editing === task.id ? (
            <div key={task.id}>{form(task)}</div>
          ) : (
            <div key={task.id} className="border-b border-slate-800 last:border-b-0">
              <div className="flex flex-wrap items-center gap-3 px-3.5 py-3">
                <button
                  type="button"
                  aria-expanded={openId === task.id}
                  onClick={() => setOpenId(openId === task.id ? null : task.id)}
                  className="flex min-w-0 flex-1 items-start gap-2 text-left"
                >
                  {openId === task.id ? (
                    <ChevronDown size={14} className="mt-0.5 shrink-0 text-slate-400" />
                  ) : (
                    <ChevronRight size={14} className="mt-0.5 shrink-0 text-slate-400" />
                  )}
                  <span className="min-w-0">
                    <span className="font-semibold">{task.name}</span>
                    <Tag className="ml-2">{task.service}</Tag>
                    {!task.enabled && <Tag className="ml-1.5">en pause</Tag>}
                    <span className="block truncate font-mono text-[11.5px] text-slate-400">{task.command}</span>
                  </span>
                </button>
                <div className="text-right text-xs">
                  {task.runs[0] ? (
                    <StatusDot tone={STATUS[task.runs[0].status].tone} pulse={isRunning(task)}>
                      {STATUS[task.runs[0].status].label}
                    </StatusDot>
                  ) : (
                    <span className="text-slate-400">jamais lancée</span>
                  )}
                  <span className="block text-[11.5px] text-slate-400" title={task.schedule}>
                    {describeSchedule(task.schedule)}
                    {task.nextRunAt && ` · prochaine : ${new Date(task.nextRunAt).toLocaleString(undefined, { dateStyle: "short", timeStyle: "short" })}`}
                  </span>
                </div>
                <div className="flex items-center gap-2">
                  {isRunning(task) ? (
                    <IconButton label="Arrêter" tone="danger" onClick={() => act(task, "stop")}>
                      <Square size={14} />
                    </IconButton>
                  ) : (
                    <IconButton label="Lancer maintenant" tone="ok" onClick={() => act(task, "run")}>
                      <Play size={14} />
                    </IconButton>
                  )}
                  <IconButton label="Modifier" onClick={() => setEditing(task.id)}>
                    <Pencil size={14} />
                  </IconButton>
                  <IconButton label="Supprimer" tone="danger" onClick={() => remove(task)}>
                    <Trash2 size={14} />
                  </IconButton>
                </div>
              </div>
              {openId === task.id && <Runs url={`${url}/${task.id}`} runs={task.runs} />}
            </div>
          ),
        )}
      </Panel>
    </div>
  );
}

function Runs({ url, runs }: { url: string; runs: TaskRun[] }) {
  // undefined : la dernière exécution, y compris celle qui vient de démarrer.
  const [picked, setPicked] = useState<string | undefined>();
  const run = runs.find((r) => r.id === picked) ?? runs[0];
  if (!run) return <p className="px-3.5 pb-3 text-xs text-slate-400">Pas encore d'exécution.</p>;
  return (
    <div className="grid gap-3 px-3.5 pb-3.5 md:grid-cols-[230px_minmax(0,1fr)]">
      <ul className="max-h-72 overflow-auto">
        {runs.map((r) => (
          <li key={r.id}>
            <button
              type="button"
              aria-pressed={r.id === run.id}
              onClick={() => setPicked(r.id)}
              className={`flex w-full items-center justify-between gap-2 rounded px-2 py-1 text-left hover:bg-row-hover ${r.id === run.id ? "bg-row-hover" : ""}`}
            >
              <StatusDot tone={STATUS[r.status].tone} pulse={r.status === "running"}>
                {new Date(r.startedAt).toLocaleString(undefined, { dateStyle: "short", timeStyle: "short" })}
              </StatusDot>
              <span className="text-[11px] text-slate-400">
                {duration(r)}
                {r.trigger === "manual" && " · manuelle"}
              </span>
            </button>
          </li>
        ))}
      </ul>
      <div className="min-w-0 space-y-2">
        {run.message && <ErrorText>{run.message}</ErrorText>}
        <RunLog key={run.id} url={`${url}/runs/${run.id}/log`} active={run.status === "running"} />
      </div>
    </div>
  );
}

function RunLog({ url, active }: { url: string; active: boolean }) {
  const [log, setLog] = useState<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    const load = () =>
      api
        .get<{ log: string }>(url)
        .then((data) => !cancelled && setLog(data.log))
        .catch(() => {});
    void load();
    const timer = active ? setInterval(load, 2000) : undefined;
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [url, active]);
  return (
    <pre className="max-h-72 overflow-auto whitespace-pre-wrap break-words rounded-md bg-slate-950 px-3 py-2.5 font-mono text-[11.5px] leading-relaxed text-slate-300">
      {log === null ? "Chargement…" : log.trim() || (active ? "Pas encore de sortie." : "Aucune sortie.")}
    </pre>
  );
}
