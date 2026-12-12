import cookie from "@fastify/cookie";
import session from "@fastify/session";
import websocket from "@fastify/websocket";
import Fastify, { type FastifyServerOptions } from "fastify";
import { z } from "zod";
import { auditRequests } from "./audit/log.js";
import { auditRoutes } from "./audit/routes.js";
import { refuseForeignOrigins } from "./auth/origin.js";
import { authRoutes } from "./auth/routes.js";
import { sessionStore } from "./auth/sessions.js";
import { backupRoutes } from "./backups/routes.js";
import { config } from "./config.js";
import { metricsRoutes } from "./metrics/routes.js";
import { notificationRoutes } from "./notifications/routes.js";
import { gitRoutes } from "./projects/gitRoutes.js";
import { logRoutes } from "./projects/logRoutes.js";
import { projectRoutes } from "./projects/routes.js";
import { taskRoutes } from "./projects/taskRoutes.js";
import { webhookRoutes } from "./projects/webhook.js";
import { storageRoutes } from "./storage/routes.js";
import { systemRoutes } from "./system/routes.js";
import { terminalRoutes } from "./terminal/routes.js";

// Messages de validation Zod en français, renvoyés tels quels à l'UI. Réglage global :
// s'applique aussi aux schémas de @containerpanel/shared (même instance de zod).
z.config(z.locales.fr());

// L'API seule, sans tâche de fond ni effet sur Docker ou Caddy : index.ts y
// ajoute le démarrage, les tests l'utilisent telle quelle.
export async function buildApp(options: FastifyServerOptions = {}) {
  const app = Fastify({
    ...options,
    // Caddy est le seul client, en loopback : ses en-têtes X-Forwarded-* donnent
    // l'adresse réelle du navigateur (limitation des essais, audit) et le HTTPS,
    // sans lequel @fastify/session ne pose pas le cookie `Secure`. Un en-tête
    // envoyé par le navigateur lui-même n'est pas cru.
    trustProxy: "loopback",
  });

  await app.register(cookie);
  await app.register(session, {
    secret: config.sessionSecret,
    store: sessionStore,
    // Pas de session pour un visiteur anonyme : chaque requête en créerait une.
    saveUninitialized: false,
    cookie: {
      secure: config.cookieSecure,
      httpOnly: true,
      sameSite: "lax",
      maxAge: 1000 * 60 * 60 * 24 * 7,
    },
  });
  auditRequests(app);
  refuseForeignOrigins(app);
  // À la racine : il ferme aussi les connexions WebSocket refusées par une autre route.
  await app.register(websocket, { options: { maxPayload: 1024 * 1024 } });

  app.get("/health", async () => ({ status: "ok" }));

  await app.register(authRoutes);
  await app.register(projectRoutes);
  await app.register(logRoutes);
  await app.register(taskRoutes);
  await app.register(systemRoutes);
  await app.register(storageRoutes);
  await app.register(auditRoutes);
  await app.register(notificationRoutes);
  await app.register(metricsRoutes);
  await app.register(backupRoutes);
  await app.register(gitRoutes);
  await app.register(webhookRoutes);
  await app.register(terminalRoutes);
  return app;
}
