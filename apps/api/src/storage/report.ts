import { resolve } from "node:path";
import type { StorageContainer, StorageImage, StorageReport, StorageVolume } from "@containerpanel/shared";
import { CLOUD_IMAGE } from "../backups/rclone.js";
import { CACHE_VOLUME } from "../backups/restic.js";
import { config } from "../config.js";
import { db } from "../db/client.js";
import { projects } from "../db/schema.js";
import { type ComposeConfigJson, composeFileExists, execDocker } from "../projects/compose.js";
import { resolveProjectDir } from "../projects/paths.js";
import { listDisks } from "./disks.js";
import { lastCleanup, storageSettings } from "./settings.js";

// Ce que Docker occupe et ce qui peut partir sans rien casser. Le principe : en cas
// de doute, un élément est « utilisé ». Docker seul ne connaît que les conteneurs
// existants ; un projet arrêté n'en a plus, et ses volumes lui paraissent orphelins.

const BIG = { maxBuffer: 256 * 1024 * 1024 };
const docker = async (args: string[], cwd?: string) => (await execDocker(args, { ...BIG, cwd })).stdout;
const lines = (text: string) => text.split("\n").filter((l) => l.trim());

const UNITS: Record<string, number> = { B: 1, kB: 1e3, MB: 1e6, GB: 1e9, TB: 1e12 };
export function parseSize(value: string): number {
  const match = /^([\d.]+)\s*([A-Za-z]+)/.exec(value.trim());
  return match ? Math.round(Number(match[1]) * (UNITS[match[2]] ?? 1)) : 0;
}

// --- Ce dont les projets du panel ont besoin ---------------------------------------

interface ProjectNeeds {
  dirs: Set<string>;
  volumes: Set<string>;
  // Identifiant d'image -> projet.
  images: Map<string, string>;
  unreadable: string[];
}

async function imageIds(references: string[]): Promise<string[]> {
  if (references.length === 0) return [];
  const args = ["image", "inspect", "--format", "{{.Id}}", ...references];
  // Échoue si une seule est absente, après avoir affiché les autres.
  return lines(await docker(args).catch((err: { stdout?: string }) => err.stdout ?? ""));
}

async function projectNeeds(): Promise<ProjectNeeds> {
  const needs: ProjectNeeds = { dirs: new Set(), volumes: new Set([CACHE_VOLUME]), images: new Map(), unreadable: [] };
  for (const id of await imageIds([config.resticImage, CLOUD_IMAGE])) needs.images.set(id, "ContainerPanel (sauvegardes)");
  await Promise.all(
    db
      .select()
      .from(projects)
      .all()
      .map(async (project) => {
        const dir = resolve(resolveProjectDir(project));
        needs.dirs.add(dir);
        if (!composeFileExists(dir)) return;
        let compose: ComposeConfigJson;
        try {
          // Tous les profils : un service facultatif a aussi ses volumes.
          compose = JSON.parse(await docker(["compose", "--profile", "*", "config", "--format", "json"], dir)) as ComposeConfigJson;
        } catch {
          needs.unreadable.push(project.name);
          return;
        }
        for (const [key, volume] of Object.entries(compose.volumes ?? {})) needs.volumes.add(volume?.name ?? `${compose.name}_${key}`);
        const references = Object.entries(compose.services ?? {}).map(([name, service]) => service.image ?? `${compose.name}-${name}`);
        for (const id of await imageIds(references)) needs.images.set(id, project.name);
      }),
  );
  return needs;
}

// --- État de Docker -------------------------------------------------------------

interface DfImage {
  ID: string;
  Size: string;
  UniqueSize: string;
}
type DfSummary = { Type: string; Size: string };
interface Df {
  Images: DfImage[] | null;
  Containers: { ID: string; Size: string }[] | null;
  Volumes: { Name: string; Size: string }[] | null;
  BuildCache: { Size: string; InUse: string | boolean; Shared: string | boolean }[] | null;
}

interface Container {
  id: string;
  name: string;
  imageId: string;
  image: string;
  running: boolean;
  workingDir: string;
  createdAt: string;
  mounts: { Type: string; Name?: string }[];
}

async function listContainers(): Promise<Container[]> {
  const ids = lines(await docker(["ps", "-aq", "--no-trunc"]));
  if (ids.length === 0) return [];
  const format =
    '{"id":{{json .Id}},"name":{{json .Name}},"imageId":{{json .Image}},"image":{{json .Config.Image}},"running":{{json .State.Running}},"createdAt":{{json .Created}},"labels":{{json .Config.Labels}},"mounts":{{json .Mounts}}}';
  // Un conteneur peut disparaître entre les deux commandes : on garde les autres.
  const output = await docker(["inspect", "--type", "container", "--format", format, ...ids]).catch((err: { stdout?: string }) => {
    if (!err.stdout) throw err;
    return err.stdout;
  });
  return lines(output).map((line) => {
    const { labels, name, mounts, ...rest } = JSON.parse(line) as Container & { labels: Record<string, string> | null };
    return { ...rest, name: name.replace(/^\//, ""), mounts: mounts ?? [], workingDir: labels?.["com.docker.compose.project.working_dir"] ?? "" };
  });
}

// `docker system df` ne donne qu'un seul nom par image, d'où cette lecture.
async function imageDetails(ids: string[]): Promise<Map<string, { names: string[]; createdAt: string }>> {
  if (ids.length === 0) return new Map();
  const format = "{{json .RepoTags}}|{{json .Created}}|{{json .Metadata.LastTagTime}}|{{.Id}}";
  const output = await docker(["image", "inspect", "--format", format, ...ids]).catch((err: { stdout?: string }) => err.stdout ?? "");
  return new Map(
    lines(output).map((line) => {
      const [tags, created, tagged, id] = line.split("|");
      // Un build qui reprend tout du cache garde son ancienne date de création :
      // la dernière étiquette posée dit quand l'image a vraiment servi.
      const dates = [created, tagged].map((d) => Date.parse(JSON.parse(d) as string)).filter((t) => t > 0);
      return [id, { names: (JSON.parse(tags) as string[] | null) ?? [], createdAt: new Date(dates.length > 0 ? Math.max(...dates) : 0).toISOString() }];
    }),
  );
}

// L'un après l'autre : selon sa version, Docker refuse deux calculs simultanés.
async function diskUsageOfDocker(): Promise<{ df: Df; totals: Map<string, number> }> {
  const df = JSON.parse(await docker(["system", "df", "-v", "--format", "{{json .}}"])) as Df;
  const summary = lines(await docker(["system", "df", "--format", "{{json .}}"])).map((l) => JSON.parse(l) as DfSummary);
  return { df, totals: new Map(summary.map((s) => [s.Type, parseSize(s.Size)])) };
}

let running: Promise<StorageReport> | null = null;

// Quelques secondes de calcul : deux pages ouvertes se partagent le résultat.
export function storageReport(): Promise<StorageReport> {
  running ??= buildReport().finally(() => (running = null));
  return running;
}

async function buildReport(): Promise<StorageReport> {
  const [{ df, totals }, containers, needs, volumeLabels, disks] = await Promise.all([
    diskUsageOfDocker(),
    listContainers(),
    projectNeeds(),
    docker(["volume", "ls", "--format", '{{.Name}}\t{{.Label "com.docker.compose.project"}}']),
    listDisks(),
  ]);

  const usedImages = new Map(needs.images);
  for (const c of containers) if (!usedImages.has(c.imageId)) usedImages.set(c.imageId, `conteneur ${c.name}`);
  const rows = df.Images ?? [];
  const details = await imageDetails(rows.map((r) => r.ID));
  const images: StorageImage[] = rows
    // Absente : supprimée entre les deux lectures.
    .filter((row) => details.has(row.ID))
    .map((row) => ({
      id: row.ID,
      ...details.get(row.ID)!,
      uniqueBytes: parseSize(row.UniqueSize),
      totalBytes: parseSize(row.Size),
      usedBy: usedImages.get(row.ID) ?? null,
    }))
    .sort((a, b) => b.uniqueBytes - a.uniqueBytes);

  const containerSizes = new Map((df.Containers ?? []).map((c) => [c.ID, parseSize(c.Size)]));
  const stopped: StorageContainer[] = containers
    .filter((c) => !c.running && !needs.dirs.has(c.workingDir))
    .map((c) => ({ id: c.id, name: c.name, image: c.image, status: "arrêté", sizeBytes: containerSizes.get(c.id) ?? 0, createdAt: c.createdAt }));

  const mounted = new Set(containers.flatMap((c) => c.mounts.filter((m) => m.Type === "volume").map((m) => m.Name)));
  const composeProjects = new Map(lines(volumeLabels).map((line) => line.split("\t") as [string, string]));
  const volumes: StorageVolume[] = (df.Volumes ?? [])
    .filter((v) => !mounted.has(v.Name) && !needs.volumes.has(v.Name))
    .map((v) => ({
      name: v.Name,
      anonymous: /^[0-9a-f]{64}$/.test(v.Name),
      composeProject: composeProjects.get(v.Name) || null,
      sizeBytes: parseSize(v.Size),
    }))
    .sort((a, b) => b.sizeBytes - a.sizeBytes);

  // Une couche partagée avec une image ne rend rien si on retire le cache.
  const reclaimable = (df.BuildCache ?? []).filter((c) => String(c.InUse) === "false" && String(c.Shared) === "false");
  return {
    disks,
    usage: {
      images: totals.get("Images") ?? 0,
      containers: totals.get("Containers") ?? 0,
      volumes: totals.get("Local Volumes") ?? 0,
      buildCache: totals.get("Build Cache") ?? 0,
    },
    images,
    containers: stopped,
    volumes,
    buildCacheReclaimable: reclaimable.reduce((total, c) => total + parseSize(c.Size), 0),
    blocked:
      needs.unreadable.length > 0
        ? `Le docker-compose.yml de ${needs.unreadable.join(", ")} est refusé par Docker : impossible de savoir quels volumes et images il utilise. Corrigez-le d'abord.`
        : null,
    settings: storageSettings(),
    lastCleanup: lastCleanup(),
  };
}
