import { execFile } from "node:child_process";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { parse as parseYaml, stringify as stringifyYaml } from "yaml";
import { type ServiceHealth, serviceHealthSchema } from "@containerpanel/shared";
import { dockerEnv } from "./dockerEnv.js";
import { isTracked } from "./git.js";
import { excludeFromGit } from "./gitExclude.js";

const execFileAsync = promisify(execFile);

export function execDocker(args: string[], options?: { cwd?: string; maxBuffer?: number; timeout?: number }) {
  return execFileAsync("docker", args, { ...options, env: dockerEnv });
}

// La ligne utile d'un échec de docker : la dernière qui nomme une erreur, sans la
// progression d'un téléchargement ni les adresses signées du registre.
export function dockerError(err: unknown): string {
  const lines = ((err as { stderr?: string }).stderr?.trim() || (err as Error).message).split("\n").filter((l) => l.trim());
  const line = [...lines].reverse().find((l) => /^(?:docker:|error)|failed/i.test(l)) ?? lines[0] ?? "erreur inconnue";
  return line.replace(/"?https?:\/\/\S+/g, "…").slice(0, 300);
}

export interface ComposeService {
  image: string;
  container_name: string;
  working_dir?: string;
  volumes?: string[];
  environment?: string[];
  command?: string | string[];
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

// Chargé automatiquement par Compose en plus de docker-compose.yml. Le panel y
// met les services qu'il ajoute à un projet dont le docker-compose.yml est suivi
// par git : modifier celui-ci bloquerait toute mise à jour du dépôt.
export const OVERRIDE_FILE = "docker-compose.override.yml";

export function readOverrideRaw(projectDir: string): string {
  const path = join(projectDir, OVERRIDE_FILE);
  return existsSync(path) ? readFileSync(path, "utf-8") : "";
}

const readOverrideDoc = (projectDir: string): ComposeDoc | null => parseYaml(readOverrideRaw(projectDir)) as ComposeDoc | null;

// Les deux fichiers, sans les fusionner : pour savoir ce qui est déclaré (noms,
// ports), pas pour connaître la définition finale d'un service.
export function readComposeDocs(projectDir: string): ComposeDoc[] {
  return [readComposeDoc(projectDir), readOverrideDoc(projectDir)].filter((doc) => doc !== null).map((doc) => ({ ...doc, services: doc.services ?? {} }));
}

type Extras = Pick<ComposeDoc, "networks" | "volumes">;

// Ajoute un service au projet et renvoie le nom du fichier modifié. Vérifié par
// Compose une fois en place ; les fichiers d'origine sont remis s'il refuse.
export async function addService(project: { slug: string }, dir: string, name: string, service: ComposeService, extras: Extras = {}): Promise<string> {
  const useOverride = composeFileExists(dir) && (await isTracked(dir, "docker-compose.yml"));
  const file = useOverride ? OVERRIDE_FILE : "docker-compose.yml";
  if (useOverride && (await isTracked(dir, OVERRIDE_FILE))) {
    throw new Error(`docker-compose.yml et ${OVERRIDE_FILE} viennent du dépôt Git : ajoutez ce service dans le dépôt.`);
  }
  const path = join(dir, file);
  const previous = existsSync(path) ? readFileSync(path, "utf-8") : null;
  const doc = (useOverride ? readOverrideDoc(dir) : readComposeDoc(dir)) ?? { services: {} };
  doc.services = { ...doc.services, [name]: service };
  for (const key of ["networks", "volumes"] as const) if (extras[key]) doc[key] = { ...doc[key], ...extras[key] } as never;

  if (useOverride) {
    excludeFromGit(dir, OVERRIDE_FILE);
    writeFileSync(path, stringifyYaml(doc));
  } else {
    writeComposeDoc(dir, doc, `cp-${project.slug}`);
  }
  try {
    const { stdout } = await execDocker(["compose", "config", "--format", "json"], { cwd: dir });
    if (!(JSON.parse(stdout) as ComposeConfigJson).services[name]) throw new Error(`${file} n'est pas pris en compte (variable COMPOSE_FILE dans le .env ?).`);
  } catch (err) {
    if (previous === null) rmSync(path, { force: true });
    else writeFileSync(path, previous);
    throw err;
  }
  return file;
}

// Retire la définition d'un service, dans le fichier où elle se trouve.
export function removeServiceDefinition(project: { slug: string }, dir: string, name: string): void {
  const override = readOverrideDoc(dir);
  if (override?.services?.[name]) {
    delete override.services[name];
    // Ses volumes restent déclarés : les données sont gardées, et supprimées avec le projet.
    if (Object.keys(override.services).length === 0 && !override.volumes) rmSync(join(dir, OVERRIDE_FILE));
    else writeFileSync(join(dir, OVERRIDE_FILE), stringifyYaml(override));
  }
  const doc = readComposeDoc(dir);
  if (!doc.services?.[name]) return;
  delete doc.services[name];
  writeComposeDoc(dir, doc, `cp-${project.slug}`);
}

export function writeComposeDoc(projectDir: string, doc: ComposeDoc, projectName?: string): void {
  const withName = projectName ? { name: projectName, ...doc } : doc;
  writeFileSync(composePath(projectDir), stringifyYaml(withName));
}

export function readComposeFileRaw(projectDir: string): string {
  return composeFileExists(projectDir) ? readFileSync(composePath(projectDir), "utf-8") : "";
}

// Écrit le YAML brut tel quel (édition manuelle depuis Settings). Déjà vérifié
// à part (validate.ts), puis revalidé une fois en place, avec les vrais fichiers
// du projet : en cas d'échec l'ancien contenu est remis.
export async function writeComposeFileRaw(projectDir: string, content: string): Promise<void> {
  const previous = composeFileExists(projectDir) ? readComposeFileRaw(projectDir) : null;
  writeFileSync(composePath(projectDir), content);
  try {
    await execDocker(["compose", "config", "--quiet"], { cwd: projectDir });
  } catch (err) {
    if (previous === null) rmSync(composePath(projectDir), { force: true });
    else writeFileSync(composePath(projectDir), previous);
    throw err;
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
