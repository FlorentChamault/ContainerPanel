import { eq } from "drizzle-orm";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { taskInputSchema } from "@containerpanel/shared";
import { requireAuth } from "../auth/guard.js";
import { db } from "../db/client.js";
import { projects } from "../db/schema.js";
import { TaskError, createTask, deleteTask, findTask, listTasks, nextRuns, readRunLog, runTaskNow, stopTask, updateTask } from "./tasks.js";

class NotFound extends Error {}

export async function taskRoutes(app: FastifyInstance) {
  app.addHook("preHandler", requireAuth);
  app.setErrorHandler((err, _request, reply) => {
    if (err instanceof NotFound) return reply.code(404).send({ error: err.message });
    if (err instanceof TaskError) return reply.code(409).send({ error: err.message });
    if (err instanceof z.ZodError) return reply.code(400).send({ error: err.issues[0]?.message ?? "Requête invalide." });
    app.log.error(err);
    return reply.code(500).send({ error: (err as Error).message });
  });

  function projectOf(request: FastifyRequest) {
    const project = db.select().from(projects).where(eq(projects.id, (request.params as { id: string }).id)).get();
    if (!project) throw new NotFound("Projet introuvable.");
    return project;
  }
  function taskOf(request: FastifyRequest) {
    const project = projectOf(request);
    const task = findTask(project.id, (request.params as { taskId: string }).taskId);
    if (!task) throw new NotFound("Tâche introuvable.");
    request.auditTarget = `${project.name} / ${task.name}`;
    return { project, task };
  }

  // Aperçu pendant la saisie, à l'heure du serveur.
  app.get("/api/cron/next", async (request) => {
    const { schedule } = z.object({ schedule: z.string().max(100) }).parse(request.query);
    return { runs: nextRuns(schedule.trim(), 3).map((d) => d.toISOString()), timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone };
  });

  app.get("/api/projects/:id/tasks", async (request) => listTasks(projectOf(request).id));

  app.post("/api/projects/:id/tasks", async (request, reply) => {
    const project = projectOf(request);
    const input = taskInputSchema.parse(request.body);
    request.auditTarget = `${project.name} / ${input.name}`;
    return reply.code(201).send(createTask(project.id, input));
  });

  app.put("/api/projects/:id/tasks/:taskId", async (request) => {
    const { task } = taskOf(request);
    return updateTask(task.id, taskInputSchema.parse(request.body));
  });

  app.delete("/api/projects/:id/tasks/:taskId", async (request, reply) => {
    deleteTask(taskOf(request).task.id);
    return reply.code(204).send();
  });

  app.post("/api/projects/:id/tasks/:taskId/run", async (request, reply) => {
    const { project, task } = taskOf(request);
    runTaskNow(project, task, app.log);
    return reply.code(202).send(listTasks(project.id));
  });

  app.post("/api/projects/:id/tasks/:taskId/stop", async (request, reply) => {
    const { project, task } = taskOf(request);
    stopTask(task.id);
    return reply.code(202).send(listTasks(project.id));
  });

  app.get("/api/projects/:id/tasks/:taskId/runs/:runId/log", async (request) => {
    const log = readRunLog(taskOf(request).task.id, (request.params as { runId: string }).runId);
    if (log === null) throw new NotFound("Exécution introuvable.");
    return { log };
  });
}
