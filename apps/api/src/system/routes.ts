import { execFile } from "node:child_process";
import { statfsSync } from "node:fs";
import os from "node:os";
import { promisify } from "node:util";
import { desc } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { requireAuth } from "../auth/guard.js";
import { db } from "../db/client.js";
import { events } from "../db/schema.js";
import { readCaddyfile, writeCaddyfile } from "./caddyfile.js";
import { getContainersSummary } from "./containers.js";
import { getSystemHealth } from "./health.js";
import { listAllImages, pruneDanglingImages, removeImage } from "./images.js";
import { getSshPublicKey } from "./ssh.js";
import { UpdateRequestError, checkForUpdates, getUpdateInfo, requestUpdate } from "./updates.js";

const execFileAsync = promisify(execFile);

// Liste blanche stricte : jamais de nom de service arbitraire passé à sudo.
const RESTARTABLE_SERVICES = { caddy: "caddy" } as const;

const caddyfileSchema = z.object({ content: z.string().min(1) });

export async function systemRoutes(app: FastifyInstance) {
  app.addHook("preHandler", requireAuth);

  app.get("/api/system/ssh-key", async () => {
    return { publicKey: getSshPublicKey() };
  });

  app.get("/api/system/caddyfile", async (request, reply) => {
    try {
      return { content: readCaddyfile() };
    } catch (err) {
      return reply.code(500).send({ error: `Impossible de lire le Caddyfile : ${(err as Error).message}` });
    }
  });

  app.put("/api/system/caddyfile", async (request, reply) => {
    const parsed = caddyfileSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: parsed.error.issues[0]?.message ?? "Requête invalide." });
    }
    try {
      await writeCaddyfile(parsed.data.content);
    } catch (err) {
      return reply.code(400).send({ error: (err as Error).message });
    }
    return { content: parsed.data.content };
  });

  app.get("/api/system/events", async () => {
    return db.select().from(events).orderBy(desc(events.createdAt)).limit(200).all();
  });

  app.post("/api/system/services/:name/restart", async (request, reply) => {
    const { name } = request.params as { name: string };
    const unit = RESTARTABLE_SERVICES[name as keyof typeof RESTARTABLE_SERVICES];
    if (!unit) return reply.code(404).send({ error: `Service inconnu : "${name}".` });
    try {
      await execFileAsync("sudo", ["-n", "systemctl", "restart", unit]);
    } catch (err) {
      return reply.code(500).send({
        error: `Échec du redémarrage de ${unit} : ${(err as Error).message} — le compte système du panel a-t-il bien le droit sudo pour "systemctl restart ${unit}" ?`,
      });
    }
    return { restarted: unit };
  });

  app.get("/api/system/images", async () => {
    return listAllImages();
  });

  app.post("/api/system/images/prune", async (request, reply) => {
    try {
      const output = await pruneDanglingImages();
      return { output };
    } catch (err) {
      return reply.code(500).send({ error: `Échec du nettoyage : ${(err as Error).message}` });
    }
  });

  app.delete("/api/system/images/:id", async (request, reply) => {
    const { id } = request.params as { id: string };
    try {
      await removeImage(id);
    } catch (err) {
      return reply.code(409).send({ error: `Impossible de supprimer l'image (utilisée par un conteneur ?) : ${(err as Error).message}` });
    }
    return reply.code(204).send();
  });

  app.get("/api/system/containers-summary", async (request, reply) => {
    try {
      return await getContainersSummary();
    } catch (err) {
      return reply.code(500).send({ error: `Impossible de lister les conteneurs : ${(err as Error).message}` });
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
