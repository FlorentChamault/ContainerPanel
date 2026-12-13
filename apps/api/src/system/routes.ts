import { statfsSync } from "node:fs";
import os from "node:os";
import { desc } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { saveFileSchema } from "@containerpanel/shared";
import { requireAuth } from "../auth/guard.js";
import { isBackupBusy } from "../backups/jobs.js";
import { isCleaning } from "../storage/clean.js";
import { db } from "../db/client.js";
import { events } from "../db/schema.js";
import { listSites } from "../proxy/sites.js";
import { readCaddyfile, writeCaddyfile } from "./caddyfile.js";
import { CaddyRestartError, caddyRestartStatus, requestCaddyRestart } from "./caddyRestart.js";
import { isDeploying } from "../projects/deploymentState.js";
import { FILE_CHANGED, editedFile, fileVersion } from "../projects/fileVersion.js";
import { isTaskRunning } from "../projects/tasks.js";
import { getContainersSummary } from "./containers.js";
import { FirewallError, firewallReport } from "./firewall.js";
import { getSystemHealth } from "./health.js";
import { getSshPublicKey } from "./ssh.js";
import { UpdateRequestError, checkForUpdates, getUpdateInfo, requestUpdate } from "./updates.js";

// Liste blanche stricte des services système redémarrables depuis le panel,
// chacun via son propre déclencheur systemd (voir caddyRestart.ts).
const RESTARTABLE_SERVICES = {
  caddy: { request: requestCaddyRestart, status: caddyRestartStatus },
} as const;

function restartableService(name: string) {
  return Object.hasOwn(RESTARTABLE_SERVICES, name)
    ? RESTARTABLE_SERVICES[name as keyof typeof RESTARTABLE_SERVICES]
    : null;
}

export async function systemRoutes(app: FastifyInstance) {
  app.addHook("preHandler", requireAuth);

  app.get("/api/system/ssh-key", async () => {
    return { publicKey: getSshPublicKey() };
  });

  app.get("/api/system/caddy/sites", async (_request, reply) => {
    try {
      return await listSites();
    } catch (err) {
      return reply.code(502).send({ error: (err as Error).message });
    }
  });

  app.get("/api/system/caddyfile", async (request, reply) => {
    try {
      return editedFile(readCaddyfile());
    } catch (err) {
      return reply.code(500).send({ error: `Impossible de lire le Caddyfile : ${(err as Error).message}` });
    }
  });

  app.put("/api/system/caddyfile", async (request, reply) => {
    const parsed = saveFileSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: parsed.error.issues[0]?.message ?? "Requête invalide." });
    }
    if (!parsed.data.content.trim()) return reply.code(400).send({ error: "Le Caddyfile ne peut pas être vide." });
    if (fileVersion(readCaddyfile()) !== parsed.data.version) return reply.code(409).send(FILE_CHANGED);
    try {
      await writeCaddyfile(parsed.data.content);
    } catch (err) {
      return reply.code(400).send({ error: (err as Error).message });
    }
    // Relu : le bloc des imports a pu être régénéré.
    return editedFile(readCaddyfile());
  });

  app.get("/api/system/events", async () => {
    return db.select().from(events).orderBy(desc(events.createdAt)).limit(200).all();
  });

  // Répond avant le redémarrage (voir caddyRestart.ts) ; le résultat se lit
  // ensuite avec le GET ci-dessous.
  app.post("/api/system/services/:name/restart", async (request, reply) => {
    const { name } = request.params as { name: string };
    const service = restartableService(name);
    if (!service) return reply.code(404).send({ error: `Service inconnu : "${name}".` });
    try {
      await service.request(app.log);
    } catch (err) {
      if (err instanceof CaddyRestartError) return reply.code(503).send({ error: err.message });
      throw err;
    }
    return reply.code(202).send(service.status());
  });

  app.get("/api/system/services/:name/restart", async (request, reply) => {
    const { name } = request.params as { name: string };
    const service = restartableService(name);
    if (!service) return reply.code(404).send({ error: `Service inconnu : "${name}".` });
    return service.status();
  });

  app.get("/api/system/containers-summary", async (request, reply) => {
    try {
      return await getContainersSummary();
    } catch (err) {
      return reply.code(500).send({ error: `Impossible de lister les conteneurs : ${(err as Error).message}` });
    }
  });

  app.get("/api/system/firewall", async (_request, reply) => {
    try {
      return await firewallReport();
    } catch (err) {
      if (err instanceof FirewallError) return reply.code(503).send({ error: err.message });
      throw err;
    }
  });

  app.get("/api/system/health", async () => {
    return getSystemHealth();
  });

  app.get("/api/system/update", async () => {
    return getUpdateInfo();
  });

  app.post("/api/system/update/check", async () => {
    await checkForUpdates();
    return getUpdateInfo();
  });

  app.post("/api/system/update", async (request, reply) => {
    // La mise à jour redémarre le panel : elle couperait l'opération en plein milieu.
    if (isBackupBusy()) {
      return reply.code(409).send({ error: "Une sauvegarde ou une restauration est en cours : attendez qu'elle se termine." });
    }
    if (isDeploying()) {
      return reply.code(409).send({ error: "Un service est en cours de remplacement : attendez la fin." });
    }
    if (isTaskRunning()) {
      return reply.code(409).send({ error: "Une tâche planifiée est en cours : attendez la fin, ou arrêtez-la dans son projet." });
    }
    if (isCleaning()) {
      return reply.code(409).send({ error: "Un nettoyage de Docker est en cours : attendez la fin." });
    }
    try {
      await requestUpdate();
    } catch (err) {
      if (err instanceof UpdateRequestError) return reply.code(409).send({ error: err.message });
      return reply.code(500).send({ error: `Impossible de demander la mise à jour : ${(err as Error).message}` });
    }
    return reply.code(202).send(await getUpdateInfo());
  });

  app.get("/api/system/stats", async () => {
    const memTotal = os.totalmem();
    const memFree = os.freemem();

    const disk = statfsSync("/");
    const diskTotal = disk.blocks * disk.bsize;
    const diskFree = disk.bfree * disk.bsize;

    return {
      hostname: os.hostname(),
      platform: `${os.type()} ${os.release()}`,
      uptime: os.uptime(),
      cpuCount: os.cpus().length,
      loadAverage: os.loadavg(),
      memTotal,
      memUsed: memTotal - memFree,
      diskTotal,
      diskUsed: diskTotal - diskFree,
    };
  });
}
