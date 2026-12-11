import { z } from "zod";

export const projectTypeSchema = z.enum(["php", "node", "python", "static"]);
export type ProjectType = z.infer<typeof projectTypeSchema>;

// Versions d'image proposées à la création d'un service, par type. Liste
// vide = pas de choix de version pertinent (static).
export const TYPE_VERSIONS: Record<ProjectType, string[]> = {
  php: ["8.1", "8.2", "8.3", "8.4"],
  node: ["18", "20", "22"],
  python: ["3.10", "3.11", "3.12", "3.13"],
  static: [],
};

export const DEFAULT_VERSION: Record<ProjectType, string | undefined> = {
  php: "8.3",
  node: "20",
  python: "3.12",
  static: undefined,
};

// Port d'écoute de l'appli à l'intérieur du conteneur, éditable seulement
// pour node/python (php/static sont fixés sur le port 80 standard).
export const DEFAULT_APP_PORT: Record<ProjectType, number | undefined> = {
  node: 3000,
  python: 8000,
  php: undefined,
  static: undefined,
};

// --- Projets : simples espaces de travail (dossier + éventuel compose) ---

export const createProjectSchema = z.object({
  name: z.string().min(2).max(64),
  repoUrl: z.string().min(3).optional(),
  // Regroupement optionnel sous un projet parent existant (un seul niveau).
  parentId: z.string().min(1).optional(),
  // Déclare explicitement que ce projet va regrouper d'autres projets —
  // mutuellement exclusif avec parentId côté UI (un groupe n'a pas de parent).
  isGroup: z.boolean().optional(),
});
export type CreateProjectInput = z.infer<typeof createProjectSchema>;

export const updateProjectSchema = z.object({
  parentId: z.string().min(1).nullable().optional(),
  isGroup: z.boolean().optional(),
});
export type UpdateProjectInput = z.infer<typeof updateProjectSchema>;

export const projectSchema = z.object({
  id: z.string(),
  slug: z.string(),
  name: z.string(),
  repoUrl: z.string().nullable(),
  parentId: z.string().nullable(),
  isGroup: z.boolean(),
  caddyConfig: z.string().nullable(),
  createdAt: z.coerce.date(),
});
export type Project = z.infer<typeof projectSchema>;

// --- Services : un ou plusieurs par projet, dérivés du docker-compose.yml ---

const serviceNameSchema = z
  .string()
  .min(1)
  .max(32)
  .regex(/^[a-z0-9-]+$/, "Nom de service invalide (minuscules, chiffres, tirets).");

// POST /services scaffold toujours un nouveau bloc dans le compose (d'où
// `type` obligatoire, pour savoir quelle image/config générer). Importer un
// projet qui a déjà son propre docker-compose.yml (avec ses services) se
// fait au niveau du *projet* (repoUrl à la création) — ces services-là sont
// simplement découverts par introspection, sans jamais passer par cette route.
// Pas de champ domaine : le routage se fait au niveau du projet (voir
// caddyConfig), pas par service.
export const createServiceSchema = z.object({
  name: serviceNameSchema,
  type: projectTypeSchema,
  version: z.string().min(1).optional(),
  appPort: z.coerce.number().int().min(1).max(65535).optional(),
  path: z.string().min(1).optional(),
  repoUrl: z.string().min(3).optional(),
});
export type CreateServiceInput = z.infer<typeof createServiceSchema>;

export const serviceSchema = z.object({
  name: z.string(),
  image: z.string(),
  status: z.enum(["running", "exited", "not_created"]),
  port: z.number().nullable(),
});
export type Service = z.infer<typeof serviceSchema>;

// --- Réseau Docker partagé (projets de regroupement) ---

export const networkInfoSchema = z.object({
  name: z.string(),
  exists: z.boolean(),
  containers: z.array(z.string()),
});
export type NetworkInfoResult = z.infer<typeof networkInfoSchema>;

export const volumeSummarySchema = z.object({
  key: z.string(),
  name: z.string(),
  exists: z.boolean(),
  mountpoint: z.string().nullable(),
});
export type VolumeSummary = z.infer<typeof volumeSummarySchema>;

// --- Images Docker ---

export const projectImageSummarySchema = z.object({
  service: z.string(),
  image: z.string(),
  id: z.string().nullable(),
  sizeBytes: z.number().nullable(),
  pulled: z.boolean(),
});
export type ProjectImageSummary = z.infer<typeof projectImageSummarySchema>;

export const dockerImageSummarySchema = z.object({
  id: z.string(),
  repository: z.string(),
  tag: z.string(),
  sizeBytes: z.number(),
  createdSince: z.string(),
});
export type DockerImageSummary = z.infer<typeof dockerImageSummarySchema>;

// --- Template WordPress ---

const domainSchema = z
  .string()
  .min(3)
  .regex(/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/, "Domaine invalide.");

export const wordpressWizardSchema = z.object({
  siteName: z.string().min(2).max(64),
  domain: domainSchema,
  adminUser: z.string().min(2).max(60),
  adminPassword: z.string().min(8, "Le mot de passe doit faire au moins 8 caractères."),
  adminEmail: z.string().email(),
});
export type WordPressWizardInput = z.infer<typeof wordpressWizardSchema>;

export const wordpressWizardResultSchema = z.object({
  projectId: z.string(),
  siteUrl: z.string(),
  adminUser: z.string(),
  adminPassword: z.string(),
  adminEmail: z.string(),
  dbName: z.string(),
  dbUser: z.string(),
  dbPassword: z.string(),
  dbRootPassword: z.string(),
  dbHost: z.string(),
});
export type WordPressWizardResult = z.infer<typeof wordpressWizardResultSchema>;

// --- Évènements (Admin Area > Events) ---

export const eventSchema = z.object({
  id: z.string(),
  level: z.enum(["info", "warning", "critical"]),
  title: z.string(),
  message: z.string(),
  createdAt: z.coerce.date(),
});
export type Event = z.infer<typeof eventSchema>;

// --- Résumé des conteneurs (sidebar, liste des projets) ---

const runningTotalSchema = z.object({ running: z.number(), total: z.number() });

// Un seul `docker ps -a` pour tout l'hôte, rattaché aux projets par le label
// com.docker.compose.project.working_dir. Compté par *service* (comme
// listServices) : un service déclaré mais jamais créé compte dans le total.
export const containersSummarySchema = z.object({
  projects: z.array(runningTotalSchema.extend({ projectId: z.string() })),
  // Services de tous les projets gérés par le panel.
  services: runningTotalSchema,
  // Tous les conteneurs de l'hôte, gérés ou non par le panel.
  hostContainers: runningTotalSchema,
});
export type ContainersSummary = z.infer<typeof containersSummarySchema>;

// --- État des dépendances système (pied de sidebar) ---

const dependencyStatusSchema = z.object({
  ok: z.boolean(),
  // Version du démon Docker ; null pour Caddy (l'Admin API ne l'expose pas).
  version: z.string().nullable(),
  error: z.string().nullable(),
});

export const systemHealthSchema = z.object({
  docker: dependencyStatusSchema,
  caddy: dependencyStatusSchema,
});
export type SystemHealth = z.infer<typeof systemHealthSchema>;

// --- Dernières métriques des services d'un projet (lignes de la page projet) ---

export const serviceMetricPointSchema = z.object({
  ts: z.string(),
  cpuPercent: z.number(),
  memBytes: z.number(),
});
export type ServiceMetricPoint = z.infer<typeof serviceMetricPointSchema>;

export const projectServicesMetricsSchema = z.object({
  // Intervalle de collecte, pour juger côté client si le dernier point est frais.
  intervalMs: z.number(),
  // Derniers points par nom de service, du plus ancien au plus récent.
  services: z.record(z.string(), z.array(serviceMetricPointSchema)),
});
export type ProjectServicesMetrics = z.infer<typeof projectServicesMetricsSchema>;

// --- Mises à jour du panel (Admin Area > Mises à jour) ---

export const updateRunStateSchema = z.enum(["running", "success", "up_to_date", "failed", "rolled_back", "rollback_failed"]);
export type UpdateRunState = z.infer<typeof updateRunStateSchema>;

export const updateInfoSchema = z.object({
  currentVersion: z.string(),
  schemaVersion: z.number(),
  checkEnabled: z.boolean(),
  // null tant qu'aucune vérification n'a abouti.
  latestVersion: z.string().nullable(),
  updateAvailable: z.boolean(),
  checkedAt: z.string().nullable(),
  checkError: z.string().nullable(),
  // Déclencheur systemd installé (containerpanel-update.path) : sans lui, le
  // bouton ne peut rien lancer et seule la mise à jour en ligne de commande marche.
  triggerInstalled: z.boolean(),
  // Dernière exécution de scripts/update.sh (data/update/status.json).
  run: z
    .object({
      state: updateRunStateSchema,
      from: z.string(),
      to: z.string().nullable(),
      startedAt: z.string(),
      finishedAt: z.string().nullable(),
      message: z.string(),
    })
    .nullable(),
  // Demande écrite mais pas encore prise en charge, ou script en cours.
  pending: z.boolean(),
  logTail: z.string(),
});
export type UpdateInfo = z.infer<typeof updateInfoSchema>;
