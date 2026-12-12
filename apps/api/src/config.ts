import { mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

const projectsRoot = process.env.PROJECTS_ROOT ?? "./data/projects";

export const config = {
  apiPort: Number(process.env.API_PORT ?? 3000),
  apiHost: process.env.API_HOST ?? "127.0.0.1",
  sessionSecret: process.env.SESSION_SECRET ?? "",
  cookieSecure: process.env.COOKIE_SECURE === "true",
  adminEmail: process.env.ADMIN_EMAIL ?? "",
  adminPassword: process.env.ADMIN_PASSWORD ?? "",
  databasePath: process.env.DATABASE_PATH ?? "./data/containerpanel.sqlite",
  projectsRoot,
  // TMPDIR dédié pour tous les appels `docker`/`docker compose` (voir
  // dockerEnv.ts) — sous PrivateTmp=true (systemd), le /tmp par défaut est
  // un montage privé à ce service, invisible du démon Docker (service
  // systemd séparé, non sandboxé). Un `docker compose build` y écrit son
  // fichier de métadonnées (--metadata-file) puis échoue en le relisant
  // ("no such file or directory") car le démon ne voit pas ce /tmp privé.
  // En pointant TMPDIR vers un chemin réel sous data/ (déjà couvert par
  // ReadWritePaths, donc pas de remapping), client et démon voient le même
  // fichier.
  dockerTmpDir: process.env.DOCKER_TMP_DIR ?? join(dirname(projectsRoot), "tmp"),
  // Sauvegardes : réglages et secrets des destinations, dépôt local par défaut,
  // dumps temporaires. Chemin absolu : il est monté dans les conteneurs restic.
  backupDir: resolve(process.env.BACKUP_DIR ?? join(dirname(projectsRoot), "restic")),
  // Secrets saisis dans le panel (double authentification, webhooks) : fichiers
  // 0600, hors de la base SQLite qui est lisible par tous.
  secretsDir: resolve(join(dirname(projectsRoot), "secrets")),
  // Clés SSH (celle du panel et celles des projets) : chemin absolu, git s'exécute
  // dans le dossier du projet.
  sshDir: resolve(join(dirname(process.env.DATABASE_PATH ?? "./data/containerpanel.sqlite"), "ssh")),
  // Sortie des déploiements depuis Git, un fichier 0600 par déploiement.
  deploymentLogsDir: resolve(join(dirname(projectsRoot), "deployments")),
  // Sortie des tâches planifiées, un fichier 0600 par exécution.
  taskLogsDir: resolve(join(dirname(projectsRoot), "tasks")),
  resticImage: process.env.RESTIC_IMAGE ?? "restic/restic:0.19.1",
  // Fournit le programme rclone, pour Google Drive et Dropbox.
  rcloneImage: process.env.RCLONE_IMAGE ?? "rclone/rclone:1.76.1",
  caddyAdminUrl: process.env.CADDY_ADMIN_URL ?? "http://127.0.0.1:2019",
  caddyfilePath: process.env.CADDYFILE_PATH ?? "/etc/caddy/Caddyfile",
  projectPortRangeStart: Number(process.env.PROJECT_PORT_RANGE_START ?? 8100),
  projectPortRangeEnd: Number(process.env.PROJECT_PORT_RANGE_END ?? 8999),

  metricsIntervalMs: Number(process.env.METRICS_INTERVAL_SECONDS ?? 30) * 1000,
  metricsRetentionMs: Number(process.env.METRICS_RETENTION_HOURS ?? 24) * 60 * 60 * 1000,

  smtpHost: process.env.SMTP_HOST ?? "",
  smtpPort: Number(process.env.SMTP_PORT ?? 587),
  smtpUser: process.env.SMTP_USER ?? "",
  smtpPassword: process.env.SMTP_PASSWORD ?? "",
  smtpFrom: process.env.SMTP_FROM ?? "",
  alertEmailTo: process.env.ALERT_EMAIL_TO ?? "",
  alertCpuThreshold: Number(process.env.ALERT_CPU_THRESHOLD ?? 90),
  alertMemThreshold: Number(process.env.ALERT_MEM_THRESHOLD ?? 90),
  alertDiskThreshold: Number(process.env.ALERT_DISK_THRESHOLD ?? 90),

  // Vérification périodique des nouvelles versions (git ls-remote sur
  // l'origin du dépôt d'installation, aucune autre donnée envoyée).
  // UPDATE_CHECK=false la désactive complètement.
  updateCheckEnabled: process.env.UPDATE_CHECK !== "false",
  // Préfixe des units systemd du panel (containerpanel-update.path, …) — à
  // changer seulement pour une seconde instance sur le même serveur.
  systemdUnitPrefix: process.env.SYSTEMD_UNIT_PREFIX ?? "containerpanel",
  updateCheckIntervalMs: Number(process.env.UPDATE_CHECK_INTERVAL_HOURS ?? 6) * 60 * 60 * 1000,
};

mkdirSync(config.dockerTmpDir, { recursive: true });

if (config.sessionSecret.length < 32) {
  throw new Error("SESSION_SECRET must be at least 32 characters — check your .env file.");
}
if (!config.adminEmail || !config.adminPassword) {
  throw new Error("ADMIN_EMAIL and ADMIN_PASSWORD must be set in .env.");
}
