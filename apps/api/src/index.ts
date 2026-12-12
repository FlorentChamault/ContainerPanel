import cookie from "@fastify/cookie";
import session from "@fastify/session";
import Fastify from "fastify";
import { z } from "zod";
import { authRoutes } from "./auth/routes.js";
import { startBackupScheduler } from "./backups/jobs.js";
import { backupRoutes } from "./backups/routes.js";
import { config } from "./config.js";
import { migrate } from "./db/migrate.js";
import { startMetricsCollector } from "./metrics/collector.js";
import { metricsRoutes } from "./metrics/routes.js";
import { cleanupInterruptedRollovers } from "./projects/deployments.js";
import { migrateNestedLayout } from "./projects/paths.js";
import { projectRoutes } from "./projects/routes.js";
import { migrateServiceRoutesToProjectCaddy } from "./proxy/migrateServiceRoutes.js";
import { migrateProjectCaddyFiles } from "./proxy/migrateProjectCaddyFiles.js";
import { syncCaddyImports } from "./proxy/sync.js";
import { systemRoutes } from "./system/routes.js";
import { startUpdateChecker } from "./system/updates.js";

// Messages de validation Zod en français, renvoyés tels quels à l'UI. Réglage global :
// s'applique aussi aux schémas de @containerpanel/shared (même instance de zod).
z.config(z.locales.fr());

const app = Fastify({ logger: true });

migrate(app.log);
migrateNestedLayout(app.log);
migrateProjectCaddyFiles(app.log);
await migrateServiceRoutesToProjectCaddy(app.log);
// Best-effort : Caddy peut être indisponible, ou la config refusée (ex. un
// domaine déclaré à la fois dans le Caddyfile principal et dans un projet) —
// le Caddyfile principal n'est alors pas modifié et l'erreur est journalisée.
await syncCaddyImports().catch((err) => app.log.warn(err, "synchronisation des imports Caddy des projets échouée"));
await cleanupInterruptedRollovers(app.log).catch((err) => app.log.warn(err, "nettoyage des remplacements interrompus échoué"));
startMetricsCollector(app.log);
startUpdateChecker(app.log);
await startBackupScheduler(app.log);

await app.register(cookie);
await app.register(session, {
  secret: config.sessionSecret,
  cookie: {
    secure: config.cookieSecure,
    httpOnly: true,
    sameSite: "lax",
    maxAge: 1000 * 60 * 60 * 24 * 7,
  },
});

app.get("/health", async () => ({ status: "ok" }));

await app.register(authRoutes);
await app.register(projectRoutes);
await app.register(systemRoutes);
await app.register(metricsRoutes);
await app.register(backupRoutes);

app.listen({ port: config.apiPort, host: config.apiHost }).catch((err) => {
  app.log.error(err);
  process.exit(1);
});
