import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseEnv } from "node:util";
import { eq, or } from "drizzle-orm";
import type { CatalogId, CatalogResult, InstallCatalogInput } from "@containerpanel/shared";
import { db } from "../db/client.js";
import { projects } from "../db/schema.js";
import { type ComposeService, addService, composeConfigJson, composeFileExists, execDocker, readComposeDocs } from "./compose.js";
import { isTracked } from "./git.js";
import { excludeFromGit } from "./gitExclude.js";
import { resolveProjectDir } from "./paths.js";
import { allocatePort } from "./ports.js";
import { composeError } from "./validate.js";

type Project = typeof projects.$inferSelect;

// Demande impossible à satisfaire telle quelle ; le message explique quoi changer.
export class CatalogError extends Error {}

// Hexadécimal : rien à échapper dans une URL, un .env ou une ligne de commande.
const password = () => randomBytes(24).toString("hex");

interface Template {
  image: (version: string) => string;
  // Suffixe de variable -> valeur initiale.
  variables: (url: { host: string }) => Record<string, string>;
  // Variable d'adresse complète, construite avec les valeurs du .env.
  url?: (v: Record<string, string>, host: string) => string;
  // `v("PASSWORD")` -> `${DB_PASSWORD}`, interpolé par Compose depuis le .env.
  service: (v: (suffix: string) => string) => Pick<ComposeService, "environment" | "command" | "healthcheck">;
  dataPath: (version: string) => string;
  ports: { label: string; inside: number; path?: string }[];
}

const healthcheck = (command: string, startPeriod = "60s"): ComposeService["healthcheck"] => ({
  test: ["CMD-SHELL", command],
  interval: "10s",
  timeout: "5s",
  retries: 5,
  start_period: startPeriod,
});

// `$$` : pour Compose, un dollar destiné au shell du conteneur. Les bases sont
// interrogées par TCP : pendant l'initialisation, un serveur temporaire répond
// déjà sur la socket.
const TEMPLATES: Record<CatalogId, Template> = {
  postgres: {
    image: (version) => `postgres:${version}-alpine`,
    variables: () => ({ USER: "app", PASSWORD: password(), DATABASE: "app" }),
    url: (v, host) => `postgresql://${v.USER}:${v.PASSWORD}@${host}:5432/${v.DATABASE}`,
    service: (v) => ({
      environment: [`POSTGRES_USER=${v("USER")}`, `POSTGRES_PASSWORD=${v("PASSWORD")}`, `POSTGRES_DB=${v("DATABASE")}`],
      healthcheck: healthcheck('pg_isready -q -h 127.0.0.1 -U "$$POSTGRES_USER" -d "$$POSTGRES_DB"'),
    }),
    // Depuis la version 18, l'image range ses données dans un sous-dossier par version.
    dataPath: (version) => (Number(version) >= 18 ? "/var/lib/postgresql" : "/var/lib/postgresql/data"),
    ports: [{ label: "PostgreSQL", inside: 5432 }],
  },
  mysql: {
    image: (version) => `mysql:${version}`,
    variables: () => ({ USER: "app", PASSWORD: password(), DATABASE: "app", ROOT_PASSWORD: password() }),
    url: (v, host) => `mysql://${v.USER}:${v.PASSWORD}@${host}:3306/${v.DATABASE}`,
    service: (v) => ({
      environment: [
        `MYSQL_USER=${v("USER")}`,
        `MYSQL_PASSWORD=${v("PASSWORD")}`,
        `MYSQL_DATABASE=${v("DATABASE")}`,
        `MYSQL_ROOT_PASSWORD=${v("ROOT_PASSWORD")}`,
      ],
      healthcheck: healthcheck('MYSQL_PWD="$$MYSQL_PASSWORD" mysqladmin ping --silent -h 127.0.0.1 -u "$$MYSQL_USER"', "120s"),
    }),
    dataPath: () => "/var/lib/mysql",
    ports: [{ label: "MySQL", inside: 3306 }],
  },
  redis: {
    image: (version) => `redis:${version}-alpine`,
    variables: () => ({ PASSWORD: password() }),
    url: (v, host) => `redis://:${v.PASSWORD}@${host}:6379`,
    service: (v) => ({
      command: ["redis-server", "--appendonly", "yes", "--requirepass", v("PASSWORD")],
      environment: [`REDISCLI_AUTH=${v("PASSWORD")}`],
      healthcheck: healthcheck("redis-cli ping | grep -q PONG"),
    }),
    dataPath: () => "/data",
    ports: [{ label: "Redis", inside: 6379 }],
  },
  s3: {
    image: (version) => `rustfs/rustfs:${version}`,
    variables: ({ host }) => ({ ACCESS_KEY: randomBytes(10).toString("hex"), SECRET_KEY: password(), ENDPOINT: `http://${host}:9000` }),
    service: (v) => ({
      environment: [`RUSTFS_ACCESS_KEY=${v("ACCESS_KEY")}`, `RUSTFS_SECRET_KEY=${v("SECRET_KEY")}`],
      healthcheck: healthcheck("curl -fsS http://127.0.0.1:9000/health"),
    }),
    dataPath: () => "/data",
    ports: [
      { label: "API S3", inside: 9000 },
      { label: "Console", inside: 9001, path: "/rustfs/console/" },
    ],
  },
};

// Sur le réseau partagé, un service répond à son nom dans tout le regroupement :
// deux services du même nom recevraient chacun une partie des connexions.
async function nameTakenOnNetwork(project: Project, name: string, network: string): Promise<string | null> {
  const groupId = project.parentId ?? project.id;
  const group = db.select().from(projects).where(or(eq(projects.id, groupId), eq(projects.parentId, groupId))).all();
  for (const other of group) {
    if (other.id === project.id) continue;
    const networks = readComposeDocs(resolveProjectDir(other)).flatMap((doc) => {
      const declared = doc.services[name]?.networks;
      return Array.isArray(declared) ? declared : Object.keys(declared ?? {});
    });
    if (networks.includes(network)) return other.name;
  }
  return null;
}

async function volumeExists(name: string): Promise<boolean> {
  return execDocker(["volume", "inspect", name]).then(
    () => true,
    () => false,
  );
}

export async function installCatalogService(project: Project, input: InstallCatalogInput, sharedNetwork: string | null): Promise<CatalogResult> {
  const { template: id, name, version, publish } = input;
  const template = TEMPLATES[id];
  const dir = resolveProjectDir(project);
  const network = input.shareNetwork ? sharedNetwork : null;
  if (input.shareNetwork && !network) throw new CatalogError("Le réseau partagé du regroupement n'existe pas.");

  const config = await composeConfigJson(dir);
  if (!config && composeFileExists(dir)) {
    throw new CatalogError("Le docker-compose.yml actuel du projet est refusé par Docker : corrigez-le d'abord (onglet Settings > Vérifier).");
  }
  if (await isTracked(dir, ".env")) throw new CatalogError("Le .env de ce projet est suivi par git : le modifier ici bloquerait les mises à jour du dépôt.");
  if (config?.services[name] || readComposeDocs(dir).some((doc) => doc.services[name])) {
    throw new CatalogError(`Un service « ${name} » existe déjà dans ce projet.`);
  }
  const conflict = network && (await nameTakenOnNetwork(project, name, network));
  if (conflict) throw new CatalogError(`Le projet « ${conflict} » a déjà un service « ${name} » sur le réseau partagé : choisissez un autre nom.`);

  // --- Variables du .env ---
  const envPath = join(dir, ".env");
  const envBefore = existsSync(envPath) ? readFileSync(envPath, "utf-8") : null;
  const existing = parseEnv(envBefore ?? "") as Record<string, string>;
  const prefix = `${name.toUpperCase().replace(/-/g, "_")}_`;
  const defaults = template.variables({ host: name });
  const missing = Object.keys(defaults).filter((suffix) => !existing[prefix + suffix]);
  const reused = missing.length < Object.keys(defaults).length;
  const volume = `${name}-data`;
  const volumeName = `${config?.name ?? `cp-${project.slug}`}_${volume}`;
  if (missing.length > 0 && (await volumeExists(volumeName))) {
    throw new CatalogError(
      `Le volume ${volumeName} contient déjà des données, mais leurs identifiants ne sont plus (tous) dans le .env (${missing.map((s) => prefix + s).join(", ")}). Choisissez un autre nom, ou supprimez ce volume.`,
    );
  }
  const values = Object.fromEntries(Object.entries(defaults).map(([suffix, value]) => [suffix, existing[prefix + suffix] || value]));
  const added = missing.map((suffix) => [prefix + suffix, values[suffix]]);
  const url = template.url?.(values, name);
  if (url && !existing[`${prefix}URL`]) added.push([`${prefix}URL`, url]);

  // --- docker-compose ---
  const reserved = new Set<number>();
  const ports: CatalogResult["ports"] = [];
  for (const { label, inside, path = "" } of template.ports) {
    const published = publish ? await allocatePort(reserved) : null;
    if (published) reserved.add(published);
    ports.push({ label, inside, published, path });
  }
  const containerName = `cp-${project.slug}-${name}`;
  const service: ComposeService = {
    image: template.image(version),
    container_name: containerName,
    restart: "unless-stopped",
    ...template.service((suffix) => `\${${prefix}${suffix}}`),
    volumes: [`${volume}:${template.dataPath(version)}`],
    ...(publish && { ports: ports.map((p) => `127.0.0.1:${p.published}:${p.inside}`) }),
    ...(network && { networks: ["default", network] }),
  };

  let file: string;
  if (added.length > 0) {
    const separator = envBefore && !envBefore.endsWith("\n") ? "\n" : "";
    const lines = added.map(([key, value]) => `${key}=${value}`);
    // 0600 : ne s'applique qu'à un fichier neuf.
    writeFileSync(envPath, `${envBefore ?? ""}${separator}${envBefore ? "\n" : ""}# Service ${name}\n${lines.join("\n")}\n`, { mode: 0o600 });
    excludeFromGit(dir, ".env");
  }
  try {
    file = await addService(project, dir, name, service, {
      volumes: { [volume]: {} },
      ...(network && { networks: { [network]: { external: true } } }),
    });
  } catch (err) {
    if (envBefore !== null) writeFileSync(envPath, envBefore);
    throw new CatalogError(composeError((err as { stderr?: string }).stderr ?? (err as Error).message));
  }

  // À partir d'ici on ne défait plus rien : le volume a pu être initialisé avec
  // ces mots de passe.
  let startError: string | null = null;
  try {
    await execDocker(["compose", "up", "-d", "--no-deps", name], { cwd: dir });
  } catch (err) {
    startError = composeError((err as { stderr?: string }).stderr ?? (err as Error).message);
  }

  const current = parseEnv(existsSync(envPath) ? readFileSync(envPath, "utf-8") : "") as Record<string, string>;
  const names = [...Object.keys(defaults), ...(url ? ["URL"] : [])].map((suffix) => prefix + suffix);
  return {
    service: name,
    file,
    variables: names.map((key) => ({ name: key, value: current[key] ?? "" })),
    reused,
    host: name,
    sharedHost: network ? containerName : null,
    ports,
    startError,
  };
}
