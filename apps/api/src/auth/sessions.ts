import { MemoryStore } from "@fastify/session";
import type { FastifyRequest, Session } from "fastify";

// Sessions en mémoire : un redémarrage du panel déconnecte. Le MemoryStore de la
// bibliothèque ne purge jamais rien, d'où la Map gardée ici.
const sessions = new Map<string, Session>();
export const sessionStore = new MemoryStore(sessions);

const PURGE_INTERVAL_MS = 10 * 60 * 1000;

export function purgeExpiredSessions(now = Date.now()): void {
  for (const [id, { cookie }] of sessions) {
    if (cookie.expires && new Date(cookie.expires).getTime() <= now) sessions.delete(id);
  }
}

// Pour une connexion qui dure (terminal) : la session existe-t-elle toujours ?
export function isSessionOpen(id: string, now = Date.now()): boolean {
  const expires = sessions.get(id)?.cookie.expires;
  return sessions.has(id) && (!expires || new Date(expires).getTime() > now);
}

export function startSessionPurge(): void {
  setInterval(purgeExpiredSessions, PURGE_INTERVAL_MS).unref();
}

// Nouvel identifiant à chaque changement de droits : un cookie posé ou volé avant
// la connexion ne donne rien après.
export async function openSession(request: FastifyRequest, data: Partial<Pick<Session, "email" | "pendingLogin">>): Promise<void> {
  await request.session.regenerate();
  Object.assign(request.session, data);
}

// Déconnecte tous les autres navigateurs (changement d'un réglage de sécurité).
export function closeOtherSessions(request: FastifyRequest): void {
  for (const id of sessions.keys()) if (id !== request.session.sessionStoreId) sessions.delete(id);
}
