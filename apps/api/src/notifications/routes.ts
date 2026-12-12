import type { FastifyInstance } from "fastify";
import { createNotificationChannelSchema, updateNotificationChannelSchema } from "@containerpanel/shared";
import { requireAuth } from "../auth/guard.js";
import { addChannel, notificationOverview, removeChannel, testChannel, updateChannel } from "./channels.js";

const NOT_FOUND = { error: "Canal introuvable." };

export async function notificationRoutes(app: FastifyInstance) {
  app.addHook("preHandler", requireAuth);

  app.get("/api/notifications", async () => notificationOverview());

  app.post("/api/notifications", async (request, reply) => {
    const parsed = createNotificationChannelSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.issues[0]?.message ?? "Requête invalide." });
    request.auditTarget = parsed.data.name;
    try {
      await addChannel(parsed.data);
    } catch (err) {
      return reply.code(422).send({ error: `Message de test non envoyé, canal non ajouté. ${(err as Error).message}` });
    }
    return reply.code(201).send(notificationOverview());
  });

  app.patch("/api/notifications/:id", async (request, reply) => {
    const { id } = request.params as { id: string };
    const parsed = updateNotificationChannelSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.issues[0]?.message ?? "Requête invalide." });
    const name = updateChannel(id, parsed.data);
    if (name === null) return reply.code(404).send(NOT_FOUND);
    request.auditTarget = name;
    return notificationOverview();
  });

  app.delete("/api/notifications/:id", async (request, reply) => {
    const { id } = request.params as { id: string };
    const name = removeChannel(id);
    if (name === null) return reply.code(404).send(NOT_FOUND);
    request.auditTarget = name;
    return notificationOverview();
  });

  app.post("/api/notifications/:id/test", async (request, reply) => {
    const { id } = request.params as { id: string };
    try {
      if (!(await testChannel(id))) return reply.code(404).send(NOT_FOUND);
    } catch (err) {
      return reply.code(422).send({ error: (err as Error).message });
    }
    return notificationOverview();
  });
}
