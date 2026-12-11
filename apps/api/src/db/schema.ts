import { sqliteTable, text, integer, real } from "drizzle-orm/sqlite-core";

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
