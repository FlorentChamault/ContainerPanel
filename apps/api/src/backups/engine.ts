import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { copyFileSync, cpSync, existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { promisify } from "node:util";
import { eq } from "drizzle-orm";
import type { ProjectBackupInfo, ProjectBackupSettings, RestoreRequest, SnapshotContent } from "@containerpanel/shared";
import { config } from "../config.js";
import { db, sqlite } from "../db/client.js";
import { projectBackupSettings, projects } from "../db/schema.js";
import { composeFileExists, listProjectVolumes } from "../projects/compose.js";
import { dockerEnv } from "../projects/dockerEnv.js";
import { resolveProjectDir } from "../projects/paths.js";
import { readProjectCaddyfile, writeProjectCaddyfile } from "../proxy/projectCaddyfile.js";
import { saveProjectCaddyfile } from "../proxy/sync.js";
import { CURRENT_VERSION, REPO_ROOT } from "../system/updates.js";
import { type DumpFile, dataDirectories, detectEngine, dumpService, isReady, restoreService, waitUntilReady } from "./databases.js";
import { type Mount, dumpFile, extractDumps, resticBackup, restoreSubtree } from "./restic.js";
import { type Destination, STAGING_ROOT } from "./store.js";

const execFileAsync = promisify(execFile);

export type Project = typeof projects.$inferSelect;
type Step = (step: string) => void;

// Arborescence d'un snapshot, la même pour tous les projets :
//   /backup/files            dossier du projet
//   /backup/volumes/<clé>    volumes nommés du compose
//   /backup/dumps            dumps des bases + manifest.json
const MANIFEST = "/backup/dumps/manifest.json";

interface Manifest {
  version: 1;
  panelVersion: string;
  project: { slug: string; name: string; repoUrl: string | null } | null;
  // uid du panel à la sauvegarde, pour réattribuer ses fichiers ailleurs.
  uid: number;
  dumps: DumpFile[];
  volumes: string[];
}

// Reconstructibles par un build ou une installation : volumineux et inutiles.
const REGENERABLE_DIRS = ["node_modules", ".venv", "__pycache__", ".pnpm-store", ".turbo", ".next/cache"];

async function docker(args: string[], cwd?: string): Promise<string> {
  const { stdout } = await execFileAsync("docker", args, { env: dockerEnv, cwd, maxBuffer: 64 * 1024 * 1024 });
  return stdout;
}

export function getProjectBackupSettings(projectId: string): ProjectBackupSettings {
  const row = db.select().from(projectBackupSettings).where(eq(projectBackupSettings.projectId, projectId)).get();
  return { enabled: row?.enabled ?? true, excludedVolumes: row?.excludedVolumes ?? [] };
}

// --- Découverte de ce qu'un projet contient ---------------------------------

interface InspectedContainer {
  Id: string;
  Config: { Image: string; Env: string[] | null; Labels: Record<string, string> | null };
  State: { Running: boolean };
  Mounts: { Type: string; Name?: string; Source: string; Destination: string }[];
}

interface DatabaseService {
  service: string;
  container: string;
  engine: DumpFile["engine"];
  certain: boolean;
  running: boolean;
  dataMount: InspectedContainer["Mounts"][number] | null;
}

async function inspectContainers(dir: string): Promise<InspectedContainer[]> {
  if (!composeFileExists(dir)) return [];
  const ids = (await docker(["compose", "ps", "-a", "-q"], dir)).split("\n").filter(Boolean);
  if (ids.length === 0) return [];
  const containers = JSON.parse(await docker(["inspect", ...ids])) as InspectedContainer[];
  // Hors conteneurs temporaires de `docker compose run`.
  return containers.filter((c) => c.Config.Labels?.["com.docker.compose.oneoff"] !== "True");
}

const serviceName = (c: InspectedContainer) => c.Config.Labels?.["com.docker.compose.service"] ?? c.Id.slice(0, 12);

async function findDatabases(containers: InspectedContainer[]): Promise<DatabaseService[]> {
  const found: DatabaseService[] = [];
  for (const c of containers) {
    const env = new Map(
      (c.Config.Env ?? []).map((line) => {
        const i = line.indexOf("=");
        return [line.slice(0, i), line.slice(i + 1)] as const;
      }),
    );
    const detected = detectEngine(c.Config.Image, env);
    if (!detected) continue;
    // Image maison dérivée d'une base : ne compte que si un serveur répond.
    if (!detected.certain && !(c.State.Running && (await isReady(c.Id, detected.engine)))) continue;
    const dirs = dataDirectories(detected.engine, env);
    const dataMount = c.Mounts.find((m) => dirs.some((d) => d === m.Destination || d.startsWith(`${m.Destination}/`))) ?? null;
    found.push({ service: serviceName(c), container: c.Id, ...detected, running: c.State.Running, dataMount });
  }
  return found;
}

const isInside = (path: string, parent: string) => path === parent || path.startsWith(parent + sep);

export async function describeProject(project: Project): Promise<Omit<ProjectBackupInfo, "settings" | "runs">> {
  const dir = resolve(resolveProjectDir(project));
  const containers = await inspectContainers(dir);
  const [databases, volumes] = await Promise.all([findDatabases(containers), listProjectVolumes(dir)]);
  const declared = new Set(volumes.map((v) => v.name));
  const uncovered = containers.flatMap((c) =>
    c.Mounts.filter((m) => (m.Type === "volume" ? !declared.has(m.Name ?? "") : m.Type === "bind" && !isInside(m.Source, dir)))
      // Le contenu d'une base est couvert par son dump, quel que soit le montage.
      .filter((m) => !databases.some((d) => d.container === c.Id && d.dataMount?.Destination === m.Destination && d.running))
      .map((m) => ({
        service: serviceName(c),
        source: m.Type === "volume" ? "volume anonyme" : m.Source,
        target: m.Destination,
      })),
  );
  return {
    databases: databases.map(({ service, engine, running }) => ({ service, engine, running })),
    volumes: volumes.map((v) => ({
      key: v.key,
      name: v.name,
      exists: v.exists,
      database: databases.find((d) => d.dataMount?.Name === v.name)?.service ?? null,
    })),
    uncovered,
  };
}

// --- Sauvegarde --------------------------------------------------------------

export interface BackupResult {
  bytesTotal: number;
  bytesAdded: number;
  warnings: string[];
  // Destinations en échec ; les autres ont bien reçu la sauvegarde.
  failures: string[];
}

function createStaging(): string {
  const dir = join(STAGING_ROOT, randomUUID());
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  return dir;
}

async function sendToDestinations(
  destinations: Destination[],
  params: { tags: string[]; mounts: Mount[]; excludes: string[] },
  step: Step,
): Promise<BackupResult> {
  const result: BackupResult = { bytesTotal: 0, bytesAdded: 0, warnings: [], failures: [] };
  for (const destination of destinations) {
    step(`Envoi vers « ${destination.name} »`);
    try {
      const summary = await resticBackup(destination, params);
      result.bytesTotal = Math.max(result.bytesTotal, summary.bytesTotal);
      result.bytesAdded += summary.bytesAdded;
      if (summary.partial) result.warnings.push(`« ${destination.name} » : certains fichiers n'ont pas pu être lus.`);
    } catch (err) {
      result.failures.push(`« ${destination.name} » : ${(err as Error).message}`);
    }
  }
  return result;
}

export const projectTag = (slug: string) => `project:${slug}`;
export const PANEL_TAG = "panel";
const triggerTag = (trigger: string) => `trigger:${trigger}`;

export async function backupProject(
  project: Project,
  destinations: Destination[],
  trigger: "schedule" | "manual" | "pre-restore",
  step: Step,
): Promise<BackupResult> {
  const dir = resolve(resolveProjectDir(project));
  if (!existsSync(dir)) throw new Error(`Dossier du projet introuvable : ${dir}`);
  const { excludedVolumes } = getProjectBackupSettings(project.id);

  step("Analyse du projet");
  const containers = await inspectContainers(dir);
  const [databases, declaredVolumes] = await Promise.all([findDatabases(containers), listProjectVolumes(dir)]);

  const staging = createStaging();
  try {
    const manifest: Manifest = {
      version: 1,
      panelVersion: CURRENT_VERSION,
      project: { slug: project.slug, name: project.name, repoUrl: project.repoUrl },
      uid: process.getuid!(),
      dumps: [],
      volumes: [],
    };
    // Dossiers de données remplacés par un dump.
    const dumpedVolumes = new Set<string>();
    const excludes = REGENERABLE_DIRS.map((d) => `/backup/files/**/${d}`);

    for (const database of databases) {
      // Base arrêtée : pas de dump possible, mais son volume ne bouge pas, la
      // copie brute est donc cohérente.
      if (!database.running) continue;
      step(`Dump de ${database.service}`);
      if (!(await waitUntilReady(database.container, database.engine, 30_000))) {
        throw new Error(`La base du service « ${database.service} » ne répond pas : dump impossible.`);
      }
      try {
        manifest.dumps.push(...(await dumpService({ ...database, dir: staging })));
      } catch (err) {
        throw new Error(`Dump du service « ${database.service} » : ${(err as Error).message}`);
      }
      const mount = database.dataMount;
      if (mount?.Type === "volume" && mount.Name) dumpedVolumes.add(mount.Name);
      if (mount?.Type === "bind" && isInside(mount.Source, dir) && mount.Source !== dir) {
        excludes.push(`/backup/files/${relative(dir, mount.Source)}`);
      }
    }

    const mounts: Mount[] = [{ type: "bind", source: dir, target: "/backup/files", readonly: true }];
    for (const volume of declaredVolumes) {
      if (!volume.exists || excludedVolumes.includes(volume.key) || dumpedVolumes.has(volume.name)) continue;
      manifest.volumes.push(volume.key);
      mounts.push({ type: "volume", source: volume.name, target: `/backup/volumes/${volume.key}`, readonly: true });
    }
    // Les sous-projets vivent dans le dossier de leur parent mais ont leur
    // propre sauvegarde.
    for (const child of db.select({ slug: projects.slug }).from(projects).where(eq(projects.parentId, project.id)).all()) {
      excludes.push(`/backup/files/${child.slug}`);
    }

    writeFileSync(join(staging, "manifest.json"), JSON.stringify(manifest, null, 2));
    mounts.push({ type: "bind", source: staging, target: "/backup/dumps", readonly: true });

    return await sendToDestinations(destinations, { tags: [projectTag(project.slug), triggerTag(trigger)], mounts, excludes }, step);
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
}

// Le panel lui-même : de quoi le reconstruire sur un autre serveur (procédure
// manuelle, voir docs/backups.md).
export async function backupPanel(destinations: Destination[], trigger: "schedule" | "manual", step: Step): Promise<BackupResult> {
  step("Copie de la base du panel");
  const staging = createStaging();
  try {
    await sqlite.backup(join(staging, "containerpanel.sqlite"));
    const optional: [string, string][] = [
      [join(REPO_ROOT, ".env"), "env"],
      [config.caddyfilePath, "Caddyfile"],
      [join(config.backupDir, "config.json"), "backup-config.json"],
    ];
    for (const [source, name] of optional) if (existsSync(source)) copyFileSync(source, join(staging, name));
    const ssh = join(dirname(config.databasePath), "ssh");
    if (existsSync(ssh)) cpSync(ssh, join(staging, "ssh"), { recursive: true });
    if (existsSync(config.secretsDir)) cpSync(config.secretsDir, join(staging, "secrets"), { recursive: true });
    return await sendToDestinations(
      destinations,
      {
        tags: [PANEL_TAG, triggerTag(trigger)],
        mounts: [{ type: "bind", source: staging, target: "/backup/panel", readonly: true }],
        excludes: [],
      },
      step,
    );
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
}

// --- Restauration ------------------------------------------------------------

async function readManifest(destination: Destination, snapshotId: string): Promise<Manifest> {
  return JSON.parse(await dumpFile(destination, snapshotId, MANIFEST)) as Manifest;
}

export async function snapshotContent(destination: Destination, snapshotId: string): Promise<SnapshotContent> {
  const manifest = await readManifest(destination, snapshotId);
  const services = new Map<string, SnapshotContent["databases"][number]>();
  for (const dump of manifest.dumps) {
    const entry = services.get(dump.service) ?? { service: dump.service, engine: dump.engine, names: [], bytes: 0 };
    if (dump.database !== null) entry.names.push(dump.database);
    entry.bytes += dump.bytes;
    services.set(dump.service, entry);
  }
  return { databases: [...services.values()], volumes: manifest.volumes };
}

// Remplace les fichiers du projet. Son fichier Caddy passe par la validation
// habituelle : une vieille config en conflit casserait le routage de tous.
async function restoreFiles(destination: Destination, request: RestoreRequest, manifest: Manifest, dir: string): Promise<string[]> {
  const currentCaddy = readProjectCaddyfile(dir);
  await restoreSubtree(destination, {
    snapshotId: request.snapshotId,
    subtree: "/backup/files",
    mount: { type: "bind", source: dir },
    mirror: false,
    chown:
      manifest.uid !== process.getuid!() ? { fromUid: manifest.uid, uid: process.getuid!(), gid: process.getgid!() } : undefined,
  });
  const restoredCaddy = readProjectCaddyfile(dir);
  if (restoredCaddy === currentCaddy) return [];
  writeProjectCaddyfile(dir, currentCaddy);
  try {
    await saveProjectCaddyfile(dir, restoredCaddy);
    return [];
  } catch (err) {
    return [`Config Caddy du projet non restaurée, l'actuelle est conservée : ${(err as Error).message.slice(0, 300)}`];
  }
}

export async function restoreProject(project: Project, destination: Destination, request: RestoreRequest, step: Step): Promise<string[]> {
  const dir = resolve(resolveProjectDir(project));
  step("Lecture de la sauvegarde");
  const manifest = await readManifest(destination, request.snapshotId);
  if (manifest.project?.slug !== project.slug) throw new Error("Cette sauvegarde n'est pas celle de ce projet.");
  const missing = [
    ...request.volumes.filter((v) => !manifest.volumes.includes(v)).map((v) => `volume ${v}`),
    ...request.databases.filter((s) => !manifest.dumps.some((d) => d.service === s)).map((s) => `base ${s}`),
  ];
  if (missing.length > 0) throw new Error(`Absent de cette sauvegarde : ${missing.join(", ")}.`);

  const warnings: string[] = [];
  const staging = createStaging();
  const before = await inspectContainers(dir);
  const runningBefore = [...new Set(before.filter((c) => c.State.Running).map(serviceName))];
  let stopped = false;
  try {
    // Tout récupérer avant d'arrêter ou d'écraser quoi que ce soit : une
    // destination injoignable ou un dépôt abîmé ne doit rien coûter.
    if (request.databases.length > 0) {
      step("Récupération des dumps");
      await extractDumps(destination, request.snapshotId, staging);
    }

    if (before.length > 0) {
      step("Arrêt des services");
      stopped = true;
      await docker(["compose", "stop"], dir);
    }

    if (request.files) {
      step("Restauration des fichiers");
      warnings.push(...(await restoreFiles(destination, request, manifest, dir)));
    }

    if (request.volumes.length > 0 || request.databases.length > 0) {
      if (!composeFileExists(dir)) {
        throw new Error("Pas de docker-compose.yml dans le projet : restaurez aussi ses fichiers.");
      }
      // Crée réseaux, volumes et conteneurs manquants (projet recréé de zéro),
      // avec les étiquettes attendues par Compose.
      step("Préparation des conteneurs");
      stopped = true;
      await docker(["compose", "up", "--no-start"], dir);
    }

    const volumes = request.volumes.length > 0 ? await listProjectVolumes(dir) : [];
    for (const key of request.volumes) {
      const volume = volumes.find((v) => v.key === key && v.exists);
      if (!volume) throw new Error(`Le volume « ${key} » n'existe plus dans le docker-compose.yml du projet.`);
      step(`Restauration du volume ${key}`);
      await restoreSubtree(destination, {
        snapshotId: request.snapshotId,
        subtree: `/backup/volumes/${key}`,
        mount: { type: "volume", source: volume.name },
        mirror: true,
      });
    }

    for (const service of request.databases) {
      step(`Restauration de la base ${service}`);
      await docker(["compose", "up", "-d", "--no-deps", service], dir);
      const container = (await docker(["compose", "ps", "-q", service], dir)).trim();
      const dumps = manifest.dumps.filter((d) => d.service === service);
      if (!(await waitUntilReady(container, dumps[0].engine, 180_000))) {
        throw new Error(`La base du service « ${service} » n'a pas démarré.`);
      }
      warnings.push(...(await restoreService({ container, engine: dumps[0].engine, dumps, dir: staging })));
    }
  } finally {
    rmSync(staging, { recursive: true, force: true });
    if (stopped) {
      // Même en cas d'échec : on remet en route ce qui tournait.
      step("Redémarrage des services");
      const targets = before.length > 0 ? runningBefore : [];
      if (before.length === 0 || targets.length > 0) {
        await docker(["compose", "up", "-d", ...targets], dir).catch((err: { stderr?: string; message: string }) => {
          warnings.push(`Redémarrage des services : ${(err.stderr || err.message).trim().split("\n").at(-1)}`);
        });
      }
      // Services arrêtés avant, démarrés seulement pour recevoir leur dump.
      const toStop = before.length > 0 ? request.databases.filter((s) => !runningBefore.includes(s)) : [];
      if (toStop.length > 0) await docker(["compose", "stop", ...toStop], dir).catch(() => {});
    }
  }
  return warnings;
}
