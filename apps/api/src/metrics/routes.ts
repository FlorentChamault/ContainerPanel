import { and, eq, gte } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import type { ProjectServicesMetrics } from "@containerpanel/shared";
import { config } from "../config.js";
import { requireAuth } from "../auth/guard.js";
import { db } from "../db/client.js";
import { projects, serviceMetrics, systemMetrics } from "../db/schema.js";

// Regroupe les échantillons par tranche de 5s : les services d'un même
// projet sont collectés en séquence dans un seul tick (~30s par défaut),
// leurs timestamps sont donc à quelques millisecondes près l'un de l'autre
// — cette tranche les fait tomber dans le même point du graphe.
const BUCKET_MS = 5000;

const DEFAULT_LATEST_POINTS = 24;
const MAX_LATEST_POINTS = 120;

const RANGE_MS: Record<string, number> = {
  "1h": 60 * 60 * 1000,
  "6h": 6 * 60 * 60 * 1000,
  "24h": 24 * 60 * 60 * 1000,
};

function rangeSince(range: unknown): Date {
  const ms = RANGE_MS[typeof range === "string" ? range : ""] ?? RANGE_MS["6h"];
  return new Date(Date.now() - ms);
}

export async function metricsRoutes(app: FastifyInstance) {
  app.addHook("preHandler", requireAuth);

  app.get("/api/system/metrics", async (request) => {
    const { range } = request.query as { range?: string };
    return db
      .select()
      .from(systemMetrics)
      .where(gte(systemMetrics.ts, rangeSince(range)))
      .orderBy(systemMetrics.ts)
      .all();
  });

  app.get("/api/system/network-by-project", async (request) => {
    const { range } = request.query as { range?: string };
    const since = rangeSince(range);

    const rows = db
      .select({
        projectId: serviceMetrics.projectId,
        ts: serviceMetrics.ts,
        netRxBps: serviceMetrics.netRxBps,
        netTxBps: serviceMetrics.netTxBps,
      })
      .from(serviceMetrics)
      .where(gte(serviceMetrics.ts, since))
      .all();

    const projectNames = new Map(db.select({ id: projects.id, name: projects.name }).from(projects).all().map((p) => [p.id, p.name]));

    const byProject = new Map<string, Map<number, { netRxBps: number; netTxBps: number }>>();
    for (const row of rows) {
      const bucket = Math.round(row.ts.getTime() / BUCKET_MS) * BUCKET_MS;
      if (!byProject.has(row.projectId)) byProject.set(row.projectId, new Map());
      const buckets = byProject.get(row.projectId)!;
      const existing = buckets.get(bucket) ?? { netRxBps: 0, netTxBps: 0 };
      buckets.set(bucket, {
        netRxBps: existing.netRxBps + row.netRxBps,
        netTxBps: existing.netTxBps + row.netTxBps,
      });
    }

    return [...byProject.entries()]
      .filter(([projectId]) => projectNames.has(projectId))
      .map(([projectId, buckets]) => ({
        projectId,
        projectName: projectNames.get(projectId)!,
        points: [...buckets.entries()]
          .sort(([a], [b]) => a - b)
          .map(([ts, v]) => ({ ts: new Date(ts).toISOString(), netRxBps: v.netRxBps, netTxBps: v.netTxBps })),
      }));
  });

  app.get("/api/projects/:id/services/:name/metrics", async (request) => {
    const { id, name } = request.params as { id: string; name: string };
    const { range } = request.query as { range?: string };
    return db
      .select()
      .from(serviceMetrics)
      .where(
        and(eq(serviceMetrics.projectId, id), eq(serviceMetrics.serviceName, name), gte(serviceMetrics.ts, rangeSince(range))),
      )
      .orderBy(serviceMetrics.ts)
      .all();
  });

  // Derniers points de chaque service d'un projet en une seule requête (au
  // lieu d'un appel par service) : alimente les colonnes CPU/Mémoire de la
  // page projet, interrogée toutes les 5 s.
  app.get("/api/projects/:id/services-metrics", async (request): Promise<ProjectServicesMetrics> => {
    const { id } = request.params as { id: string };
    const { points } = request.query as { points?: string };
    const n = Math.min(Math.max(Number.parseInt(points ?? "", 10) || DEFAULT_LATEST_POINTS, 1), MAX_LATEST_POINTS);
    // Fenêtre juste assez large pour n points (+ marge pour les ticks manqués).
    const since = new Date(Date.now() - n * config.metricsIntervalMs * 2);

    const rows = db
      .select({
        serviceName: serviceMetrics.serviceName,
        ts: serviceMetrics.ts,
        cpuPercent: serviceMetrics.cpuPercent,
        memBytes: serviceMetrics.memBytes,
      })
      .from(serviceMetrics)
      .where(and(eq(serviceMetrics.projectId, id), gte(serviceMetrics.ts, since)))
      .orderBy(serviceMetrics.ts)
      .all();

    const services: ProjectServicesMetrics["services"] = {};
    for (const row of rows) {
      (services[row.serviceName] ??= []).push({
        ts: row.ts.toISOString(),
        cpuPercent: row.cpuPercent,
        memBytes: row.memBytes,
      });
    }
    for (const name of Object.keys(services)) services[name] = services[name].slice(-n);

    return { intervalMs: config.metricsIntervalMs, services };
  });
}
