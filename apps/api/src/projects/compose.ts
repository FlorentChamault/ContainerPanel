import { execFile } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { parse as parseYaml, stringify as stringifyYaml } from "yaml";
import { type ServiceHealth, serviceHealthSchema } from "@containerpanel/shared";
import { dockerEnv } from "./dockerEnv.js";

const execFileAsync = promisify(execFile);

function execDocker(args: string[], options?: { cwd?: string }) {
  return execFileAsync("docker", args, { ...options, env: dockerEnv });
}

export interface ComposeService {
  image: string;
  container_name: string;
  working_dir?: string;
  volumes?: string[];
  environment?: string[];
  command?: string;
  ports?: string[];
  restart?: string;
  healthcheck?: { test: string[]; interval?: string; timeout?: string; retries?: number; start_period?: string };
  networks?: string[];
  depends_on?: string[];
}

export interface ComposeDoc {
  name?: string;
  services: Record<string, ComposeService>;
  networks?: Record<string, { external: true }>;
  volumes?: Record<string, Record<string, never>>;
}

function composePath(projectDir: string): string {
  return join(projectDir, "docker-compose.yml");
}

export function composeFileExists(projectDir: string): boolean {
  return existsSync(composePath(projectDir));
}

export function readComposeDoc(projectDir: string): ComposeDoc {
  if (!composeFileExists(projectDir)) {
    return { services: {} };
  }
  const doc = parseYaml(readFileSync(composePath(projectDir), "utf-8")) as ComposeDoc | null;
  return doc ?? { services: {} };
}

export function writeComposeDoc(projectDir: string, doc: ComposeDoc, projectName?: string): void {
  const withName = projectName ? { name: projectName, ...doc } : doc;
  writeFileSync(composePath(projectDir), stringifyYaml(withName));
}

export function readComposeFileRaw(projectDir: string): string {
  return composeFileExists(projectDir) ? readFileSync(composePath(projectDir), "utf-8") : "";
}

// Écrit le YAML brut tel quel (édition manuelle depuis Settings) après
// validation via `docker compose config` — restaure l'ancien contenu et lève
// si le nouveau YAML est invalide, pour ne jamais laisser un compose cassé
// sur disque.
export async function writeComposeFileRaw(projectDir: string, content: string): Promise<void> {
  const previous = readComposeFileRaw(projectDir);
  writeFileSync(composePath(projectDir), content);
  try {
    await execDocker(["compose", "config", "--quiet"], { cwd: projectDir });
  } catch (err) {
    if (previous) writeFileSync(composePath(projectDir), previous);
    else writeFileSync(composePath(projectDir), "");
    throw new Error(`docker-compose.yml invalide : ${(err as Error).message}`);
  }
}

interface ComposeConfigPort {
  host_ip?: string;
  target: number;
  published?: string;
  protocol: string;
}

export interface ComposeConfigService {
  image?: string;
  ports?: ComposeConfigPort[];
  healthcheck?: { test?: string[]; disable?: boolean };
  volumes?: { type: string; source?: string; target: string; read_only?: boolean }[];
  depends_on?: Record<string, unknown>;
  network_mode?: string;
}

export interface ComposeConfigJson {
  name?: string;
  services: Record<string, ComposeConfigService>;
  volumes?: Record<string, { name?: string; driver?: string; external?: boolean }>;
}

export async function composeConfigJson(projectDir: string): Promise<ComposeConfigJson | null> {
  if (!composeFileExists(projectDir)) return null;
  try {
    const { stdout } = await execDocker(["compose", "config", "--format", "json"], { cwd: projectDir });
    return JSON.parse(stdout) as ComposeConfigJson;
  } catch {
    return null;
  }
}

interface ComposePsEntry {
  Service: string;
  State: string;
  Status: string;
  // "" sans healthcheck.
  Health: string;
  Labels: string;
}

async function composePsJson(projectDir: string): Promise<ComposePsEntry[]> {
  if (!composeFileExists(projectDir)) return [];
  try {
    const { stdout } = await execDocker(["compose", "ps", "-a", "--format", "json"], { cwd: projectDir });
    return stdout
      .split("\n")
      .filter((line) => line.trim())
      .map((line) => JSON.parse(line) as ComposePsEntry)
      // `docker compose run` : conteneurs temporaires (remplacement sans coupure,
      // commande ponctuelle), qui ne disent rien de l'état du service lui-même.
      .filter((entry) => !entry.Labels?.includes("com.docker.compose.oneoff=True"));
  } catch {
    return [];
  }
}

export interface ServiceSummary {
  name: string;
  image: string;
  status: "running" | "exited" | "not_created";
  health: ServiceHealth | null;
  port: number | null;
  definition: ComposeConfigService;
}

const HEALTH_VALUES: readonly string[] = serviceHealthSchema.options;

export async function listServices(projectDir: string): Promise<ServiceSummary[]> {
  const [config, ps] = await Promise.all([composeConfigJson(projectDir), composePsJson(projectDir)]);
  if (!config) return [];

  const psByService = new Map(ps.map((entry) => [entry.Service, entry]));

  return Object.entries(config.services).map(([name, def]) => {
    const psEntry = psByService.get(name);
    const port = def.ports?.[0]?.published ? Number(def.ports[0].published) : null;
    return {
      name,
      image: def.image ?? "?",
      status: !psEntry ? "not_created" : psEntry.State === "running" ? "running" : "exited",
      health: psEntry?.State === "running" && HEALTH_VALUES.includes(psEntry.Health) ? (psEntry.Health as ServiceHealth) : null,
      port,
      definition: def,
    };
  });
}

export interface VolumeSummary {
  key: string;
  name: string;
  exists: boolean;
  mountpoint: string | null;
}

export async function listProjectVolumes(projectDir: string): Promise<VolumeSummary[]> {
  const config = await composeConfigJson(projectDir);
  const entries = Object.entries(config?.volumes ?? {});
  if (entries.length === 0) return [];

  const resolvedName = (key: string, v: { name?: string }) => v.name ?? `${config!.name}_${key}`;
  const names = entries.map(([key, v]) => resolvedName(key, v));

  const inspected: Record<string, { Mountpoint: string }> = {};
  try {
    const { stdout } = await execDocker(["volume", "inspect", ...names]);
    for (const v of JSON.parse(stdout) as Array<{ Name: string; Mountpoint: string }>) inspected[v.Name] = v;
  } catch {
    // `docker volume inspect` échoue globalement dès qu'un seul nom est
    // introuvable (volume jamais créé) — on retente un par un pour ne pas
    // perdre les infos des volumes qui existent réellement.
    for (const name of names) {
      try {
        const { stdout } = await execDocker(["volume", "inspect", name]);
        const [v] = JSON.parse(stdout) as Array<{ Name: string; Mountpoint: string }>;
        inspected[v.Name] = v;
      } catch {
        // volume pas encore créé — laissé absent de `inspected`
      }
    }
  }

  return entries.map(([key, v]) => {
    const name = resolvedName(key, v);
    const info = inspected[name];
    return { key, name, exists: Boolean(info), mountpoint: info?.Mountpoint ?? null };
  });
}

export interface ProjectImageSummary {
  service: string;
  image: string;
  id: string | null;
  sizeBytes: number | null;
  pulled: boolean;
}

export async function listProjectImages(projectDir: string): Promise<ProjectImageSummary[]> {
  const config = await composeConfigJson(projectDir);
  if (!config) return [];

  const results: ProjectImageSummary[] = [];
  for (const [service, def] of Object.entries(config.services)) {
    if (!def.image) {
      results.push({ service, image: "?", id: null, sizeBytes: null, pulled: false });
      continue;
    }
    try {
      const { stdout } = await execDocker(["image", "inspect", def.image, "--format", "{{.Id}}|{{.Size}}"]);
      const [id, sizeBytes] = stdout.trim().split("|");
      results.push({ service, image: def.image, id: id.replace("sha256:", "").slice(0, 12), sizeBytes: Number(sizeBytes), pulled: true });
    } catch {
      results.push({ service, image: def.image, id: null, sizeBytes: null, pulled: false });
    }
  }
  return results;
}

// Retire uniquement les images "dangling" (non taggées, superseded par un
// rebuild) rattachées à ce projet via le label com.docker.compose.project —
// jamais les images encore taggées/référencées, même celles d'un autre
// projet (le filtre garantit la portée).
export async function pruneProjectImages(composeProjectName: string): Promise<string> {
  const { stdout } = await execDocker([
    "image",
    "prune",
    "-f",
    "--filter",
    `label=com.docker.compose.project=${composeProjectName}`,
  ]);
  return stdout.trim();
}

export async function getServicePort(projectDir: string, serviceName: string): Promise<number | null> {
  const config = await composeConfigJson(projectDir);
  const published = config?.services[serviceName]?.ports?.[0]?.published;
  return published ? Number(published) : null;
}

export async function serviceUp(projectDir: string, serviceName: string): Promise<void> {
  await execDocker(["compose", "up", "-d", serviceName], { cwd: projectDir });
}

export async function serviceStop(projectDir: string, serviceName: string): Promise<void> {
  await execDocker(["compose", "stop", serviceName], { cwd: projectDir });
}

export async function serviceRestart(projectDir: string, serviceName: string): Promise<void> {
  await execDocker(["compose", "restart", serviceName], { cwd: projectDir });
}

// Reconstruit l'image (sans cache) puis recrée le conteneur — pour prendre
// en compte un changement de code/Dockerfile sans passer par un nouveau
// `docker compose up` complet.
export async function serviceRebuild(projectDir: string, serviceName: string): Promise<void> {
  await execDocker(["compose", "build", "--no-cache", serviceName], { cwd: projectDir });
  await execDocker(["compose", "up", "-d", serviceName], { cwd: projectDir });
}

export async function serviceRemove(projectDir: string, serviceName: string): Promise<void> {
  await execDocker(["compose", "rm", "-s", "-f", serviceName], { cwd: projectDir });
}

export async function serviceLogs(projectDir: string, serviceName: string, tail = 200): Promise<string> {
  const { stdout, stderr } = await execDocker(
    ["compose", "logs", "--tail", String(tail), serviceName],
    { cwd: projectDir },
  );
  return stdout + stderr;
}

export async function serviceContainerId(projectDir: string, serviceName: string): Promise<string | null> {
  const { stdout } = await execDocker(["compose", "ps", "-q", serviceName], { cwd: projectDir });
  const id = stdout.trim();
  return id || null;
}

export async function composeUpAll(projectDir: string): Promise<void> {
  await execDocker(["compose", "up", "-d"], { cwd: projectDir });
}

export async function composeRestartAll(projectDir: string): Promise<void> {
  await execDocker(["compose", "restart"], { cwd: projectDir });
}

export async function composeRebuildAll(projectDir: string): Promise<void> {
  await execDocker(["compose", "build", "--no-cache"], { cwd: projectDir });
  await execDocker(["compose", "up", "-d"], { cwd: projectDir });
}

// Arrête et retire les conteneurs + réseau du projet — garde images et volumes.
export async function composeDownAll(projectDir: string): Promise<void> {
  if (!composeFileExists(projectDir)) return;
  await execDocker(["compose", "down"], { cwd: projectDir });
}

// Nettoyage complet : conteneurs + réseau + toutes les images utilisées +
// tous les volumes — destructif, perd les données stockées dans les volumes.
export async function composeFlushAll(projectDir: string): Promise<void> {
  if (!composeFileExists(projectDir)) return;
  await execDocker(["compose", "down", "--rmi", "all", "--volumes"], { cwd: projectDir });
}
