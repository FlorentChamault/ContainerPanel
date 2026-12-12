import { Readable } from "node:stream";
import { eq } from "drizzle-orm";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { logQuerySchema } from "@containerpanel/shared";
import { requireAuth } from "../auth/guard.js";
import { db } from "../db/client.js";
import { projects } from "../db/schema.js";
import { exportLogs, searchLogs } from "./logs.js";
import { resolveProjectDir } from "./paths.js";

export async function logRoutes(app: FastifyInstance) {
  app.addHook("preHandler", requireAuth);

  function parse(request: FastifyRequest, reply: FastifyReply) {
    const project = db.select().from(projects).where(eq(projects.id, (request.params as { id: string }).id)).get();
    if (!project) return void reply.code(404).send({ error: "Projet introuvable." });
    const query = logQuerySchema.safeParse(request.query);
    if (!query.success) return void reply.code(400).send({ error: query.error.issues[0]?.message ?? "Requête invalide." });
    return { project, query: query.data };
  }

  app.get("/api/projects/:id/logs", async (request, reply) => {
    const parsed = parse(request, reply);
    if (!parsed) return reply;
    try {
      return await searchLogs(resolveProjectDir(parsed.project), parsed.query);
    } catch (err) {
      return reply.code(500).send({ error: `Impossible de lire les logs : ${(err as Error).message.split("\n")[0]}` });
    }
  });

  app.get("/api/projects/:id/logs/export", async (request, reply) => {
    const parsed = parse(request, reply);
    if (!parsed) return reply;
    const { project, query } = parsed;
    const controller = new AbortController();
    // Téléchargement annulé : on arrête aussi la lecture.
    reply.raw.on("close", () => controller.abort());
    const stamp = new Date().toISOString().slice(0, 16).replace(/[-:]/g, "").replace("T", "-");
    const scope = query.services?.length === 1 ? `-${query.services[0].replace(/[^\w.-]/g, "_")}` : "";
    return reply
      .header("content-type", "text/plain; charset=utf-8")
      .header("content-disposition", `attachment; filename="${project.slug}${scope}-${stamp}.log"`)
      .header("cache-control", "no-store")
      .send(Readable.from(exportLogs(resolveProjectDir(project), query, controller.signal)));
  });
}
