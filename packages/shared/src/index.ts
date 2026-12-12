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

// Résultat du HEALTHCHECK Docker ; null si le service n'en a pas ou ne tourne pas.
export const serviceHealthSchema = z.enum(["healthy", "unhealthy", "starting"]);
export type ServiceHealth = z.infer<typeof serviceHealthSchema>;

// Remplacement sans coupure d'un service (voir docs/healthchecks.md).
export const zeroDowntimeSchema = z.object({
  enabled: z.boolean(),
  // Pourquoi ce n'est pas possible pour ce service ; null = possible.
  blocker: z.string().nullable(),
  // Volumes inscriptibles que les deux versions partageront un instant.
  sharedWritable: z.array(z.string()),
});

export const deploymentSchema = z.object({
  state: z.enum(["running", "success", "failed"]),
  step: z.string(),
  message: z.string().nullable(),
  finishedAt: z.string().nullable(),
});
export type Deployment = z.infer<typeof deploymentSchema>;

export const serviceSchema = z.object({
  name: z.string(),
  image: z.string(),
  status: z.enum(["running", "exited", "not_created"]),
  health: serviceHealthSchema.nullable(),
  port: z.number().nullable(),
  zeroDowntime: zeroDowntimeSchema,
  // Dernier remplacement sans coupure depuis le démarrage du panel.
  deployment: deploymentSchema.nullable(),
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

const runningTotalSchema = z.object({
  running: z.number(),
  total: z.number(),
  // Parmi ceux qui tournent, ceux dont le healthcheck échoue.
  unhealthy: z.number(),
});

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

// --- Redémarrage d'un service système (Admin Area > Services) ---

export const serviceRestartStatusSchema = z.object({
  state: z.enum(["idle", "running", "success", "failed"]),
  // Renseigné quand state = "failed".
  message: z.string().nullable(),
});
export type ServiceRestartStatus = z.infer<typeof serviceRestartStatusSchema>;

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

// --- Sauvegardes (Admin Area > Backups, onglet Sauvegardes d'un projet) ---

export const backupFrequencySchema = z.enum(["every6h", "every12h", "daily", "weekly"]);
export type BackupFrequency = z.infer<typeof backupFrequencySchema>;

const keepSchema = z.number().int().min(0).max(1000);

export const backupSettingsSchema = z
  .object({
    enabled: z.boolean(),
    frequency: backupFrequencySchema,
    // Heure locale du serveur. Pour every6h/every12h : heure de la première exécution du jour.
    hour: z.number().int().min(0).max(23),
    minute: z.number().int().min(0).max(59),
    // 0 = dimanche ; utilisé seulement si frequency = "weekly".
    weekday: z.number().int().min(0).max(6),
    // Sauvegarde aussi le panel lui-même (base, .env, Caddyfile, clé SSH).
    includePanel: z.boolean(),
    keepLast: keepSchema,
    keepDaily: keepSchema,
    keepWeekly: keepSchema,
    keepMonthly: keepSchema,
  })
  .refine((s) => s.keepLast + s.keepDaily + s.keepWeekly + s.keepMonthly > 0, {
    message: "La politique de rétention doit conserver au moins une sauvegarde.",
  });
export type BackupSettings = z.infer<typeof backupSettingsSchema>;

const destinationNameSchema = z.string().trim().min(1).max(64);
// Reprise d'un dépôt restic existant (nouveau serveur) ; généré si absent.
const repositoryPasswordSchema = z.string().min(1).max(512).optional();

export const createBackupDestinationSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("local"),
    name: destinationNameSchema,
    // Absent = dossier par défaut du panel (data/restic/repo).
    path: z
      .string()
      .regex(/^\/[^,\n]+$/, "Le chemin doit être absolu et ne pas contenir de virgule.")
      .optional(),
    password: repositoryPasswordSchema,
  }),
  z.object({
    type: z.literal("s3"),
    name: destinationNameSchema,
    endpoint: z.string().regex(/^https?:\/\/[^\s/]+$/, "Endpoint invalide : attendu https://hôte, sans chemin."),
    region: z.string().max(64).optional(),
    bucket: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{1,62}$/, "Nom de bucket invalide."),
    prefix: z
      .string()
      .regex(/^[A-Za-z0-9._/-]*$/, "Préfixe invalide (lettres, chiffres, . _ - /).")
      .optional(),
    accessKeyId: z.string().min(1).max(256),
    secretAccessKey: z.string().min(1).max(512),
    password: repositoryPasswordSchema,
  }),
]);
export type CreateBackupDestinationInput = z.infer<typeof createBackupDestinationSchema>;

// Vue publique d'une destination : jamais les secrets.
export const backupDestinationSchema = z.object({
  id: z.string(),
  type: z.enum(["local", "s3"]),
  name: z.string(),
  enabled: z.boolean(),
  location: z.string(),
  // Dépôt local sur le même disque que les données : ne protège pas d'une panne disque.
  sameDisk: z.boolean(),
});
export type BackupDestination = z.infer<typeof backupDestinationSchema>;

export const backupRunSchema = z.object({
  id: z.string(),
  kind: z.enum(["backup", "restore"]),
  trigger: z.enum(["schedule", "manual", "pre-restore"]),
  // null = le panel lui-même.
  projectSlug: z.string().nullable(),
  projectName: z.string(),
  status: z.enum(["running", "success", "warning", "failed"]),
  startedAt: z.string(),
  finishedAt: z.string().nullable(),
  // Taille des données lues / réellement ajoutées au dépôt (après déduplication).
  bytesTotal: z.number().nullable(),
  bytesAdded: z.number().nullable(),
  message: z.string().nullable(),
});
export type BackupRun = z.infer<typeof backupRunSchema>;

export const backupJobSchema = z.object({
  kind: z.enum(["backup", "restore"]),
  projectSlug: z.string().nullable(),
  step: z.string(),
  startedAt: z.string(),
});
export type BackupJob = z.infer<typeof backupJobSchema>;

export const backupOverviewSchema = z.object({
  settings: backupSettingsSchema,
  destinations: z.array(backupDestinationSchema),
  nextRunAt: z.string().nullable(),
  currentJob: backupJobSchema.nullable(),
  runs: z.array(backupRunSchema),
});
export type BackupOverview = z.infer<typeof backupOverviewSchema>;

export const databaseEngineSchema = z.enum(["postgres", "mysql"]);
export type DatabaseEngine = z.infer<typeof databaseEngineSchema>;

export const projectBackupSettingsSchema = z.object({
  enabled: z.boolean(),
  // Clés des volumes (docker-compose.yml) à ne pas sauvegarder.
  excludedVolumes: z.array(z.string().min(1)).max(100),
});
export type ProjectBackupSettings = z.infer<typeof projectBackupSettingsSchema>;

export const projectBackupInfoSchema = z.object({
  settings: projectBackupSettingsSchema,
  databases: z.array(
    z.object({
      service: z.string(),
      engine: databaseEngineSchema,
      running: z.boolean(),
    }),
  ),
  volumes: z.array(
    z.object({
      key: z.string(),
      name: z.string(),
      exists: z.boolean(),
      // Service de base de données dont c'est le dossier de données : remplacé
      // par un dump quand la base tourne.
      database: z.string().nullable(),
    }),
  ),
  // Montages que la sauvegarde ne couvre pas (volumes anonymes, dossiers hors du projet).
  uncovered: z.array(z.object({ service: z.string(), source: z.string(), target: z.string() })),
  runs: z.array(backupRunSchema),
});
export type ProjectBackupInfo = z.infer<typeof projectBackupInfoSchema>;

export const backupSnapshotSchema = z.object({
  id: z.string(),
  destinationId: z.string(),
  destinationName: z.string(),
  time: z.string(),
  trigger: z.string().nullable(),
  sizeBytes: z.number().nullable(),
});
export type BackupSnapshot = z.infer<typeof backupSnapshotSchema>;

export const projectSnapshotsSchema = z.object({
  snapshots: z.array(backupSnapshotSchema),
  // Destinations injoignables : les autres sont quand même listées.
  errors: z.array(z.object({ destinationName: z.string(), error: z.string() })),
});
export type ProjectSnapshots = z.infer<typeof projectSnapshotsSchema>;

export const snapshotContentSchema = z.object({
  databases: z.array(
    z.object({
      service: z.string(),
      engine: databaseEngineSchema,
      names: z.array(z.string()),
      bytes: z.number(),
    }),
  ),
  volumes: z.array(z.string()),
});
export type SnapshotContent = z.infer<typeof snapshotContentSchema>;

export const restoreRequestSchema = z
  .object({
    destinationId: z.string().min(1),
    snapshotId: z.string().regex(/^[0-9a-f]{8,64}$/, "Identifiant de sauvegarde invalide."),
    files: z.boolean(),
    // Services dont les bases sont à restaurer / clés de volumes.
    databases: z.array(z.string()),
    volumes: z.array(z.string()),
    // Sauvegarde l'état actuel avant d'écraser quoi que ce soit.
    safetyBackup: z.boolean(),
  })
  .refine((r) => r.files || r.databases.length > 0 || r.volumes.length > 0, {
    message: "Sélectionnez au moins un élément à restaurer.",
  });
export type RestoreRequest = z.infer<typeof restoreRequestSchema>;
