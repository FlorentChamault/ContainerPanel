import { timingSafeEqual } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { config } from "../config.js";

const loginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1),
});

function safeEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

export async function authRoutes(app: FastifyInstance) {
  app.post("/api/auth/login", async (request, reply) => {
    const parsed = loginSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: "Email et mot de passe requis." });
    }

    const { email, password } = parsed.data;
    const valid = safeEqual(email, config.adminEmail) && safeEqual(password, config.adminPassword);
    if (!valid) {
      return reply.code(401).send({ error: "Identifiants invalides." });
    }

    request.session.set("email", email);
    return { email };
  });

  app.post("/api/auth/logout", async (request, reply) => {
    await request.session.destroy();
    return reply.code(204).send();
  });

  app.get("/api/auth/me", async (request, reply) => {
    const email = request.session.get("email");
    if (!email) {
      return reply.code(401).send({ error: "Non authentifié." });
    }
    return { email };
  });
}
