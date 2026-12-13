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

// --- Accès à un dépôt Git ---

// Un identifiant dans l'adresse finirait en clair dans la base, dans .git/config
// et dans les messages d'erreur de git.
export const repoUrlSchema = z
  .string()
  .trim()
  .min(3)
  .max(500)
  .refine((url) => !url.startsWith("-") && !/\s/.test(url), "Adresse de dépôt invalide.")
  .refine((url) => !/^https?:\/\/[^/]*@/i.test(url), "Retirez l'identifiant de l'adresse du dépôt et choisissez « Jeton d'accès ».");

export const gitAccessInputSchema = z.discriminatedUnion("type", [
  // Dépôt public, ou clé SSH commune à tout le panel.
  z.object({ type: z.literal("server") }),
  // Paire de clés propre au projet, créée au préalable (POST /api/git/keys).
  z.object({ type: z.literal("deploy-key"), keyId: z.uuid() }),
  z.object({
    type: z.literal("token"),
    token: z.string().trim().min(1, "Jeton manquant.").max(1000).regex(/^[\x21-\x7e]+$/, "Jeton invalide."),
    // Seuls certains jetons en demandent un (deploy token GitLab).
    username: z.string().trim().max(200).regex(/^[\x21-\x7e]*$/, "Nom d'utilisateur invalide.").optional(),
  }),
]);
export type GitAccessInput = z.infer<typeof gitAccessInputSchema>;

export const repoAccessSchema = z
  .object({ repoUrl: repoUrlSchema, access: gitAccessInputSchema })
  .refine(({ repoUrl, access }) => access.type !== "token" || /^https:\/\//i.test(repoUrl), "Un jeton d'accès demande une adresse en https://.")
  .refine(
    ({ repoUrl, access }) => access.type !== "deploy-key" || !/^https?:\/\//i.test(repoUrl),
    "Une clé de déploiement demande l'adresse SSH du dépôt (git@…).",
  );
export type RepoAccess = z.infer<typeof repoAccessSchema>;

export interface GitKey {
  id: string;
  publicKey: string;
}

export interface RepoCheck {
  ok: boolean;
  // Branche par défaut du dépôt si l'accès fonctionne.
  branch: string | null;
  error: string | null;
}

export interface ProjectGit {
  repoUrl: string;
  // null : HEAD détachée ou dossier sans dépôt utilisable.
  branch: string | null;
  commit: { sha: string; subject: string; author: string; date: string } | null;
  access: { type: GitAccessInput["type"]; publicKey: string | null; username: string | null };
  webhook: {
    enabled: boolean;
    path: string;
    // Depuis le démarrage du panel.
    lastDelivery: { at: string; outcome: string } | null;
  };
}

// --- Déploiements depuis Git ---

export interface GitDeployment {
  id: string;
  trigger: "webhook" | "manual";
  status: "queued" | "running" | "success" | "failed";
  step: string;
  branch: string | null;
  previousCommit: string | null;
  commit: string | null;
  subject: string | null;
  author: string | null;
  message: string | null;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
}

// --- Projets : simples espaces de travail (dossier + éventuel compose) ---

export const createProjectSchema = z.object({
  name: z.string().min(2).max(64),
  repoUrl: repoUrlSchema.optional(),
  // Absent : clé SSH du panel (ou dépôt public).
  access: gitAccessInputSchema.optional(),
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
  repoUrl: repoUrlSchema.optional(),
});
export type CreateServiceInput = z.infer<typeof createServiceSchema>;

// --- Catalogue : services prêts à l'emploi ---

export const catalogIdSchema = z.enum(["postgres", "mysql", "redis", "s3"]);
export type CatalogId = z.infer<typeof catalogIdSchema>;

// `versions` : la première est proposée par défaut.
export const CATALOG: Record<CatalogId, { label: string; description: string; defaultName: string; versions: string[] }> = {
  postgres: { label: "PostgreSQL", description: "Base de données relationnelle", defaultName: "postgres", versions: ["18", "17", "16"] },
  mysql: { label: "MySQL", description: "Base de données relationnelle", defaultName: "mysql", versions: ["8.4", "9.7"] },
  redis: { label: "Redis", description: "Cache, files d'attente, sessions", defaultName: "redis", versions: ["8", "7.4"] },
  s3: { label: "Stockage S3", description: "RustFS, compatible S3 (remplace MinIO)", defaultName: "s3", versions: ["1.0.7"] },
};

export const installCatalogSchema = z
  .object({
    template: catalogIdSchema,
    name: serviceNameSchema.regex(/^[a-z]/, "Le nom doit commencer par une lettre."),
    version: z.string(),
    // Rattache aussi le service au réseau partagé du regroupement.
    shareNetwork: z.boolean(),
    // Publie les ports sur 127.0.0.1 (tunnel SSH, ou Caddy pour le stockage S3).
    publish: z.boolean(),
  })
  .refine((v) => CATALOG[v.template].versions.includes(v.version), "Version inconnue.");
export type InstallCatalogInput = z.infer<typeof installCatalogSchema>;

export interface CatalogResult {
  service: string;
  // Fichier où le service a été ajouté.
  file: string;
  // Variables du .env du projet, avec leur valeur ; affichées une seule fois.
  variables: { name: string; value: string }[];
  // Le .env contenait déjà ces variables : elles ont été gardées.
  reused: boolean;
  // Adresse depuis les autres services du projet, puis depuis le regroupement.
  host: string;
  sharedHost: string | null;
  // `path` : page à ouvrir dans un navigateur, vide si ce n'est pas du HTTP.
  ports: { label: string; inside: number; published: number | null; path: string }[];
  // Le service est ajouté mais n'a pas démarré.
  startError: string | null;
}

// Réseau partagé auquel un nouveau service du projet peut être rattaché.
export interface CatalogOptions {
  sharedNetwork: string | null;
}

// --- Terminal ---

export const terminalMessageSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("input"), data: z.string() }),
  z.object({ type: z.literal("resize"), cols: z.number().int().min(2).max(1000), rows: z.number().int().min(2).max(1000) }),
]);
export type TerminalMessage = z.infer<typeof terminalMessageSchema>;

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

// Google Drive et Dropbox : la connexion passe par le site du fournisseur, qui
// renvoie ensuite le navigateur sur la page des sauvegardes (?code=…&state=…).
export const cloudProviderSchema = z.enum(["drive", "dropbox"]);
export type CloudProvider = z.infer<typeof cloudProviderSchema>;
export const CLOUD_PROVIDERS: Record<CloudProvider, { label: string }> = {
  drive: { label: "Google Drive" },
  dropbox: { label: "Dropbox" },
};
export const CLOUD_REDIRECT_PATH = "/admin/backups";

const originSchema = z.string().regex(/^https?:\/\/[^\s/]+$/, "Adresse du panel invalide.");
export const startCloudDestinationSchema = z.object({
  origin: originSchema,
  provider: cloudProviderSchema,
  name: destinationNameSchema,
  clientId: z.string().trim().min(1).max(256),
  clientSecret: z.string().trim().min(1).max(512),
  folder: z.string().trim().regex(/^[A-Za-z0-9][A-Za-z0-9._ -]{0,62}$/, "Nom de dossier invalide (lettres, chiffres, espaces, . _ -)."),
  password: repositoryPasswordSchema,
});
export type StartCloudDestinationInput = z.infer<typeof startCloudDestinationSchema>;
export const reconnectCloudDestinationSchema = z.object({ origin: originSchema });
export const finishCloudDestinationSchema = z.object({ state: z.string().min(1).max(200), code: z.string().min(1).max(4096) });

// `password` : null pour une reconnexion, la destination existait déjà.
export interface CloudDestinationResult {
  destination: BackupDestination;
  password: string | null;
}

// Vue publique d'une destination : jamais les secrets.
export const backupDestinationSchema = z.object({
  id: z.string(),
  type: z.enum(["local", "s3", "drive", "dropbox"]),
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

// --- Connexion et double authentification (Admin Area > Sécurité) ---

export const loginResultSchema = z.object({
  // null tant que le code de double authentification n'est pas fourni.
  email: z.string().nullable(),
  twoFactorRequired: z.boolean(),
});
export type LoginResult = z.infer<typeof loginResultSchema>;

export const twoFactorStatusSchema = z.object({
  enabled: z.boolean(),
  enabledAt: z.string().nullable(),
  recoveryCodesLeft: z.number(),
});
export type TwoFactorStatus = z.infer<typeof twoFactorStatusSchema>;

// Secret proposé à l'activation, jamais renvoyé ensuite.
export const twoFactorSetupSchema = z.object({ secret: z.string(), uri: z.string() });
export type TwoFactorSetup = z.infer<typeof twoFactorSetupSchema>;

// --- Journal d'audit (Admin Area > Sécurité) ---

export const auditEntrySchema = z.object({
  id: z.number(),
  at: z.string(),
  // null : tentative de connexion, personne n'est encore identifié.
  actor: z.string().nullable(),
  ip: z.string(),
  label: z.string(),
  target: z.string().nullable(),
  ok: z.boolean(),
  status: z.number(),
});
export type AuditEntry = z.infer<typeof auditEntrySchema>;

export const auditPageSchema = z.object({
  entries: z.array(auditEntrySchema),
  // À passer dans `before` pour la page suivante ; null = fin du journal.
  next: z.number().nullable(),
});
export type AuditPage = z.infer<typeof auditPageSchema>;

// --- Fichiers édités dans le panel (.env, docker-compose.yml, Caddy) ---

// Remplace une valeur du .env que le serveur n'a pas envoyée. Laissée telle
// quelle à l'enregistrement, elle garde la valeur du fichier.
export const MASKED_VALUE = "••••••••";

export const editedFileSchema = z.object({
  content: z.string(),
  // Empreinte du fichier sur disque : l'enregistrement est refusé s'il a changé
  // entre-temps (git pull, autre onglet…).
  version: z.string(),
});
export type EditedFile = z.infer<typeof editedFileSchema>;

export const saveFileSchema = z.object({ content: z.string().max(1_000_000), version: z.string().min(1) });
export type SaveFileInput = z.infer<typeof saveFileSchema>;

export const fileCheckSchema = z.object({
  // null = valide.
  error: z.string().nullable(),
  warnings: z.array(z.string()),
});
export type FileCheck = z.infer<typeof fileCheckSchema>;

// --- Notifications (Admin Area > Notifications) ---

export const eventLevelSchema = eventSchema.shape.level;
export type EventLevel = z.infer<typeof eventLevelSchema>;

const channelNameSchema = z.string().trim().min(1).max(64);

export const createNotificationChannelSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("discord"),
    name: channelNameSchema,
    minLevel: eventLevelSchema,
    url: z
      .string()
      .trim()
      .regex(
        /^https:\/\/(?:(?:canary|ptb)\.)?discord(?:app)?\.com\/api\/webhooks\/\d+\/[\w-]+$/,
        "URL invalide : attendu https://discord.com/api/webhooks/…",
      ),
  }),
  z.object({
    type: z.literal("slack"),
    name: channelNameSchema,
    minLevel: eventLevelSchema,
    url: z
      .string()
      .trim()
      .regex(/^https:\/\/hooks\.slack(?:-gov)?\.com\/[\w/-]+$/, "URL invalide : attendu https://hooks.slack.com/services/…"),
  }),
  z.object({
    type: z.literal("telegram"),
    name: channelNameSchema,
    minLevel: eventLevelSchema,
    botToken: z.string().trim().regex(/^\d+:[\w-]{30,}$/, "Jeton de bot invalide : attendu 123456789:ABC…"),
    chatId: z.string().trim().regex(/^(?:-?\d+|@\w{5,})$/, "Identifiant de conversation invalide : un nombre, ou @nom_du_canal."),
  }),
  z.object({
    type: z.literal("ntfy"),
    name: channelNameSchema,
    minLevel: eventLevelSchema,
    url: z
      .string()
      .trim()
      .regex(/^https?:\/\/[^\s/?#@]+(?:\/[^\s/?#]+)*\/[\w-]{1,64}$/, "URL invalide : attendu https://ntfy.sh/mon-sujet"),
    token: z.string().trim().regex(/^[\w-]+$/, "Jeton d'accès invalide.").max(256).optional(),
  }),
]);
export type CreateNotificationChannelInput = z.infer<typeof createNotificationChannelSchema>;
export type NotificationChannelType = CreateNotificationChannelInput["type"];

export const updateNotificationChannelSchema = z.object({
  enabled: z.boolean().optional(),
  minLevel: eventLevelSchema.optional(),
});
export type UpdateNotificationChannelInput = z.infer<typeof updateNotificationChannelSchema>;

// Vue publique d'un canal : ni URL complète, ni jeton.
export const notificationChannelSchema = z.object({
  id: z.string(),
  type: z.enum(["discord", "slack", "telegram", "ntfy"]),
  name: z.string(),
  enabled: z.boolean(),
  minLevel: eventLevelSchema,
  target: z.string(),
  // Dernier envoi depuis le démarrage du panel.
  lastDelivery: z.object({ at: z.string(), error: z.string().nullable() }).nullable(),
});
export type NotificationChannel = z.infer<typeof notificationChannelSchema>;

export const notificationOverviewSchema = z.object({
  channels: z.array(notificationChannelSchema),
  // Adresse qui reçoit les alertes par e-mail (SMTP du .env), null = désactivé.
  emailTo: z.string().nullable(),
});
export type NotificationOverview = z.infer<typeof notificationOverviewSchema>;

// --- Stockage et nettoyage (Admin Area > Stockage) ---

export const storageSettingsSchema = z
  .object({
    // Alertes, en % d'occupation de chaque disque utilisé par le panel ou Docker.
    warningPercent: z.number().int().min(50).max(98),
    criticalPercent: z.number().int().min(51).max(99),
    // Chaque nuit, et dès qu'un disque passe un seuil d'alerte.
    autoClean: z.boolean(),
    // Cache de build et images nommées : ne touche à rien de plus récent.
    keepDays: z.number().int().min(1).max(365),
    // Aussi les images nommées dont aucun conteneur ni projet ne se sert.
    unusedImages: z.boolean(),
  })
  .refine((s) => s.warningPercent < s.criticalPercent, { message: "Le seuil d'avertissement doit être inférieur au seuil critique." });
export type StorageSettings = z.infer<typeof storageSettingsSchema>;

export interface StorageDisk {
  path: string;
  totalBytes: number;
  usedBytes: number;
  percent: number;
}

export interface StorageImage {
  id: string;
  // « dépôt:tag » ; vide pour une image laissée par un rebuild.
  names: string[];
  // Place rendue si on la supprime seule / taille totale, couches partagées comprises.
  uniqueBytes: number;
  totalBytes: number;
  createdAt: string;
  // Qui s'en sert ; null = supprimable.
  usedBy: string | null;
}

export interface StorageContainer {
  id: string;
  name: string;
  image: string;
  status: string;
  sizeBytes: number;
  createdAt: string;
}

export interface StorageVolume {
  name: string;
  anonymous: boolean;
  // Projet Compose qui l'a créé, d'après son étiquette.
  composeProject: string | null;
  sizeBytes: number;
}

export interface CleanupRun {
  at: string;
  trigger: "manual" | "schedule" | "alert";
  freedBytes: number;
  removed: number;
  errors: string[];
}

export interface CleanupProgress {
  trigger: CleanupRun["trigger"];
  startedAt: string;
  // Opération en cours, en clair.
  step: string;
  // Opérations finies / prévues ; total 0 tant que la vérification n'est pas finie.
  done: number;
  total: number;
  freedBytes: number;
}

export interface CleanupState {
  // null : aucun nettoyage en cours.
  current: CleanupProgress | null;
  last: CleanupRun | null;
  // Pourquoi le dernier nettoyage demandé n'a pas pu se faire ; rien n'a été supprimé.
  error: string | null;
}

export interface StorageReport {
  disks: StorageDisk[];
  usage: { images: number; containers: number; volumes: number; buildCache: number };
  images: StorageImage[];
  // Conteneurs arrêtés qui n'appartiennent à aucun projet du panel.
  containers: StorageContainer[];
  // Volumes qu'aucun conteneur n'utilise et qu'aucun projet ne déclare.
  volumes: StorageVolume[];
  buildCacheReclaimable: number;
  // Un projet illisible empêche de savoir ce qui sert : ni volume ni image nommée supprimables.
  blocked: string | null;
  settings: StorageSettings;
  lastCleanup: CleanupRun | null;
}

const dockerIdSchema = z.string().regex(/^(?:sha256:)?[0-9a-f]{12,64}$/, "Identifiant invalide.");
export const cleanStorageSchema = z.object({
  danglingImages: z.boolean(),
  // Cache de build non utilisé depuis N jours ; null = ne pas y toucher.
  buildCacheDays: z.number().int().min(0).max(365).nullable(),
  images: z.array(dockerIdSchema).max(500),
  containers: z.array(dockerIdSchema).max(500),
  volumes: z.array(z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/, "Nom de volume invalide.")).max(500),
});
export type CleanStorageInput = z.infer<typeof cleanStorageSchema>;

// --- Logs des services ---

const optionalDate = z.iso.datetime({ offset: true }).optional();
export const logQuerySchema = z.object({
  // Noms séparés par des virgules ; absent = tous les services.
  services: z
    .string()
    .transform((v) => v.split(",").filter(Boolean))
    .optional(),
  since: optionalDate,
  until: optionalDate,
  // Mots tous présents dans la ligne, sans casse ; « -mot » l'exclut.
  q: z.string().max(200).optional(),
  errors: z.enum(["true", "false"]).transform((v) => v === "true").optional(),
  limit: z.coerce.number().int().min(1).max(5000).default(500),
});
export type LogQuery = z.output<typeof logQuerySchema>;

export interface LogLine {
  service: string;
  at: string;
  text: string;
}
export interface LogResult {
  // Les plus récentes, dans l'ordre chronologique.
  lines: LogLine[];
  // Nombre total de lignes trouvées, dont seules les dernières sont renvoyées.
  matched: number;
  // Journal trop volumineux : une partie n'a pas été fouillée.
  incomplete: boolean;
  // Heure du serveur au début de la lecture : d'où reprendre pour suivre en direct.
  readAt: string;
}

// --- Tâches planifiées d'un projet ---

export const taskInputSchema = z.object({
  name: z.string().trim().min(1, "Le nom est requis.").max(64),
  service: z.string().min(1).max(63),
  // exec : dans le conteneur en marche. run : dans un conteneur neuf, retiré à la fin.
  mode: z.enum(["exec", "run"]),
  command: z.string().trim().min(1, "La commande est requise.").max(2000),
  user: z
    .string()
    .trim()
    .regex(/^[A-Za-z0-9_][A-Za-z0-9_.-]{0,31}(?::[A-Za-z0-9_][A-Za-z0-9_.-]{0,31})?$/, "Utilisateur invalide : attendu un nom, un uid, ou uid:gid.")
    .nullable(),
  // Cinq champs cron, à l'heure du serveur.
  schedule: z.string().trim().min(1).max(100),
  timeoutMinutes: z.number().int().min(1).max(1440),
  enabled: z.boolean(),
});
export type TaskInput = z.infer<typeof taskInputSchema>;

export interface TaskRun {
  id: string;
  trigger: "schedule" | "manual";
  status: "running" | "success" | "failed";
  exitCode: number | null;
  message: string | null;
  startedAt: string;
  finishedAt: string | null;
}

export interface ScheduledTask extends TaskInput {
  id: string;
  nextRunAt: string | null;
  // Les plus récentes d'abord.
  runs: TaskRun[];
}

// --- Pare-feu et ports ouverts (Admin Area > Pare-feu) ---

export type PortExposure = "public" | "restricted" | "blocked" | "local";

export interface ListeningPort {
  port: number;
  protocol: "tcp" | "udp";
  addresses: string[];
  // Conteneur ou programme à l'écoute.
  owner: string | null;
  // Publié par Docker : le trafic ne passe pas par les règles UFW.
  docker: boolean;
  exposure: PortExposure;
}

export interface FirewallRule {
  to: string;
  action: string;
  from: string;
  comment: string | null;
}

export interface FirewallReport {
  // absent : UFW n'est pas installé.
  ufw: "active" | "inactive" | "absent";
  defaultIncoming: string | null;
  rules: FirewallRule[];
  ports: ListeningPort[];
  checkedAt: string;
}

// --- Sites servis par Caddy (Admin Area > Caddy) ---

export interface CaddySite {
  host: string;
  https: boolean;
  // Adresses des reverse_proxy, avec le résultat d'une connexion à l'instant.
  upstreams: { address: string; up: boolean }[];
  redirect: string | null;
  files: boolean;
  // Fin de validité du certificat présenté ; null : pas de HTTPS, ou aucun certificat.
  certificateExpiresAt: string | null;
}
