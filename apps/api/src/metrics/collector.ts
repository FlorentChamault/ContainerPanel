import { randomUUID } from "node:crypto";
import { statfsSync } from "node:fs";
import os from "node:os";
import { lt } from "drizzle-orm";
import { isRestoring } from "../backups/jobs.js";
import { config } from "../config.js";
import { db } from "../db/client.js";
import { events, projects, serviceMetrics, systemMetrics } from "../db/schema.js";
import { listServices, serviceContainerId } from "../projects/compose.js";
import { isDeploying } from "../projects/deploymentState.js";
import { containerStats } from "../projects/docker.js";
import { resolveProjectDir } from "../projects/paths.js";
import { checkDisks } from "../storage/alerts.js";
import { clearServiceDownAlert, evaluateThreshold, notifyServiceDown, notifyServiceHealth } from "./alerts.js";
import { parseCpuPercent, parseMemUsageBytes, parseNetIOBytes } from "./parse.js";
import { readNetCounters } from "../system/network.js";

const lastServiceStatus = new Map<string, "running" | "exited" | "not_created">();
const lastServiceNet = new Map<string, { rxBytes: number; txBytes: number; at: number }>();
let lastNet: { rxBytes: number; txBytes: number; at: number } | null = null;

async function collectSystemSample(log: { warn: (obj: unknown, msg: string) => void }) {
  const memTotal = os.totalmem();
  const memUsed = memTotal - os.freemem();
  const disk = statfsSync("/");
  const diskTotal = disk.blocks * disk.bsize;
  const diskUsed = diskTotal - disk.bfree * disk.bsize;
  const cpuLoad1 = os.loadavg()[0];

  const net = readNetCounters();
  const now = Date.now();
  let netRxBps = 0;
  let netTxBps = 0;
  if (lastNet) {
    const elapsedSec = (now - lastNet.at) / 1000;
    if (elapsedSec > 0) {
      netRxBps = Math.max(0, (net.rxBytes - lastNet.rxBytes) / elapsedSec);
      netTxBps = Math.max(0, (net.txBytes - lastNet.txBytes) / elapsedSec);
    }
  }
  lastNet = { ...net, at: now };

  db.insert(systemMetrics)
    .values({
      id: randomUUID(),
      ts: new Date(now),
      cpuLoad1,
      memUsed,
      memTotal,
      diskUsed,
      diskTotal,
      netRxBps,
      netTxBps,
    })
    .run();

  await evaluateThreshold("cpu", "Charge CPU", (cpuLoad1 / os.cpus().length) * 100, config.alertCpuThreshold, log);
  await evaluateThreshold("mem", "Mémoire", (memUsed / memTotal) * 100, config.alertMemThreshold, log);
  // Sans attendre : une alerte peut déclencher un nettoyage de plusieurs minutes.
  void checkDisks(log);
}

async function collectServiceSamples(log: { warn: (obj: unknown, msg: string) => void }) {
  const allProjects = db.select().from(projects).all();
  const now = Date.now();

  for (const project of allProjects) {
    const dir = resolveProjectDir(project);
    const services = await listServices(dir).catch(() => []);

    for (const service of services) {
      const key = `${project.slug}/${service.name}`;
      // Arrêt voulu, pas une panne : remplacement sans coupure (un autre
      // conteneur sert le trafic) ou restauration du projet.
      if (isDeploying(project.id, service.name) || isRestoring(project.slug)) continue;
      const previousStatus = lastServiceStatus.get(key);
      lastServiceStatus.set(key, service.status);

      if (previousStatus === "running" && service.status !== "running") {
        await notifyServiceDown(project.name, service.name, log);
      } else if (service.status === "running") {
        clearServiceDownAlert(project.name, service.name);
      }

      if (service.health === "healthy" || service.health === "unhealthy") {
        await notifyServiceHealth(project.name, service.name, service.health === "healthy", log);
      }

      if (service.status !== "running") continue;

      try {
        const containerId = await serviceContainerId(dir, service.name);
        if (!containerId) continue;
        const stats = await containerStats(containerId);
        const net = parseNetIOBytes(stats.netIO);

        let netRxBps = 0;
        let netTxBps = 0;
        const previousNet = lastServiceNet.get(key);
        // Un redémarrage de conteneur remet le cumul NetIO à zéro — un debit
        // négatif signalerait juste ce reset, pas un vrai débit négatif.
        if (previousNet) {
          const elapsedSec = (now - previousNet.at) / 1000;
          if (elapsedSec > 0) {
            netRxBps = Math.max(0, (net.rx - previousNet.rxBytes) / elapsedSec);
            netTxBps = Math.max(0, (net.tx - previousNet.txBytes) / elapsedSec);
          }
        }
        lastServiceNet.set(key, { rxBytes: net.rx, txBytes: net.tx, at: now });

        db.insert(serviceMetrics)
          .values({
            id: randomUUID(),
            projectId: project.id,
            serviceName: service.name,
            ts: new Date(now),
            cpuPercent: parseCpuPercent(stats.cpuPercent),
            memBytes: parseMemUsageBytes(stats.memUsage),
            netRxBps,
            netTxBps,
          })
          .run();
      } catch (err) {
        log.warn(err, `échec de la collecte de stats pour ${key}`);
      }
    }
  }
}

const EVENTS_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;

function pruneOldSamples() {
  const cutoff = new Date(Date.now() - config.metricsRetentionMs);
  db.delete(systemMetrics).where(lt(systemMetrics.ts, cutoff)).run();
  db.delete(serviceMetrics).where(lt(serviceMetrics.ts, cutoff)).run();
  db.delete(events).where(lt(events.createdAt, new Date(Date.now() - EVENTS_RETENTION_MS))).run();
}

export function startMetricsCollector(log: { warn: (obj: unknown, msg: string) => void }): void {
  async function tick() {
    await collectSystemSample(log);
    await collectServiceSamples(log);
    pruneOldSamples();
  }

  tick();
  setInterval(tick, config.metricsIntervalMs);
}
