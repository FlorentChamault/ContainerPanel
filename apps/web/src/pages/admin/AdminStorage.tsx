import { useCallback, useEffect, useState } from "react";
import { Brush, RefreshCw } from "lucide-react";
import type { CleanupRun, CleanStorageInput, StorageReport } from "@containerpanel/shared";
import { formatDate } from "../../components/backups/shared";
import CleanupPicker from "../../components/storage/CleanupPicker";
import StorageSettingsForm from "../../components/storage/StorageSettingsForm";
import { Button, CodeBlock, ErrorText, IconButton, Loading, PageHeader, Panel, PanelHeader } from "../../components/ui";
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
  const [cleaning, setCleaning] = useState(false);
  const [result, setResult] = useState<CleanupRun | null>(null);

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

  async function clean(selection: CleanStorageInput) {
    setCleaning(true);
    setResult(null);
    await attempt(async () => {
      const done = await api.post<{ run: CleanupRun; report: StorageReport }>("/api/system/storage/clean", selection);
      setResult(done.run);
      setReport(done.report);
    });
    setCleaning(false);
  }

  return (
    <div className="space-y-5">
      <PageHeader
        title="Stockage"
        meta={
          report?.lastCleanup &&
          `dernier nettoyage : ${formatDate(report.lastCleanup.at)} (${TRIGGERS[report.lastCleanup.trigger]}), ${formatBytes(report.lastCleanup.freedBytes)} libérés`
        }
        actions={
          <IconButton label="Actualiser" onClick={load} disabled={loading || cleaning}>
            <RefreshCw size={14} className={loading ? "animate-spin" : ""} />
          </IconButton>
        }
      />
      {error && <ErrorText>{error}</ErrorText>}
      {result && (
        <div className="space-y-2">
          <p className="text-[13px] text-ok">
            Nettoyage terminé : {result.removed} élément{result.removed > 1 ? "s" : ""} supprimé{result.removed > 1 ? "s" : ""},{" "}
            {formatBytes(result.freedBytes)} libérés.
          </p>
          {result.errors.length > 0 && <CodeBlock className="text-warn">{result.errors.join("\n")}</CodeBlock>}
        </div>
      )}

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
            <CleanupPicker key={report.lastCleanup?.at} report={report} cleaning={cleaning} onClean={clean} icon={<Brush size={13} />} />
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
