import { useCallback, useEffect, useRef, useState } from "react";
import { Brush, RefreshCw } from "lucide-react";
import type { CleanStorageInput, CleanupProgress, CleanupRun, CleanupState, StorageReport } from "@containerpanel/shared";
import { formatDate } from "../../components/backups/shared";
import CleanupPicker from "../../components/storage/CleanupPicker";
import StorageSettingsForm from "../../components/storage/StorageSettingsForm";
import { Button, CodeBlock, ErrorText, IconButton, Loading, PageHeader, Panel, PanelHeader, StatusDot } from "../../components/ui";
import { api, ApiError } from "../../lib/api";
import { formatBytes } from "../../lib/format";

const TRIGGERS: Record<CleanupRun["trigger"], string> = { manual: "manuel", schedule: "automatique", alert: "sur alerte disque" };

const USAGE = [
  { key: "images", label: "Images", color: "bg-sky-400" },
  { key: "buildCache", label: "Cache de build", color: "bg-violet-400" },
  { key: "volumes", label: "Volumes", color: "bg-teal-400" },
  { key: "containers", label: "Conteneurs", color: "bg-slate-400" },
] as const;

export default function AdminStorage() {
  const [report, setReport] = useState<StorageReport | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [progress, setProgress] = useState<CleanupProgress | null>(null);
  const [starting, setStarting] = useState(false);
  const [last, setLast] = useState<CleanupRun | null>(null);
  // Nettoyage suivi par cette page : lancé ici, dans un autre onglet, ou tout seul.
  const followed = useRef(false);

  const attempt = useCallback(async (action: () => Promise<void>) => {
    setError(null);
    try {
      await action();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "L'opération a échoué.");
    }
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    await attempt(async () => setReport(await api.get<StorageReport>("/api/system/storage")));
    setLoading(false);
  }, [attempt]);

  useEffect(() => {
    void load();
  }, [load]);

  const show = useCallback((state: CleanupState) => {
    setProgress(state.current);
    setLast(state.last);
    if (state.current) {
      followed.current = true;
    } else if (followed.current) {
      followed.current = false;
      if (state.error) setError(state.error);
      void api.get<StorageReport>("/api/system/storage").then(setReport, () => {});
    }
  }, []);

  const cleaning = progress !== null;
  useEffect(() => {
    const refresh = () => api.get<CleanupState>("/api/system/storage/clean").then(show, () => {});
    void refresh();
    const timer = setInterval(refresh, cleaning ? 1000 : 10_000);
    return () => clearInterval(timer);
  }, [cleaning, show]);

  async function clean(selection: CleanStorageInput) {
    setStarting(true);
    await attempt(async () => {
      followed.current = true;
      show(await api.post<CleanupState>("/api/system/storage/clean", selection));
    });
    setStarting(false);
  }

  return (
    <div className="space-y-5">
      <PageHeader
        title="Stockage"
        actions={
          <IconButton label="Actualiser" onClick={load} disabled={loading || cleaning}>
            <RefreshCw size={14} className={loading ? "animate-spin" : ""} />
          </IconButton>
        }
      />
      {error && <ErrorText>{error}</ErrorText>}
      {progress ? <Progress progress={progress} /> : last && <LastCleanup run={last} />}

      {!report ? (
        !error && <Loading label="Analyse du disque… (quelques secondes)" />
      ) : (
        <>
          <div className="grid gap-3 lg:grid-cols-2">
            <DiskUsage report={report} />
            <DockerUsage usage={report.usage} />
          </div>

          <Panel>
            <PanelHeader
              title="Nettoyer"
              description="N'apparaît ici que ce dont aucun conteneur, aucun projet du panel ni aucune sauvegarde ne se sert."
            />
            {progress ? (
              <p className="px-3.5 py-6 text-center text-[13px] text-slate-400">
                Disponible à la fin du nettoyage en cours.
              </p>
            ) : (
              <CleanupPicker key={report.lastCleanup?.at} report={report} cleaning={starting} onClean={clean} icon={<Brush size={13} />} />
            )}
          </Panel>

          <Panel>
            <PanelHeader title="Alertes et nettoyage automatique" />
            <StorageSettingsForm initial={report.settings} onSaved={(settings) => setReport({ ...report, settings })} />
          </Panel>
        </>
      )}
      {error && !report && (
        <Button size="sm" onClick={load}>
          Réessayer
        </Button>
      )}
    </div>
  );
}

function Progress({ progress: { trigger, startedAt, step, done, total, freedBytes } }: { progress: CleanupProgress }) {
  const seconds = Math.max(0, Math.round((Date.now() - Date.parse(startedAt)) / 1000));
  return (
    <Panel className="space-y-2.5 p-3.5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <StatusDot tone="warn" pulse>
          Nettoyage {TRIGGERS[trigger]} en cours
        </StatusDot>
        <span className="font-mono text-[11.5px] text-slate-400">
          {total > 0 && `${done} / ${total} · ${formatBytes(freedBytes)} libérés · `}
          {seconds < 60 ? `${seconds} s` : `${Math.floor(seconds / 60)} min ${seconds % 60} s`}
        </span>
      </div>
      <div
        role="progressbar"
        aria-label="Avancement du nettoyage"
        aria-valuemin={0}
        aria-valuemax={total || 1}
        aria-valuenow={done}
        className="h-2 overflow-hidden rounded-sm bg-slate-800"
      >
        <div className="h-full bg-accent transition-[width] duration-500" style={{ width: total > 0 ? `${(done / total) * 100}%` : 0 }} />
      </div>
      <p className="truncate text-xs text-slate-400" title={step}>
        {step}…{step.startsWith("Cache de build") && " C'est l'étape la plus longue, parfois plusieurs minutes."}
      </p>
      <p className="text-[11.5px] text-slate-500">Vous pouvez quitter cette page : le nettoyage continue sur le serveur.</p>
    </Panel>
  );
}

function LastCleanup({ run }: { run: CleanupRun }) {
  const failed = run.errors.length;
  return (
    <Panel className="space-y-2 p-3.5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <StatusDot tone={failed > 0 ? "warn" : "ok"}>
          Dernier nettoyage ({TRIGGERS[run.trigger]}) {failed > 0 ? `terminé avec ${failed} erreur${failed > 1 ? "s" : ""}` : "réussi"}
        </StatusDot>
        <span className="font-mono text-[11.5px] text-slate-400">{formatDate(run.at)}</span>
      </div>
      <p className="text-xs text-slate-400">
        {run.removed} élément{run.removed > 1 ? "s" : ""} supprimé{run.removed > 1 ? "s" : ""}, {formatBytes(run.freedBytes)} libérés.
      </p>
      {failed > 0 && <CodeBlock className="max-h-48 overflow-auto text-warn">{run.errors.join("\n")}</CodeBlock>}
    </Panel>
  );
}

function DiskUsage({ report: { disks, settings } }: { report: StorageReport }) {
  return (
    <Panel className="space-y-3.5 p-3.5">
      {disks.map((disk) => {
        const tone = disk.percent >= settings.criticalPercent ? "crit" : disk.percent >= settings.warningPercent ? "warn" : "ok";
        return (
          <div key={disk.path} className="space-y-1.5">
            <div className="flex items-baseline justify-between gap-3">
              <span className="text-2xs uppercase tracking-wider text-slate-400">
                Disque <span className="font-mono normal-case">{disk.path}</span>
              </span>
              <span className="font-mono text-[11.5px]">
                {formatBytes(disk.usedBytes)} / {formatBytes(disk.totalBytes)}
              </span>
            </div>
            <div className="relative h-2 overflow-hidden rounded-sm bg-slate-800">
              <div className={`h-full ${{ ok: "bg-accent", warn: "bg-warn", crit: "bg-crit" }[tone]}`} style={{ width: `${disk.percent}%` }} />
              {[settings.warningPercent, settings.criticalPercent].map((p) => (
                <i key={p} className="absolute inset-y-0 w-px bg-slate-500" style={{ left: `${p}%` }} aria-hidden />
              ))}
            </div>
            <p className={`font-mono text-[11px] ${{ ok: "text-slate-400", warn: "text-warn", crit: "text-crit" }[tone]}`}>
              {disk.percent.toFixed(0)} % occupé · alertes à {settings.warningPercent} et {settings.criticalPercent} %
            </p>
          </div>
        );
      })}
    </Panel>
  );
}

function DockerUsage({ usage }: { usage: StorageReport["usage"] }) {
  const total = USAGE.reduce((sum, { key }) => sum + usage[key], 0);
  return (
    <Panel className="space-y-2.5 p-3.5">
      <div className="flex items-baseline justify-between gap-3">
        <span className="text-2xs uppercase tracking-wider text-slate-400">Docker</span>
        <span className="font-mono text-[11.5px]">{formatBytes(total)}</span>
      </div>
      <div className="flex h-2 gap-0.5 overflow-hidden rounded-sm bg-slate-800" aria-hidden>
        {USAGE.map(({ key, color }) => total > 0 && <i key={key} className={color} style={{ width: `${(usage[key] / total) * 100}%` }} />)}
      </div>
      <dl className="grid grid-cols-2 gap-x-5 gap-y-1 text-xs">
        {USAGE.map(({ key, label, color }) => (
          <div key={key} className="flex items-center justify-between gap-2">
            <dt className="flex items-center gap-1.5 text-slate-400">
              <i className={`h-2 w-2 rounded-sm ${color}`} />
              {label}
            </dt>
            <dd className="font-mono text-[11.5px]">{formatBytes(usage[key])}</dd>
          </div>
        ))}
      </dl>
    </Panel>
  );
}
