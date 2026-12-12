import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";

// Le cookie de session (SameSite=lax) est aussi envoyé par une page d'un autre
// sous-domaine du même domaine, comme un projet hébergé par ce panel. Le navigateur
// annonce toujours l'origine de la page, qu'elle ne peut pas falsifier.

function comesFromPanel(request: FastifyRequest): boolean {
  try {
    return new URL(request.headers.origin ?? "").host === request.headers.host;
  } catch {
    // Absente, ou « null » (page qui masque son origine).
    return false;
  }
}

const refuse = (reply: FastifyReply) => reply.code(403).send({ error: "Origine refusée : cette demande ne vient pas du panel." });

export async function requireSameOrigin(request: FastifyRequest, reply: FastifyReply) {
  if (!comesFromPanel(request)) return refuse(reply);
}

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

// Toute requête qui modifie quelque chose. Sans en-tête Origin, ce n'est pas un
// navigateur (webhook, curl) : personne n'y détourne la session d'un autre.
export function refuseForeignOrigins(app: FastifyInstance): void {
  app.addHook("onRequest", async (request, reply) => {
    if (!SAFE_METHODS.has(request.method) && request.headers.origin !== undefined && !comesFromPanel(request)) return refuse(reply);
  });
}
