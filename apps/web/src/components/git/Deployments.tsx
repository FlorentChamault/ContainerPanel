import { useEffect, useState } from "react";
import type { GitDeployment } from "@containerpanel/shared";
import { api } from "../../lib/api";
import { EmptyState, ErrorText, Panel, PanelHeader, StatusDot, type StatusTone } from "../ui";

const STATUS: Record<GitDeployment["status"], { tone: StatusTone; label: string }> = {
  queued: { tone: "neutral", label: "en attente" },
  running: { tone: "warn", label: "en cours" },
  success: { tone: "ok", label: "réussi" },
  failed: { tone: "crit", label: "échoué" },
};

export const isActive = (d: GitDeployment) => d.status === "queued" || d.status === "running";

function duration({ startedAt, finishedAt }: GitDeployment): string | null {
  if (!startedAt || !finishedAt) return null;
  const seconds = Math.max(1, Math.round((new Date(finishedAt).getTime() - new Date(startedAt).getTime()) / 1000));
  return seconds < 60 ? `${seconds} s` : `${Math.floor(seconds / 60)} min ${seconds % 60} s`;
}

/** Historique des déploiements depuis Git, avec le journal de celui qu'on ouvre. */
export default function Deployments({ projectId, deployments }: { projectId: string; deployments: GitDeployment[] }) {
  const [openId, setOpenId] = useState<string | null>(null);

  return (
    <Panel>
      <PanelHeader title="Historique des déploiements" description="Les 50 derniers, lancés par un push ou par le bouton « Déployer »." />
      {deployments.length === 0 ? (
        <EmptyState>Aucun déploiement pour le moment.</EmptyState>
      ) : (
        deployments.map((d) => {
          const open = openId === d.id;
          const { tone, label } = STATUS[d.status];
          return (
            <div key={d.id} className="border-b border-slate-800 last:border-b-0">
              <button
                type="button"
                aria-expanded={open}
                onClick={() => setOpenId(open ? null : d.id)}
                className="grid w-full grid-cols-[100px_minmax(0,1fr)_auto] items-center gap-3 px-3.5 py-2.5 text-left hover:bg-row-hover"
              >
                <StatusDot tone={tone} pulse={d.status === "running"}>
                  {label}
                </StatusDot>
                <span className="min-w-0">
                  <span className="block truncate">
                    {d.commit && <span className="mr-2 font-mono text-[11.5px] text-slate-400">{d.commit.slice(0, 8)}</span>}
                    {d.subject ?? (isActive(d) ? d.step || "En attente…" : "Code non récupéré")}
                  </span>
                  <span className="block truncate text-[11.5px] text-slate-400">
                    {d.trigger === "webhook" ? "push" : "manuel"}
                    {d.branch && ` · ${d.branch}`}
                    {d.author && ` · ${d.author}`}
                    {d.commit !== null && d.commit === d.previousCommit && " · code inchangé"}
                    {isActive(d) && d.subject && d.step && ` · ${d.step}…`}
                  </span>
                </span>
                <span className="text-right font-mono text-[11px] text-slate-400">
                  <span className="block">{new Date(d.createdAt).toLocaleString()}</span>
                  <span className="block">{duration(d)}</span>
                </span>
              </button>
              {open && (
                <div className="space-y-2.5 px-3.5 pb-3.5">
                  {d.message && <ErrorText pre>{d.message}</ErrorText>}
                  <DeploymentLog projectId={projectId} deployment={d} />
                </div>
              )}
            </div>
          );
        })
      )}
    </Panel>
  );
}

function DeploymentLog({ projectId, deployment }: { projectId: string; deployment: GitDeployment }) {
  const [log, setLog] = useState<string | null>(null);
  const active = isActive(deployment);

  useEffect(() => {
    let cancelled = false;
    const load = () =>
      api
        .get<{ log: string }>(`/api/projects/${projectId}/deployments/${deployment.id}/log`)
        .then((data) => !cancelled && setLog(data.log))
        .catch(() => {});
    void load();
    const interval = active ? setInterval(load, 2000) : undefined;
    return () => {
      cancelled = true;
      clearInterval(interval);
    };
  }, [projectId, deployment.id, active]);

  return (
    <pre className="max-h-[50vh] overflow-auto whitespace-pre-wrap break-words rounded-md bg-slate-950 px-3 py-2.5 font-mono text-[11.5px] leading-relaxed text-slate-300">
      {log === null ? "Chargement…" : log.trim() || "Pas encore de sortie."}
    </pre>
  );
}
