import { mkdirSync } from "node:fs";
import { isAbsolute, relative } from "node:path";
import { eq } from "drizzle-orm";
import type { FastifyInstance, FastifyReply } from "fastify";
import { z } from "zod";
import {
  type ProjectBackupInfo,
  type ProjectSnapshots,
  backupSettingsSchema,
  type CloudDestinationResult,
  createBackupDestinationSchema,
  finishCloudDestinationSchema,
  projectBackupSettingsSchema,
  reconnectCloudDestinationSchema,
  restoreRequestSchema,
  startCloudDestinationSchema,
} from "@containerpanel/shared";
import { requireAuth } from "../auth/guard.js";
import { config } from "../config.js";
import { db } from "../db/client.js";
import { projectBackupSettings, projects } from "../db/schema.js";
import { describeProject, getProjectBackupSettings, projectTag, snapshotContent } from "./engine.js";
import {
  BackupRequestError,
  findDestination,
  getBackupOverview,
  isBackupBusy,
  recentRuns,
  requestFullBackup,
  requestProjectBackup,
  requestRestore,
} from "./jobs.js";
import { OAuthError, finishAuthorization, startAuthorization } from "./oauth.js";
import { ResticError, checkRepository, listSnapshots, openOrInitRepository } from "./restic.js";
import { DEFAULT_LOCAL_REPO, destinationLocation, isCloud, newCloudDestination, newDestination, publicDestination, readBackupConfig, updateBackupConfig } from "./store.js";

// Un dépôt dans le dossier des projets se sauvegarderait lui-même.
function insideProjects(path: string): boolean {
  const rel = relative(config.projectsRoot, path);
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

export async function backupRoutes(app: FastifyInstance) {
  app.addHook("preHandler", requireAuth);

  // Erreurs attendues : message lisible, sans trace dans les logs.
  app.setErrorHandler((err, _request, reply) => {
    if (err instanceof BackupRequestError) return reply.code(409).send({ error: err.message });
    if (err instanceof OAuthError) return reply.code(400).send({ error: err.message });
    if (err instanceof ResticError) return reply.code(502).send({ error: err.message });
    if (err instanceof z.ZodError) return reply.code(400).send({ error: err.issues[0]?.message ?? "Requête invalide." });
    app.log.error(err);
    return reply.code(500).send({ error: (err as Error).message });
  });

  function findProject(id: string, reply: FastifyReply) {
    const project = db.select().from(projects).where(eq(projects.id, id)).get();
    if (!project) reply.code(404).send({ error: "Projet introuvable." });
    return project;
  }

  app.get("/api/backups", async () => getBackupOverview());

  app.put("/api/backups/settings", async (request) => {
    const settings = backupSettingsSchema.parse(request.body);
    updateBackupConfig((c) => {
      const s = c.settings;
      const scheduleChanged =
        s.enabled !== settings.enabled ||
        s.frequency !== settings.frequency ||
        s.hour !== settings.hour ||
        s.minute !== settings.minute ||
        s.weekday !== settings.weekday;
      // Nouvelle planification : on repart de maintenant, sans rattraper une
      // échéance que l'ancienne n'avait pas.
      if (scheduleChanged) c.lastScheduledAt = new Date().toISOString();
      c.settings = settings;
    });
    return getBackupOverview();
  });

  app.post("/api/backups/run", async (_request, reply) => {
    requestFullBackup("manual", app.log);
    return reply.code(202).send(getBackupOverview());
  });

  // --- Destinations ---

  app.post("/api/backups/destinations", async (request, reply) => {
    const destination = newDestination(createBackupDestinationSchema.parse(request.body));
    request.auditTarget = destination.name;
    if (destination.type === "local" && insideProjects(destination.path)) {
      throw new BackupRequestError("Le dépôt ne peut pas être dans le dossier des projets.");
    }
    const location = destinationLocation(destination);
    if (readBackupConfig().destinations.some((d) => destinationLocation(d) === location)) {
      throw new BackupRequestError("Cette destination existe déjà.");
    }
    if (destination.type === "local" && destination.path === DEFAULT_LOCAL_REPO) {
      mkdirSync(destination.path, { recursive: true, mode: 0o700 });
    }
    const outcome = await openOrInitRepository(destination);
    updateBackupConfig((c) => c.destinations.push(destination));
    return reply.code(201).send({ destination: publicDestination(destination), outcome, password: destination.password });
  });

  // Google Drive et Dropbox : on donne l'adresse où se connecter ; le fournisseur
  // renvoie ensuite le navigateur vers la page des sauvegardes, qui appelle `finish`.
  app.post("/api/backups/destinations/cloud", async (request) => {
    const { origin, ...input } = startCloudDestinationSchema.parse(request.body);
    const { provider, clientId, clientSecret } = input;
    request.auditTarget = input.name;
    return { url: startAuthorization(origin, { provider, clientId, clientSecret, target: { input: { origin, ...input } } }) };
  });

  app.post("/api/backups/destinations/:id/reconnect", async (request) => {
    const { origin } = reconnectCloudDestinationSchema.parse(request.body);
    const destination = findDestination((request.params as { id: string }).id);
    if (!isCloud(destination)) throw new BackupRequestError("Cette destination n'a pas de connexion à renouveler.");
    request.auditTarget = destination.name;
    const { type: provider, clientId, clientSecret, id } = destination;
    return { url: startAuthorization(origin, { provider, clientId, clientSecret, target: { destinationId: id } }) };
  });

  app.post("/api/backups/destinations/cloud/finish", async (request, reply) => {
    const { state, code } = finishCloudDestinationSchema.parse(request.body);
    const { request: started, refreshToken } = await finishAuthorization(state, code);
    const { target } = started;
    if ("destinationId" in target) {
      const destination = findDestination(target.destinationId);
      request.auditTarget = destination.name;
      const updated = { ...destination, refreshToken } as typeof destination;
      // Vérifié avant d'être enregistré : on a pu se connecter à un autre compte.
      await checkRepository(updated);
      updateBackupConfig((c) => (c.destinations = c.destinations.map((d) => (d.id === updated.id ? updated : d))));
      return { destination: publicDestination(updated), password: null } satisfies CloudDestinationResult;
    }
    const destination = newCloudDestination(target.input, refreshToken);
    request.auditTarget = destination.name;
    await openOrInitRepository(destination);
    updateBackupConfig((c) => c.destinations.push(destination));
    return reply.code(201).send({ destination: publicDestination(destination), password: destination.password } satisfies CloudDestinationResult);
  });

  app.patch("/api/backups/destinations/:id", async (request) => {
    const { id } = request.params as { id: string };
    const { enabled } = z.object({ enabled: z.boolean() }).parse(request.body);
    request.auditTarget = findDestination(id).name;
    updateBackupConfig((c) => {
      for (const d of c.destinations) if (d.id === id) d.enabled = enabled;
    });
    return getBackupOverview();
  });

  // Oublie la destination ; les sauvegardes déjà envoyées restent dans le dépôt.
  app.delete("/api/backups/destinations/:id", async (request) => {
    const { id } = request.params as { id: string };
    request.auditTarget = findDestination(id).name;
    if (isBackupBusy()) throw new BackupRequestError("Une sauvegarde ou une restauration est en cours.");
    updateBackupConfig((c) => (c.destinations = c.destinations.filter((d) => d.id !== id)));
    return getBackupOverview();
  });

  app.post("/api/backups/destinations/:id/test", async (request) => {
    await checkRepository(findDestination((request.params as { id: string }).id));
    return { ok: true };
  });

  // POST et pas GET : un secret ne doit pas finir dans un cache.
  app.post("/api/backups/destinations/:id/password", async (request, reply) => {
    const { name, password } = findDestination((request.params as { id: string }).id);
    request.auditTarget = name;
    return reply.header("cache-control", "no-store").send({ password });
  });

  // --- Projet ---

  app.get("/api/projects/:id/backups", async (request, reply) => {
    const project = findProject((request.params as { id: string }).id, reply);
    if (!project) return reply;
    return {
      settings: getProjectBackupSettings(project.id),
      ...(await describeProject(project)),
      runs: recentRuns(20, project.slug),
    } satisfies ProjectBackupInfo;
  });

  app.put("/api/projects/:id/backups/settings", async (request, reply) => {
    const project = findProject((request.params as { id: string }).id, reply);
    if (!project) return reply;
    const settings = projectBackupSettingsSchema.parse(request.body);
    db.insert(projectBackupSettings)
      .values({ projectId: project.id, ...settings })
      .onConflictDoUpdate({ target: projectBackupSettings.projectId, set: settings })
      .run();
    return settings;
  });

  app.post("/api/projects/:id/backups/run", async (request, reply) => {
    const project = findProject((request.params as { id: string }).id, reply);
    if (!project) return reply;
    requestProjectBackup(project, app.log);
    return reply.code(202).send(getBackupOverview());
  });

  app.get("/api/projects/:id/backups/snapshots", async (request, reply) => {
    const project = findProject((request.params as { id: string }).id, reply);
    if (!project) return reply;
    const result: ProjectSnapshots = { snapshots: [], errors: [] };
    await Promise.all(
      readBackupConfig().destinations.map(async (d) => {
        try {
          for (const s of await listSnapshots(d, projectTag(project.slug))) {
            result.snapshots.push({
              id: s.id,
              destinationId: d.id,
              destinationName: d.name,
              time: s.time,
              trigger: s.tags?.find((t) => t.startsWith("trigger:"))?.slice("trigger:".length) ?? null,
              sizeBytes: s.summary?.total_bytes_processed ?? null,
            });
          }
        } catch (err) {
          result.errors.push({ destinationName: d.name, error: (err as Error).message });
        }
      }),
    );
    result.snapshots.sort((a, b) => Date.parse(b.time) - Date.parse(a.time));
    return result;
  });

  app.get("/api/projects/:id/backups/snapshots/:destinationId/:snapshotId", async (request, reply) => {
    const { id, destinationId, snapshotId } = request.params as { id: string; destinationId: string; snapshotId: string };
    if (!findProject(id, reply)) return reply;
    z.string().regex(/^[0-9a-f]{8,64}$/, "Identifiant de sauvegarde invalide.").parse(snapshotId);
    return snapshotContent(findDestination(destinationId), snapshotId);
  });

  app.post("/api/projects/:id/backups/restore", async (request, reply) => {
    const project = findProject((request.params as { id: string }).id, reply);
    if (!project) return reply;
    requestRestore(project, restoreRequestSchema.parse(request.body), app.log);
    return reply.code(202).send(getBackupOverview());
  });
}
