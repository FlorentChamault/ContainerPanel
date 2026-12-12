import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { connect } from "node:net";
import { promisify } from "node:util";
import { and, eq } from "drizzle-orm";
import type { Service } from "@containerpanel/shared";
import { isRestoring } from "../backups/jobs.js";
import { config } from "../config.js";
import { db } from "../db/client.js";
import { projects, serviceSettings } from "../db/schema.js";
import { logEvent } from "../metrics/alerts.js";
import { activeRequests } from "../proxy/caddy.js";
import { readProjectCaddyfile } from "../proxy/projectCaddyfile.js";
import { redirectPorts } from "../proxy/sync.js";
import { type ComposeConfigService, type ServiceSummary, listServices } from "./compose.js";
import { clearDeployment, finishDeployment, getDeployment, isDeploying, isReplacing, setDeployment } from "./deploymentState.js";
import { dockerEnv } from "./dockerEnv.js";
import { resolveProjectDir } from "./paths.js";
import { allocatePort } from "./ports.js";

// Remplacement sans coupure d'un service publié par Caddy.
//
// Le compose d'un projet impose un port fixe et souvent un nom de conteneur fixe :
// impossible d'y faire tourner deux versions. On passe donc par un conteneur
// temporaire (`docker compose run`, même définition, autre port) :
//   1. il démarre à côté de l'ancien, on attend qu'il soit healthy ;
//   2. Caddy lui envoie le trafic, l'ancien finit ses requêtes ;
//   3. le conteneur normal est recréé sur son port, on attend qu'il soit healthy ;
//   4. Caddy revient au port normal, le temporaire finit ses requêtes et disparaît.
// Aucun fichier du projet n'est modifié. Si la nouvelle version n'est pas saine à
// l'étape 1, l'ancienne n'a jamais cessé de servir.

const execFileAsync = promisify(execFile);

type Project = typeof projects.$inferSelect;
interface Log {
  info: (msg: string) => void;
  warn: (obj: unknown, msg: string) => void;
}

const LABEL = "containerpanel.rollover";
const DRAIN_TIMEOUT_MS = 30_000;

export class DeploymentRequestError extends Error {}

async function docker(args: string[], cwd?: string): Promise<string> {
  try {
    const { stdout } = await execFileAsync("docker", args, { env: dockerEnv, cwd, maxBuffer: 64 * 1024 * 1024 });
    return stdout.trim();
  } catch (err) {
    const { stderr, message } = err as { stderr?: string; message: string };
    throw new Error((stderr?.trim() || message).split("\n").slice(-5).join("\n").slice(0, 800));
  }
}

// --- Description des services --------------------------------------------------

// Texte des Caddyfile sans commentaires, pour savoir si Caddy route vers un port.
// Simple indication pour l'UI : redirectPorts() vérifie sur la config réelle.
function caddyText(projectDir: string): string {
  const main = existsSync(config.caddyfilePath) ? readFileSync(config.caddyfilePath, "utf-8") : "";
  return `${main}\n${readProjectCaddyfile(projectDir)}`.replace(/(^|\s)#.*$/gm, "");
}

function publishedPorts(def: ComposeConfigService): { host: number; target: number }[] {
  return (def.ports ?? [])
    .filter((p) => p.published && p.protocol !== "udp")
    .map((p) => ({ host: Number(p.published), target: p.target }));
}

const isRouted = (caddy: string, port: number) =>
  new RegExp(`(?:127\\.0\\.0\\.1|localhost|\\[::1\\]):${port}(?!\\d)`).test(caddy);

function blocker(service: ServiceSummary, caddy: string): string | null {
  const { healthcheck, network_mode } = service.definition;
  const declared = !!healthcheck && !healthcheck.disable && healthcheck.test?.[0] !== "NONE";
  // Un HEALTHCHECK posé par l'image n'apparaît que sur un conteneur qui tourne.
  if (!declared && service.health === null) return "Ce service n'a pas de healthcheck.";
  if (network_mode === "host") return "Ce service utilise directement le réseau du serveur (network_mode: host).";
  if (!publishedPorts(service.definition).some((p) => isRouted(caddy, p.host))) return "Caddy n'envoie pas de trafic à ce service.";
  return null;
}

function enabledServices(projectId: string): Set<string> {
  const rows = db
    .select()
    .from(serviceSettings)
    .where(and(eq(serviceSettings.projectId, projectId), eq(serviceSettings.zeroDowntime, true)))
    .all();
  return new Set(rows.map((r) => r.serviceName));
}

export async function describeServices(project: Project): Promise<Service[]> {
  const dir = resolveProjectDir(project);
  const services = await listServices(dir);
  const caddy = caddyText(dir);
  const enabled = enabledServices(project.id);
  return services.map((s) => ({
    name: s.name,
    image: s.image,
    status: s.status,
    health: s.health,
    port: s.port,
    zeroDowntime: {
      enabled: enabled.has(s.name),
      blocker: blocker(s, caddy),
      sharedWritable: (s.definition.volumes ?? []).filter((v) => v.type !== "tmpfs" && !v.read_only).map((v) => v.target),
    },
    deployment: getDeployment(project.id, s.name),
  }));
}

export async function setZeroDowntime(project: Project, service: string, enabled: boolean): Promise<void> {
  const current = (await describeServices(project)).find((s) => s.name === service);
  if (!current) throw new DeploymentRequestError(`Service "${service}" introuvable.`);
  if (enabled && current.zeroDowntime.blocker) throw new DeploymentRequestError(current.zeroDowntime.blocker);
  db.insert(serviceSettings)
    .values({ projectId: project.id, serviceName: service, zeroDowntime: enabled })
    .onConflictDoUpdate({ target: [serviceSettings.projectId, serviceSettings.serviceName], set: { zeroDowntime: enabled } })
    .run();
}

// Services à remplacer sans coupure : activés, possibles, et qui tournent (un
// service arrêté n'a pas de trafic à préserver).
async function rolloverServices(project: Project): Promise<string[]> {
  return (await describeServices(project))
    .filter((s) => s.zeroDowntime.enabled && !s.zeroDowntime.blocker && s.status === "running")
    .map((s) => s.name);
}

export async function usesRollover(project: Project, service: string): Promise<boolean> {
  return (await rolloverServices(project)).includes(service);
}

// Pour tout le projet : `up` d'un service remet aussi d'aplomb ses dépendances.
// Un service dont dépend un service au remplacement classique serait donc recréé
// avec lui de toute façon : il passe par le classique.
export async function stackRollover(project: Project): Promise<{ rollover: string[]; classic: string[] }> {
  const [candidates, services] = await Promise.all([rolloverServices(project), listServices(resolveProjectDir(project))]);
  const definitions = new Map(services.map((s) => [s.name, s.definition]));
  const touched = new Set<string>();
  const visit = (name: string) => {
    if (touched.has(name)) return;
    touched.add(name);
    for (const dependency of Object.keys(definitions.get(name)?.depends_on ?? {})) visit(dependency);
  };
  for (const s of services) if (!candidates.includes(s.name)) visit(s.name);

  // Dépendances d'abord.
  const rollover: string[] = [];
  const add = (name: string) => {
    if (touched.has(name)) return;
    touched.add(name);
    for (const dependency of Object.keys(definitions.get(name)?.depends_on ?? {})) add(dependency);
    rollover.push(name);
  };
  for (const name of candidates) add(name);
  return { rollover, classic: services.map((s) => s.name).filter((n) => !rollover.includes(n)) };
}

// --- Attente du healthcheck ------------------------------------------------------

interface ContainerInspect {
  Image: string;
  Created: string;
  RestartCount: number;
  State: { Status: string; ExitCode: number; StartedAt: string; Health?: { Status: string; Log?: { Output: string }[] | null } };
  Config: { Image: string; Healthcheck?: { Interval?: number; Timeout?: number; StartPeriod?: number; Retries?: number } };
}

export const inspect = async (container: string) => (JSON.parse(await docker(["inspect", container])) as ContainerInspect[])[0];

// Durées du healthcheck en nanosecondes ; 0 ou absent = valeur par défaut de Docker.
export function healthTimeoutMs(hc: ContainerInspect["Config"]["Healthcheck"]): number {
  const ms = (ns: number | undefined, fallback: number) => (ns ? ns / 1e6 : fallback);
  const attempts = (hc?.Retries || 3) + 2;
  const worst = ms(hc?.StartPeriod, 0) + attempts * (ms(hc?.Interval, 30_000) + ms(hc?.Timeout, 30_000));
  return Math.min(Math.max(worst, 120_000), 15 * 60_000);
}

export async function failureDetail(container: string, reason: string): Promise<string> {
  const state = await inspect(container).catch(() => null);
  const check = state?.State.Health?.Log?.at(-1)?.Output?.trim();
  const { stdout, stderr } = await execFileAsync("docker", ["logs", "--tail", "15", container], { env: dockerEnv }).catch(() => ({
    stdout: "",
    stderr: "",
  }));
  return [
    reason,
    check && `Dernier healthcheck : ${check.slice(0, 300)}`,
    (stdout + stderr).trim() && `Derniers logs :\n${(stdout + stderr).trim().slice(-1500)}`,
  ]
    .filter(Boolean)
    .join("\n");
}

async function waitHealthy(container: string): Promise<void> {
  const deadline = Date.now() + healthTimeoutMs((await inspect(container)).Config.Healthcheck);
  for (;;) {
    const { State, RestartCount } = await inspect(container);
    if (State.Status === "exited" || State.Status === "dead" || RestartCount > 0) {
      throw new Error(await failureDetail(container, `Le conteneur s'est arrêté (code ${State.ExitCode}).`));
    }
    if (!State.Health) throw new Error("Le conteneur n'a pas de healthcheck : impossible de savoir quand il est prêt.");
    if (State.Health.Status === "healthy") return;
    if (State.Health.Status === "unhealthy") throw new Error(await failureDetail(container, "Le healthcheck échoue."));
    if (Date.now() > deadline) throw new Error(await failureDetail(container, "Le service n'est pas prêt dans le délai de son healthcheck."));
    await new Promise((r) => setTimeout(r, 1000));
  }
}

function acceptsConnections(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = connect({ host: "127.0.0.1", port, timeout: 2000 });
    const done = (ok: boolean) => {
      socket.destroy();
      resolve(ok);
    };
    socket.once("connect", () => done(true));
    socket.once("error", () => done(false));
    socket.once("timeout", () => done(false));
  });
}

// Sain vu de l'intérieur (healthcheck) et joignable depuis le serveur : après un
// démarrage raté, Docker peut relancer un conteneur sans réseau ni port, que son
// healthcheck déclare pourtant healthy.
async function waitServing(container: string, ports: number[]): Promise<void> {
  await waitHealthy(container);
  for (const port of ports) {
    if (!(await acceptsConnections(port))) throw new Error(`Le conteneur est sain mais son port ${port} n'est pas joignable.`);
  }
}

// Laisse finir les requêtes déjà envoyées à un port que Caddy n'utilise plus.
// Borné : une connexion longue (WebSocket, streaming) ne doit pas bloquer.
async function drain(ports: number[]): Promise<void> {
  const deadline = Date.now() + DRAIN_TIMEOUT_MS;
  while (Date.now() < deadline) {
    const counts = await Promise.all(ports.map((p) => activeRequests(p).catch(() => null)));
    if (counts.every((n) => !n)) return;
    await new Promise((r) => setTimeout(r, 500));
  }
}

// --- Remplacement ------------------------------------------------------------------

const reservedPorts = new Set<number>();

async function removeContainer(container: string): Promise<void> {
  await docker(["stop", container]).catch(() => {});
  await docker(["rm", "-f", container]).catch(() => {});
}

const temporaryContainers = async (project: Project, service: string) =>
  (await docker(["ps", "-aq", "--filter", `label=${LABEL}=${config.systemdUnitPrefix}/${project.id}/${service}`])).split("\n").filter(Boolean);

interface RolloverOptions {
  build: boolean;
  // L'image vient d'être construite par l'appelant (déploiement depuis Git).
  built?: boolean;
  recreate: boolean;
}

async function rollover(project: Project, service: string, options: RolloverOptions): Promise<void> {
  const dir = resolveProjectDir(project);
  const step = (text: string) => setDeployment(project.id, service, text);

  const definition = (await listServices(dir)).find((s) => s.name === service)?.definition;
  if (!definition) throw new Error("Service introuvable dans le docker-compose.yml.");
  const ports = publishedPorts(definition);
  const current = await docker(["compose", "ps", "-q", service], dir);
  const before = await inspect(current);
  // Laissés par un remplacement précédent qui n'a pas pu aller au bout : l'un
  // d'eux sert peut-être encore le trafic, on ne les retire qu'à la fin.
  const leftovers = await temporaryContainers(project, service);

  if (options.build) {
    step("Construction de l'image");
    await docker(["compose", "build", "--no-cache", service], dir);
  }

  const redirect = new Map<number, number>();
  let temporary: string | null = null;
  let switched = false;
  try {
    step("Démarrage de la nouvelle version");
    for (const port of ports) {
      const alternate = await allocatePort(reservedPorts);
      reservedPorts.add(alternate);
      redirect.set(port.host, alternate);
    }
    temporary = `cp-rollover-${randomUUID().slice(0, 8)}`;
    // Sans --use-aliases : les autres services du projet ne doivent pas
    // l'atteindre par le nom du service alors qu'il n'est pas encore prêt.
    await docker(
      [
        "compose",
        "run",
        "-d",
        "--no-deps",
        "--name",
        temporary,
        "--label",
        `${LABEL}=${config.systemdUnitPrefix}/${project.id}/${service}`,
        ...ports.flatMap((p) => ["-p", `127.0.0.1:${redirect.get(p.host)}:${p.target}`]),
        service,
      ],
      dir,
    );
    step("Attente du healthcheck de la nouvelle version");
    await waitServing(temporary, [...redirect.values()]);

    step("Bascule du trafic");
    const used = await redirectPorts(new Map(redirect));
    if (used.size === 0) {
      await redirectPorts(new Map([...redirect.keys()].map((p) => [p, null])));
      throw new Error("Caddy n'envoie pas de trafic à ce service.");
    }
    switched = true;
    await drain([...redirect.keys()]);

    step("Remplacement du conteneur");
    await docker(["compose", "up", "-d", "--no-deps", ...(options.recreate ? ["--force-recreate"] : []), service], dir);
    await waitServing(await docker(["compose", "ps", "-q", service], dir), [...redirect.keys()]);

    step("Retour du trafic");
    await redirectPorts(new Map([...redirect.keys()].map((p) => [p, null])));
    switched = false;
    await drain([...redirect.values()]);
  } catch (err) {
    const message = (err as Error).message;
    if (switched) {
      // Le temporaire est sain et sert le trafic : le garder vaut mieux que
      // renvoyer les visiteurs vers un conteneur qui ne répond pas. Le normal est
      // retiré : relancé tel quel, il pourrait tourner sans port (voir waitServing).
      await docker(["compose", "rm", "-s", "-f", service], dir).catch(() => {});
      throw new Error(
        `La nouvelle version a démarré, mais le remplacement du conteneur a échoué. Le trafic passe par un conteneur temporaire (${temporary}) ; il sera perdu au prochain redémarrage de Caddy ou du panel. Corrigez la cause, puis cliquez sur « Démarrer ».\n${message}`,
      );
    }
    if (temporary) await removeContainer(temporary);
    // Le tag pointe déjà sur l'image défectueuse : le prochain démarrage du
    // service l'utiliserait. On le remet sur celle qui tourne.
    if (options.build || options.built) await docker(["tag", before.Image, before.Config.Image]).catch(() => {});
    throw new Error(`L'ancienne version continue de tourner, rien n'a été remplacé.\n${message}`);
  } finally {
    if (!switched) for (const port of redirect.values()) reservedPorts.delete(port);
  }
  for (const container of [temporary, ...leftovers]) await removeContainer(container);
}

// Un remplacement raté peut avoir laissé le trafic sur un conteneur temporaire.
// - "started" : après une opération classique, on revient au conteneur normal
//   dès qu'il répond ; s'il ne répond pas, le temporaire continue de servir.
// - "stopping" : le service va être arrêté ou supprimé, le temporaire aussi.
export async function discardTemporary(project: Project, reason: "started" | "stopping", service?: string): Promise<void> {
  if (isReplacing(project.id)) return;
  const dir = resolveProjectDir(project);
  for (const { name, definition } of await listServices(dir)) {
    if (service !== undefined && name !== service) continue;
    const containers = await temporaryContainers(project, name);
    if (containers.length > 0) {
      const ports = publishedPorts(definition).map((p) => p.host);
      if (reason === "started") await waitServing(await docker(["compose", "ps", "-q", name], dir), ports);
      await redirectPorts(new Map(ports.map((p) => [p, null])));
      for (const container of containers) await removeContainer(container);
    }
    // Le message d'un ancien échec ne correspond plus à l'état du service.
    clearDeployment(project.id, name);
  }
}

export async function replaceService(project: Project, service: string, options: RolloverOptions): Promise<void> {
  setDeployment(project.id, service, "Démarrage");
  try {
    await rollover(project, service, options);
    finishDeployment(project.id, service, "success", null);
  } catch (err) {
    finishDeployment(project.id, service, "failed", (err as Error).message);
    throw err;
  }
}

async function runRollover(project: Project, service: string, options: RolloverOptions, log: Log): Promise<boolean> {
  try {
    await replaceService(project, service, options);
    return true;
  } catch (err) {
    const message = (err as Error).message;
    log.warn({ project: project.slug, service, message }, "remplacement sans coupure échoué");
    logEvent("warning", `Remplacement échoué : ${project.name}/${service}`, message);
    return false;
  }
}

// À appeler avant toute action sur les conteneurs d'un projet.
export function assertAvailable(project: Project): void {
  if (isDeploying(project.id)) throw new DeploymentRequestError("Un déploiement ou un remplacement est déjà en cours dans ce projet.");
  if (isRestoring(project.slug)) throw new DeploymentRequestError("Une restauration de ce projet est en cours.");
}

// Répond tout de suite : la requête HTTP traverse Caddy, qu'on recharge en route.
export function requestServiceRollover(project: Project, service: string, action: "rebuild" | "restart", log: Log): void {
  assertAvailable(project);
  setDeployment(project.id, service, "Démarrage");
  void runRollover(project, service, { build: action === "rebuild", recreate: true }, log);
}

export function requestStackRebuild(project: Project, plan: { rollover: string[]; classic: string[] }, log: Log): void {
  assertAvailable(project);
  const dir = resolveProjectDir(project);
  for (const service of plan.rollover) setDeployment(project.id, service, "En attente des autres services");
  void (async () => {
    const pending = [...plan.rollover];
    try {
      if (plan.classic.length > 0) {
        await docker(["compose", "build", "--no-cache", ...plan.classic], dir);
        await docker(["compose", "up", "-d", ...plan.classic], dir);
      }
      for (let service = pending.shift(); service; service = pending.shift()) {
        if (!(await runRollover(project, service, { build: true, recreate: true }, log))) {
          throw new Error(`Non remplacé : l'étape précédente (${service}) a échoué.`);
        }
      }
    } catch (err) {
      const { message } = err as Error;
      for (const service of pending) finishDeployment(project.id, service, "failed", message);
      if (pending.length === plan.rollover.length) logEvent("warning", `Rebuild échoué : ${project.name}`, message);
    }
  })();
}

// Au démarrage : un arrêt du panel pendant un remplacement laisse un conteneur
// temporaire, et peut-être un service au milieu de sa recréation. Caddy vient
// d'être rechargé sur les ports normaux (syncCaddyImports).
export async function cleanupInterruptedRollovers(log: Log): Promise<void> {
  const output = await docker(["ps", "-a", "--filter", `label=${LABEL}`, "--format", `{{.ID}}|{{.Label "${LABEL}"}}`]);
  for (const line of output.split("\n").filter(Boolean)) {
    const [container, label] = line.split("|");
    const [prefix, projectId, service] = label.split("/");
    if (prefix !== config.systemdUnitPrefix) continue;
    const project = db.select().from(projects).where(eq(projects.id, projectId)).get();
    if (project) {
      await docker(["compose", "up", "-d", "--no-deps", service], resolveProjectDir(project)).catch((err) =>
        log.warn(err, `redémarrage de ${project.slug}/${service} échoué après un remplacement interrompu`),
      );
      logEvent(
        "warning",
        `Remplacement interrompu : ${project.name}/${service}`,
        "Le panel s'est arrêté pendant l'opération. Le service a été relancé normalement ; vérifiez son état.",
      );
    }
    await removeContainer(container);
  }
}

