import { buildApp } from "./app.js";
import { startAuditPrune } from "./audit/log.js";
import { startSessionPurge } from "./auth/sessions.js";
import { startBackupScheduler } from "./backups/jobs.js";
import { config } from "./config.js";
import { migrate } from "./db/migrate.js";
import { startMetricsCollector } from "./metrics/collector.js";
import { cleanupInterruptedRollovers } from "./projects/deployments.js";
import { resumeDeployments } from "./projects/gitDeploy.js";
import { migrateNestedLayout } from "./projects/paths.js";
import { startTaskScheduler } from "./projects/tasks.js";
import { migrateServiceRoutesToProjectCaddy } from "./proxy/migrateServiceRoutes.js";
import { migrateProjectCaddyFiles } from "./proxy/migrateProjectCaddyFiles.js";
import { syncCaddyImports } from "./proxy/sync.js";
import { startStorageCleaner } from "./storage/schedule.js";
import { startUpdateChecker } from "./system/updates.js";

const app = await buildApp({ logger: true });

migrate(app.log);
migrateNestedLayout(app.log);
migrateProjectCaddyFiles(app.log);
await migrateServiceRoutesToProjectCaddy(app.log);
// Best-effort : Caddy peut être indisponible, ou la config refusée (ex. un
// domaine déclaré à la fois dans le Caddyfile principal et dans un projet) —
// le Caddyfile principal n'est alors pas modifié et l'erreur est journalisée.
await syncCaddyImports().catch((err) => app.log.warn(err, "synchronisation des imports Caddy des projets échouée"));
await cleanupInterruptedRollovers(app.log).catch((err) => app.log.warn(err, "nettoyage des remplacements interrompus échoué"));
resumeDeployments(app.log);
startMetricsCollector(app.log);
startUpdateChecker(app.log);
startStorageCleaner(app.log);
startSessionPurge();
startAuditPrune();
await startBackupScheduler(app.log);
await startTaskScheduler(app.log);

app.listen({ port: config.apiPort, host: config.apiHost }).catch((err) => {
  app.log.error(err);
  process.exit(1);
});
