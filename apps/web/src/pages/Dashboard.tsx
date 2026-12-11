import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import type { Event } from "@containerpanel/shared";
import LineChart from "../components/LineChart";
import MultiLineChart from "../components/MultiLineChart";
import { ChartPanel, ErrorText, Loading, MetricCard, PageHeader, Panel, Segmented, SectionTitle } from "../components/ui";
import { CATEGORICAL_COLORS, CHART } from "../lib/chartColors";
import { api } from "../lib/api";
import { formatBytes, formatUptime } from "../lib/format";
import { useProjects } from "../hooks/useProjects";
import { EventRow } from "./admin/AdminEvents";

interface ProjectNetworkSeries {
  projectId: string;
  projectName: string;
  points: { ts: string; netRxBps: number; netTxBps: number }[];
}

interface SystemStats {
  hostname: string;
  platform: string;
  uptime: number;
  cpuCount: number;
  loadAverage: [number, number, number];
  memTotal: number;
  memUsed: number;
  diskTotal: number;
  diskUsed: number;
}

interface SystemMetricSample {
  ts: string;
  cpuLoad1: number;
  memUsed: number;
  memTotal: number;
  diskUsed: number;
  diskTotal: number;
  netRxBps: number;
  netTxBps: number;
}

const POLL_MS = 5000;
const EVENTS_POLL_MS = 15000;
const RANGES = ["1h", "6h", "24h"] as const;
const SPARK_POINTS = 40;

export default function Dashboard() {
  const [stats, setStats] = useState<SystemStats | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [range, setRange] = useState<(typeof RANGES)[number]>("6h");
  const [history, setHistory] = useState<SystemMetricSample[]>([]);
  const [projectNetwork, setProjectNetwork] = useState<ProjectNetworkSeries[]>([]);
  const [netDirection, setNetDirection] = useState<"RX" | "TX">("RX");
  const [events, setEvents] = useState<Event[]>([]);
  const { summary } = useProjects();

  useEffect(() => {
    let cancelled = false;

    async function poll() {
      try {
        const data = await api.get<SystemStats>("/api/system/stats");
        if (!cancelled) {
          setStats(data);
          setError(null);
        }
      } catch {
        if (!cancelled) setError("Impossible de récupérer les métriques système.");
      }
    }

    poll();
    const interval = setInterval(poll, POLL_MS);
    return () => {
      cancelled = true;
      clearInterval(interval);
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    async function loadHistory() {
      const data = await api.get<SystemMetricSample[]>(`/api/system/metrics?range=${range}`);
      if (!cancelled) setHistory(data);
      const net = await api.get<ProjectNetworkSeries[]>(`/api/system/network-by-project?range=${range}`);
      if (!cancelled) setProjectNetwork(net);
    }
    loadHistory();
    const interval = setInterval(loadHistory, POLL_MS);
    return () => {
      cancelled = true;
      clearInterval(interval);
    };
  }, [range]);

  useEffect(() => {
    let cancelled = false;
    async function loadEvents() {
      try {
        const data = await api.get<Event[]>("/api/system/events");
        if (!cancelled) setEvents(data);
      } catch {
        // Bloc secondaire : on garde la dernière liste connue.
      }
    }
    loadEvents();
    const interval = setInterval(loadEvents, EVENTS_POLL_MS);
    return () => {
      cancelled = true;
      clearInterval(interval);
    };
  }, []);

  if (error) return <ErrorText>{error}</ErrorText>;
  if (!stats) return <Loading />;

  const load1 = stats.loadAverage[0];
  const last = history[history.length - 1];

  const toPoints = (fn: (s: SystemMetricSample) => number, samples = history) =>
    samples.map((s) => ({ x: new Date(s.ts).getTime(), y: fn(s) }));
  const recent = history.slice(-SPARK_POINTS);
  const cpuPct = (s: SystemMetricSample) => (s.cpuLoad1 / stats.cpuCount) * 100;
  const memPct = (s: SystemMetricSample) => (s.memUsed / s.memTotal) * 100;
  const diskPct = (s: SystemMetricSample) => (s.diskUsed / s.diskTotal) * 100;

  const memNow = (stats.memUsed / stats.memTotal) * 100;
  const diskNow = (stats.diskUsed / stats.diskTotal) * 100;

  // Le hostname est déjà affiché en tête de sidebar : sa cellule laisse la place aux services.
  const sysCells: [string, string, string?][] = [
    ["Système", stats.platform],
    ["CPU", `${stats.cpuCount} cœurs`],
    ["Uptime", formatUptime(stats.uptime)],
    [
      "Services",
      summary ? `${summary.services.running} / ${summary.services.total} running` : "—",
      summary
        ? `Services des projets du panel. Conteneurs de l'hôte (tous) : ${summary.hostContainers.running} / ${summary.hostContainers.total} running.`
        : undefined,
    ],
    ["Réseau ↓", last ? `${formatBytes(last.netRxBps)}/s` : "—"],
    ["Réseau ↑", last ? `${formatBytes(last.netTxBps)}/s` : "—"],
  ];

  return (
    <div>
      <PageHeader
        title="Dashboard"
        meta={last ? `dernière mesure ${new Date(last.ts).toLocaleTimeString()}` : undefined}
      />

      <Panel className="grid grid-cols-2 sm:grid-cols-3 xl:grid-cols-6">
        {sysCells.map(([k, v, title]) => (
          <div key={k} className="border-b border-r border-slate-800 px-3.5 py-3 xl:border-b-0 [&:nth-child(6)]:border-r-0">
            <div className="text-2xs uppercase tracking-wider text-slate-500">{k}</div>
            <div className="mt-0.5 truncate font-mono text-[13px]" title={title ?? v}>
              {v}
            </div>
          </div>
        ))}
      </Panel>

      <section className="mt-6">
        <SectionTitle hint="instantané, rafraîchi toutes les 5 s">Monitoring</SectionTitle>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
          <MetricCard
            label="Charge (1 min)"
            value={(load1 / stats.cpuCount) * 100}
            detail={`load avg ${load1.toFixed(2)} / ${stats.cpuCount} cœurs`}
            spark={toPoints(cpuPct, recent)}
          />
          <MetricCard
            label="Mémoire"
            value={memNow}
            detail={`${formatBytes(stats.memUsed)} / ${formatBytes(stats.memTotal)}`}
            spark={toPoints(memPct, recent)}
          />
          <MetricCard
            label="Disque (/)"
            value={diskNow}
            detail={`${formatBytes(stats.diskUsed)} / ${formatBytes(stats.diskTotal)}`}
            spark={toPoints(diskPct, recent)}
          />
          <MetricCard
            label="Charge (15 min)"
            value={(stats.loadAverage[2] / stats.cpuCount) * 100}
            detail={`load avg ${stats.loadAverage[2].toFixed(2)}`}
          />
        </div>
      </section>

      <section className="mt-6">
        <SectionTitle actions={<Segmented options={RANGES} value={range} onChange={setRange} ariaLabel="Plage de temps" />}>
          Historique
        </SectionTitle>
        <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
          <ChartPanel
            title="CPU · load 1 min / cœurs"
            value={last && <span style={{ color: CHART.cpu }}>{cpuPct(last).toFixed(0)} %</span>}
          >
            <LineChart points={toPoints(cpuPct)} color={CHART.cpu} height={130} />
          </ChartPanel>
          <ChartPanel title="Mémoire" value={last && <span style={{ color: CHART.mem }}>{memPct(last).toFixed(0)} %</span>}>
            <LineChart points={toPoints(memPct)} color={CHART.mem} height={130} />
          </ChartPanel>
          <ChartPanel title="Disque" value={last && <span style={{ color: CHART.disk }}>{diskPct(last).toFixed(0)} %</span>}>
            <LineChart points={toPoints(diskPct)} color={CHART.disk} height={130} />
          </ChartPanel>
          <ChartPanel
            title="Réseau RX / TX · débit"
            value={
              last && (
                <>
                  <span style={{ color: CHART.rx }}>↓ {formatBytes(last.netRxBps)}/s</span>{" "}
                  <span style={{ color: CHART.tx }}>↑ {formatBytes(last.netTxBps)}/s</span>
                </>
              )
            }
          >
            <MultiLineChart
              height={130}
              series={[
                { id: "rx", label: "↓ RX", color: CHART.rx, points: toPoints((s) => s.netRxBps) },
                { id: "tx", label: "↑ TX", color: CHART.tx, points: toPoints((s) => s.netTxBps) },
              ]}
              formatY={(v) => `${formatBytes(v)}/s`}
            />
          </ChartPanel>
        </div>
      </section>

      <div className="mt-6 grid grid-cols-1 gap-3 xl:grid-cols-[2fr_1fr]">
        <section className="min-w-0">
          <SectionTitle
            actions={
              <Segmented
                options={["RX", "TX"] as const}
                value={netDirection}
                onChange={setNetDirection}
                ariaLabel="Sens du trafic"
              />
            }
          >
            Trafic réseau par projet
          </SectionTitle>
          <Panel className="p-3.5">
            {projectNetwork.length === 0 ? (
              <p className="py-8 text-center text-xs text-slate-400">Pas encore de trafic mesuré par projet.</p>
            ) : (
              <MultiLineChart
                height={170}
                series={projectNetwork.map((p, i) => ({
                  id: p.projectId,
                  label: p.projectName,
                  color: CATEGORICAL_COLORS[i % CATEGORICAL_COLORS.length],
                  points: p.points.map((pt) => ({
                    x: new Date(pt.ts).getTime(),
                    y: netDirection === "RX" ? pt.netRxBps : pt.netTxBps,
                  })),
                }))}
                formatY={(v) => `${formatBytes(v)}/s`}
              />
            )}
          </Panel>
        </section>

        <section className="min-w-0">
          <SectionTitle
            actions={
              <Link to="/admin/events" className="text-xs text-accent hover:underline">
                Tout voir →
              </Link>
            }
          >
            Derniers events
          </SectionTitle>
          <Panel>
            {events.length === 0 ? (
              <p className="px-3.5 py-8 text-center text-xs text-slate-400">Aucun évènement pour le moment.</p>
            ) : (
              events.slice(0, 4).map((e) => <EventRow key={e.id} event={e} compact />)
            )}
          </Panel>
        </section>
      </div>
    </div>
  );
}
