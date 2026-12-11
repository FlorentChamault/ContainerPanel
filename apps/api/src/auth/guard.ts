import type { FastifyReply, FastifyRequest } from "fastify";

export async function requireAuth(request: FastifyRequest, reply: FastifyReply) {
  if (!request.session.get("email")) {
    return reply.code(401).send({ error: "Non authentifié." });
  }
}
