import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, rmSync, statSync, writeSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { and, desc, eq, inArray } from "drizzle-orm";
import type { GitDeployment } from "@containerpanel/shared";
import { config } from "../config.js";
import { db } from "../db/client.js";
import { gitDeployments, projects } from "../db/schema.js";
import { logEvent } from "../metrics/alerts.js";
import { type ServiceSummary, composeFileExists, execDocker, listServices } from "./compose.js";
import { assertAvailable, discardTemporary, failureDetail, healthTimeoutMs, inspect, replaceService, stackRollover } from "./deployments.js";
import { hasManualOperation, setGitDeployment } from "./deploymentState.js";
import { dockerEnv } from "./dockerEnv.js";
import { changedFiles, currentBranch, currentCommit, pullRepo, trackedFiles } from "./git.js";
import { readGitSecrets } from "./gitAccess.js";
import { resolveProjectDir } from "./paths.js";
import { checkPortConflicts } from "./ports.js";
import { composeError } from "./validate.js";

// Déploiement depuis Git : récupérer le code, construire ce qui a changé, et ne
// recréer que les services concernés. Un seul à la fois pour tout le panel : deux
// builds simultanés mettent un petit serveur à genoux.

type Project = typeof projects.$inferSelect;
type Row = typeof gitDeployments.$inferSelect;
interface Log {
  warn: (obj: unknown, msg: string) => void;
}

const KEEP_PER_PROJECT = 50;
const LOG_TAIL_BYTES = 200_000;
const COMMAND_TIMEOUT_MS = 60 * 60_000;
// Attente maximale si le projet est occupé (rebuild manuel, restauration…).
const BUSY_TIMEOUT_MS = 30 * 60_000;

// --- Historique -------------------------------------------------------------

const logPath = (id: string) => join(config.deploymentLogsDir, `${id}.log`);
const iso = (date: Date | null) => date?.toISOString() ?? null;

function toDeployment({ projectId: _, createdAt, startedAt, finishedAt, ...row }: Row): GitDeployment {
  return { ...row, createdAt: createdAt.toISOString(), startedAt: iso(startedAt), finishedAt: iso(finishedAt) };
}

export function listDeployments(projectId: string): GitDeployment[] {
  return db.select().from(gitDeployments).where(eq(gitDeployments.projectId, projectId)).orderBy(desc(gitDeployments.createdAt)).all().map(toDeployment);
}

// Fin du journal ; null si ce déploiement n'est pas dans ce projet.
export function readDeploymentLog(projectId: string, id: string): string | null {
  const row = db.select().from(gitDeployments).where(and(eq(gitDeployments.id, id), eq(gitDeployments.projectId, projectId))).get();
  if (!row) return null;
  if (!existsSync(logPath(id))) return "";
  const content = readFileSync(logPath(id));
  return content.length > LOG_TAIL_BYTES ? `[…]\n${content.subarray(-LOG_TAIL_BYTES).toString("utf-8")}` : content.toString("utf-8");
}

const update = (id: string, values: Partial<Row>) => db.update(gitDeployments).set(values).where(eq(gitDeployments.id, id)).run();

function removeDeployments(rows: Pick<Row, "id">[]): void {
  for (const { id } of rows) {
    db.delete(gitDeployments).where(eq(gitDeployments.id, id)).run();
    rmSync(logPath(id), { force: true });
  }
}

export function deleteProjectDeployments(projectId: string): void {
  removeDeployments(db.select().from(gitDeployments).where(eq(gitDeployments.projectId, projectId)).all());
}

// --- File d'attente ------------------------------------------------------------

let working = false;

const queued = () => db.select().from(gitDeployments).where(eq(gitDeployments.status, "queued")).orderBy(gitDeployments.createdAt).all();

// Plusieurs push rapprochés ne donnent qu'un déploiement : celui qui attend déjà
// prendra le dernier commit. Répond tout de suite.
export function requestDeployment(project: Project, trigger: Row["trigger"], log: Log): GitDeployment {
  const waiting = queued().find((row) => row.projectId === project.id);
  if (waiting) return toDeployment(waiting);
  const row = db
    .insert(gitDeployments)
    .values({ id: randomUUID(), projectId: project.id, trigger, status: "queued", createdAt: new Date() })
    .returning()
    .get();
  void processQueue(log);
  return toDeployment(row);
}

function busyReason(project: Project): string | null {
  if (hasManualOperation(project.id)) return "Une opération lancée à la main est en cours dans ce projet.";
  try {
    assertAvailable(project);
    return null;
  } catch (err) {
    return (err as Error).message;
  }
}

async function processQueue(log: Log): Promise<void> {
  if (working) return;
  working = true;
  try {
    for (let rows = queued(); rows.length > 0; rows = queued()) {
      let started = false;
      for (const row of rows) {
        const project = db.select().from(projects).where(eq(projects.id, row.projectId)).get();
        if (!project) {
          removeDeployments([row]);
          continue;
        }
        const reason = busyReason(project);
        if (reason === null) {
          await run(project, row.id, log);
          started = true;
          break;
        }
        if (Date.now() - row.createdAt.getTime() > BUSY_TIMEOUT_MS) {
          finish(project, row.id, `Le projet est resté occupé trop longtemps. ${reason}`);
        } else if (row.step !== reason) {
          update(row.id, { step: reason });
        }
      }
      if (!started) await new Promise((r) => setTimeout(r, 2000));
    }
  } catch (err) {
    log.warn(err, "file des déploiements interrompue");
  } finally {
    working = false;
  }
}

// Un déploiement coupé par l'arrêt du panel ne peut pas reprendre au milieu ;
// ceux qui attendaient encore partent normalement.
export function resumeDeployments(log: Log): void {
  for (const row of db.select().from(gitDeployments).where(eq(gitDeployments.status, "running")).all()) {
    const project = db.select().from(projects).where(eq(projects.id, row.projectId)).get();
    if (project) finish(project, row.id, "Le panel s'est arrêté pendant le déploiement. Vérifiez l'état des services, puis relancez-le.");
    else removeDeployments([row]);
  }
  void processQueue(log);
}

// --- Déroulement ------------------------------------------------------------------

function finish(project: Project, id: string, error: string | null): void {
  update(id, { status: error ? "failed" : "success", step: "", message: error, finishedAt: new Date() });
  const { commit, subject, author } = db.select().from(gitDeployments).where(eq(gitDeployments.id, id)).get()!;
  const version = commit ? `${commit.slice(0, 8)} « ${subject} », par ${author}` : null;
  if (error) logEvent("warning", `Déploiement échoué : ${project.name}`, [version, error].filter(Boolean).join("\n"));
  else logEvent("info", `Déploiement réussi : ${project.name}`, version ?? "");

  const done = db
    .select({ id: gitDeployments.id })
    .from(gitDeployments)
    .where(and(eq(gitDeployments.projectId, project.id), inArray(gitDeployments.status, ["success", "failed"])))
    .orderBy(desc(gitDeployments.createdAt))
    .all();
  removeDeployments(done.slice(KEEP_PER_PROJECT));
}

async function run(project: Project, id: string, log: Log): Promise<void> {
  setGitDeployment(project.id);
  let error: string | null = null;
  let output: number | null = null;
  try {
    mkdirSync(config.deploymentLogsDir, { recursive: true, mode: 0o700 });
    output = openSync(logPath(id), "a", 0o600);
    update(id, { status: "running", startedAt: new Date() });
    await deploy(project, id, output);
  } catch (err) {
    error = (err as Error).message;
    log.warn({ project: project.slug, message: error }, "déploiement échoué");
  }
  if (output !== null) {
    writeSync(output, error ? `\nÉCHEC : ${error}\n` : "\nTerminé.\n");
    closeSync(output);
  }
  setGitDeployment(null);
  finish(project, id, error);
}

// Commande dont la sortie va dans le journal du déploiement.
function logged(args: string[], cwd: string, output: number): Promise<void> {
  writeSync(output, `$ docker ${args.join(" ")}\n`);
  return new Promise((done, reject) => {
    const child = spawn("docker", args, { cwd, env: dockerEnv, stdio: ["ignore", output, output], timeout: COMMAND_TIMEOUT_MS });
    child.on("error", reject);
    child.on("close", (code) => (code === 0 ? done() : reject(new Error(`« docker ${args.join(" ")} » a échoué (code ${code}) : voir le journal.`))));
  });
}

const COMPOSE = ["compose", "--ansi", "never", "--progress", "plain"];

async function deploy(project: Project, id: string, output: number): Promise<void> {
  const dir = resolve(resolveProjectDir(project));
  const step = (text: string) => {
    update(id, { step: text });
    writeSync(output, `\n==> ${text}\n`);
  };

  step("Récupération du code");
  const before = await currentCommit(dir);
  update(id, { branch: await currentBranch(dir), previousCommit: before?.sha ?? null });
  writeSync(output, `${await pullRepo(dir, readGitSecrets(project.id).access)}\n`);
  const after = await currentCommit(dir);
  update(id, { commit: after?.sha ?? null, subject: after?.subject.slice(0, 300) ?? null, author: after?.author.slice(0, 100) ?? null });
  const pulled = before && after && before.sha !== after.sha ? await changedFiles(dir, before.sha, after.sha).catch(() => []) : [];

  step("Vérification");
  if (!composeFileExists(dir)) throw new Error("Le dépôt ne contient pas de docker-compose.yml à sa racine.");
  await execDocker([...COMPOSE, "config", "--quiet"], { cwd: dir }).catch((err: { stderr?: string; message: string }) => {
    throw new Error(`docker-compose.yml refusé : ${composeError(err.stderr ?? err.message)}`);
  });
  const conflicts = await checkPortConflicts(project);
  if (conflicts.length > 0) throw new Error(`Port(s) en conflit : ${conflicts.map((c) => `${c.port} (${c.reason})`).join(", ")}.`);

  // Avec le cache, contrairement au bouton Rebuild : les couches dont les fichiers
  // ont changé sont reconstruites, le reste est instantané.
  step("Construction des images");
  await logged([...COMPOSE, "build"], dir, output);

  const services = await listServices(dir);
  const outdated = await servicesWithChangedFiles(dir, services, pulled);
  const plan = await stackRollover(project);

  if (plan.classic.length > 0) {
    step("Mise à jour des services");
    const containers = await containerIds(dir);
    await logged([...COMPOSE, "up", "-d", ...plan.classic], dir, output);
    // Compose ne voit pas que le contenu d'un dossier monté a changé.
    const current = await containerIds(dir);
    const untouched = plan.classic.filter((name) => outdated.has(name) && current.get(name) === containers.get(name));
    if (untouched.length > 0) await logged([...COMPOSE, "up", "-d", "--no-deps", "--force-recreate", ...untouched], dir, output);

    step("Vérification des services");
    const started = await containerIds(dir);
    const awaited = completedDependencies(services);
    for (const name of plan.classic) {
      const container = started.get(name);
      if (container && (container !== containers.get(name) || awaited.has(name))) await waitStarted(name, container, awaited.has(name));
      await discardTemporary(project, "started", name);
    }
  }

  for (const name of plan.rollover) {
    if (!outdated.has(name) && !(await needsRecreation(dir, name))) {
      writeSync(output, `${name} : inchangé.\n`);
      continue;
    }
    step(`Remplacement sans coupure de ${name}`);
    await replaceService(project, name, { build: false, built: true, recreate: true });
  }
}

// --- Quels services recréer ? --------------------------------------------------

const isInside = (path: string, parent: string) => path === parent || path.startsWith(`${parent}/`);

// Services qui montent des fichiers du dépôt plus récents que leur conteneur, ou
// touchés par cette mise à jour (les suppressions ne laissent pas de date).
async function servicesWithChangedFiles(dir: string, services: ServiceSummary[], pulled: string[]): Promise<Set<string>> {
  const containers = await containerIds(dir);
  const outdated = new Set<string>();
  for (const { name, definition } of services) {
    const container = containers.get(name);
    if (!container) continue;
    const { Created, State } = await inspect(container);
    for (const { type, source } of definition.volumes ?? []) {
      if (type !== "bind" || !source || !isInside(source, dir)) continue;
      const path = relative(dir, source) || ".";
      const isFile = existsSync(source) && statSync(source).isFile();
      // Un fichier monté seul reste lié à son ancienne version après un simple
      // redémarrage ; un dossier, non.
      const since = new Date(isFile ? Created : State.StartedAt).getTime();
      const files = await trackedFiles(dir, path);
      const isNewer = (file: string) => existsSync(join(dir, file)) && statSync(join(dir, file)).mtimeMs > since;
      if (pulled.some((file) => path === "." || isInside(file, path)) || files.some(isNewer)) outdated.add(name);
    }
  }
  return outdated;
}

async function containerIds(dir: string): Promise<Map<string, string>> {
  const { stdout } = await execDocker(["compose", "ps", "-a", "--no-trunc", "--format", "{{.Service}} {{.ID}}"], { cwd: dir });
  return new Map(stdout.split("\n").filter(Boolean).map((line) => line.split(" ") as [string, string]));
}

// Image, configuration ou .env différents de ceux du conteneur : on demande à
// Compose ce qu'il ferait.
async function needsRecreation(dir: string, service: string): Promise<boolean> {
  const { stdout, stderr } = await execDocker([...COMPOSE, "up", "-d", "--no-deps", "--dry-run", service], { cwd: dir });
  return /\bRecreate\b/.test(stdout + stderr);
}

// Services dont un autre attend la fin (migration de base de données…).
function completedDependencies(services: ServiceSummary[]): Set<string> {
  return new Set(
    services.flatMap(({ definition }) =>
      Object.entries(definition.depends_on ?? {})
        .filter(([, dependency]) => (dependency as { condition?: string }).condition === "service_completed_successfully")
        .map(([name]) => name),
    ),
  );
}

const STABLE_MS = 5000;

// Healthcheck réussi, ou conteneur qui tient quelques secondes ; pour une tâche
// ponctuelle, fin sans erreur.
async function waitStarted(service: string, container: string, mustComplete: boolean): Promise<void> {
  const since = Date.now();
  const { Config } = await inspect(container);
  const deadline = since + (Config.Healthcheck || mustComplete ? healthTimeoutMs(Config.Healthcheck) : 60_000);
  const fail = async (reason: string) => new Error(await failureDetail(container, `${service} : ${reason}`));
  for (;;) {
    const { State, RestartCount } = await inspect(container);
    if (State.Status === "exited" && State.ExitCode === 0) return;
    if (State.Status === "exited" || State.Status === "dead") throw await fail(`le conteneur s'est arrêté (code ${State.ExitCode}).`);
    if (RestartCount >= 3) throw await fail("le conteneur redémarre en boucle.");
    if (State.Health?.Status === "unhealthy") throw await fail("le healthcheck échoue.");
    if (!mustComplete && State.Status === "running") {
      if (State.Health ? State.Health.Status === "healthy" : Date.now() - new Date(State.StartedAt).getTime() > STABLE_MS) return;
    }
    if (Date.now() > deadline) throw await fail(mustComplete ? "la tâche ne se termine pas." : "le service n'est pas prêt à temps.");
    await new Promise((r) => setTimeout(r, 1000));
  }
}
