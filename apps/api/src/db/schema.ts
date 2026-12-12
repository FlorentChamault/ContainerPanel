import { sqliteTable, text, integer, real, primaryKey } from "drizzle-orm/sqlite-core";

// Un projet est un simple espace de travail (dossier + éventuel docker-compose.yml).
// Le compose file fait foi pour les services qu'il contient (image, ports, volumes...) ;
// la DB ne stocke que ce qui n'est pas dérivable du compose.
export const projects = sqliteTable("projects", {
  id: text("id").primaryKey(),
  slug: text("slug").notNull().unique(),
  name: text("name").notNull(),
  repoUrl: text("repo_url"),
  // Regroupement optionnel (un seul niveau — un projet parent ne peut pas
  // lui-même avoir un parent). Purement organisationnel : chaque projet
  // garde son propre dossier à plat sur disque, aucun impact physique.
  parentId: text("parent_id"),
  // Déclare explicitement l'intention "ceci va regrouper d'autres projets"
  // — un projet est de toute façon un parent potentiel dès qu'il n'a pas
  // lui-même de parent, mais ce flag permet de le dire dès la création
  // (avant même d'avoir des enfants) et de l'afficher distinctement.
  isGroup: integer("is_group", { mode: "boolean" }).notNull().default(false),
  createdAt: integer("created_at", { mode: "timestamp" }).notNull(),
});

export const systemMetrics = sqliteTable("system_metrics", {
  id: text("id").primaryKey(),
  ts: integer("ts", { mode: "timestamp" }).notNull(),
  cpuLoad1: real("cpu_load1").notNull(),
  memUsed: integer("mem_used").notNull(),
  memTotal: integer("mem_total").notNull(),
  diskUsed: integer("disk_used").notNull(),
  diskTotal: integer("disk_total").notNull(),
  netRxBps: real("net_rx_bps").notNull(),
  netTxBps: real("net_tx_bps").notNull(),
});

// Journal des évènements notables (mêmes transitions que les alertes email :
// seuils système franchis, services tombés/revenus) — persisté pour l'onglet
// "Events" de l'Admin Area, indépendamment de la config SMTP.
export const events = sqliteTable("events", {
  id: text("id").primaryKey(),
  level: text("level", { enum: ["info", "warning", "critical"] }).notNull(),
  title: text("title").notNull(),
  message: text("message").notNull(),
  createdAt: integer("created_at", { mode: "timestamp" }).notNull(),
});

export const serviceMetrics = sqliteTable("service_metrics", {
  id: text("id").primaryKey(),
  projectId: text("project_id").notNull(),
  serviceName: text("service_name").notNull(),
  ts: integer("ts", { mode: "timestamp" }).notNull(),
  cpuPercent: real("cpu_percent").notNull(),
  memBytes: integer("mem_bytes").notNull(),
  netRxBps: real("net_rx_bps").notNull().default(0),
  netTxBps: real("net_tx_bps").notNull().default(0),
});

// Réglages par service que le docker-compose.yml ne peut pas porter. Pas de
// ligne = valeurs par défaut.
export const serviceSettings = sqliteTable(
  "service_settings",
  {
    projectId: text("project_id").notNull(),
    serviceName: text("service_name").notNull(),
    zeroDowntime: integer("zero_downtime", { mode: "boolean" }).notNull().default(false),
  },
  (t) => [primaryKey({ columns: [t.projectId, t.serviceName] })],
);

// Historique des sauvegardes et restaurations. Les sauvegardes elles-mêmes sont
// dans les dépôts restic ; on ne garde ici que ce que restic ne sait pas dire
// (échecs, restaurations, durée). Référence par slug : c'est aussi lui qui
// étiquette les snapshots, et il survit à la suppression du projet.
export const backupRuns = sqliteTable("backup_runs", {
  id: text("id").primaryKey(),
  kind: text("kind", { enum: ["backup", "restore"] }).notNull(),
  trigger: text("trigger", { enum: ["schedule", "manual", "pre-restore"] }).notNull(),
  projectSlug: text("project_slug"),
  projectName: text("project_name").notNull(),
  status: text("status", { enum: ["running", "success", "warning", "failed"] }).notNull(),
  startedAt: integer("started_at", { mode: "timestamp" }).notNull(),
  finishedAt: integer("finished_at", { mode: "timestamp" }),
  bytesTotal: integer("bytes_total"),
  bytesAdded: integer("bytes_added"),
  message: text("message"),
});

// Réglages par projet ; pas de ligne = valeurs par défaut (sauvegardé, aucun
// volume exclu), pour qu'un nouveau projet soit protégé sans rien faire.
export const projectBackupSettings = sqliteTable("project_backup_settings", {
  projectId: text("project_id").primaryKey(),
  enabled: integer("enabled", { mode: "boolean" }).notNull(),
  excludedVolumes: text("excluded_volumes", { mode: "json" }).$type<string[]>().notNull(),
});

// Journal d'audit : qui a fait quoi, depuis quelle adresse (voir audit/log.ts).
export const auditLog = sqliteTable("audit_log", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  at: integer("at", { mode: "timestamp" }).notNull(),
  actor: text("actor"),
  ip: text("ip").notNull(),
  label: text("label").notNull(),
  target: text("target"),
  ok: integer("ok", { mode: "boolean" }).notNull(),
  status: integer("status").notNull(),
});

// Historique des déploiements depuis Git. La sortie des commandes est dans un
// fichier à part (voir projects/gitDeploy.ts) : elle peut contenir des secrets.
export const gitDeployments = sqliteTable("git_deployments", {
  id: text("id").primaryKey(),
  projectId: text("project_id").notNull(),
  trigger: text("trigger", { enum: ["webhook", "manual"] }).notNull(),
  status: text("status", { enum: ["queued", "running", "success", "failed"] }).notNull(),
  step: text("step").notNull().default(""),
  branch: text("branch"),
  previousCommit: text("previous_commit"),
  commit: text("commit_sha"),
  subject: text("subject"),
  author: text("author"),
  message: text("message"),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
  startedAt: integer("started_at", { mode: "timestamp_ms" }),
  finishedAt: integer("finished_at", { mode: "timestamp_ms" }),
});

// Réglages du panel modifiables depuis l'interface, sans secret (ceux-là vont
// dans data/secrets/). Pas de ligne = valeurs par défaut.
export const settings = sqliteTable("settings", {
  key: text("key").primaryKey(),
  value: text("value", { mode: "json" }).notNull(),
});

export const scheduledTasks = sqliteTable("scheduled_tasks", {
  id: text("id").primaryKey(),
  projectId: text("project_id").notNull(),
  name: text("name").notNull(),
  service: text("service").notNull(),
  mode: text("mode", { enum: ["exec", "run"] }).notNull(),
  command: text("command").notNull(),
  user: text("user"),
  schedule: text("schedule").notNull(),
  timeoutMinutes: integer("timeout_minutes").notNull(),
  enabled: integer("enabled", { mode: "boolean" }).notNull(),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
});

// La sortie de la commande est dans un fichier à part (voir projects/tasks.ts).
export const taskRuns = sqliteTable("task_runs", {
  id: text("id").primaryKey(),
  taskId: text("task_id").notNull(),
  trigger: text("trigger", { enum: ["schedule", "manual"] }).notNull(),
  status: text("status", { enum: ["running", "success", "failed"] }).notNull(),
  exitCode: integer("exit_code"),
  message: text("message"),
  startedAt: integer("started_at", { mode: "timestamp_ms" }).notNull(),
  finishedAt: integer("finished_at", { mode: "timestamp_ms" }),
});
