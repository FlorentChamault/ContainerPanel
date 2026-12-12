import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { requireAuth } from "../auth/guard.js";
import { listAudit } from "./log.js";

const querySchema = z.object({ before: z.coerce.number().int().positive().optional() });

export async function auditRoutes(app: FastifyInstance) {
  app.addHook("preHandler", requireAuth);

  app.get("/api/system/audit", async (request, reply) => {
    const parsed = querySchema.safeParse(request.query);
    if (!parsed.success) return reply.code(400).send({ error: "Paramètre « before » invalide." });
    return listAudit(parsed.data.before ?? null);
  });
}
