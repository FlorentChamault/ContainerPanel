import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, rmSync, writeSync } from "node:fs";
import { join } from "node:path";
import { Cron } from "croner";
import { and, desc, eq } from "drizzle-orm";
import type { ScheduledTask, TaskInput, TaskRun } from "@containerpanel/shared";
import { isRestoring } from "../backups/jobs.js";
import { config } from "../config.js";
import { db } from "../db/client.js";
import { projects, scheduledTasks, taskRuns } from "../db/schema.js";
import { alertByEmail, logEvent } from "../metrics/alerts.js";
import { execDocker, serviceContainerId } from "./compose.js";
import { isDeploying } from "./deploymentState.js";
import { dockerEnv } from "./dockerEnv.js";
import { resolveProjectDir } from "./paths.js";

// Tâches planifiées d'un projet : une commande lancée dans un de ses services, aux
// heures d'une expression cron. Le panel est l'horloge : rien n'est ajouté aux
// conteneurs ni au crontab du serveur, et rien ne se lance si le panel est arrêté.

export class TaskError extends Error {}

type Task = typeof scheduledTasks.$inferSelect;
type Project = typeof projects.$inferSelect;
interface Log {
  warn: (obj: unknown, msg: string) => void;
}

const KEEP_RUNS = 30;
const MAX_OUTPUT_BYTES = 1024 * 1024;
const TICK_MS = 5000;
const CONTAINER_PREFIX = `${config.systemdUnitPrefix}-task-`;

// --- Planification ---------------------------------------------------------------

export function nextRuns(schedule: string, count = 1, from = new Date()): Date[] {
  let dates: Date[];
  try {
    dates = new Cron(schedule, { mode: "5-part", paused: true }).nextRuns(count, from);
  } catch {
    throw new TaskError("Planification invalide : attendu cinq champs (minute, heure, jour du mois, mois, jour de la semaine), par exemple « 0 3 * * * ».");
  }
  if (dates.length === 0) throw new TaskError("Cette planification ne se déclenchera jamais.");
  return dates;
}

// Prochaine échéance de chaque tâche active. En mémoire : au démarrage, on repart de
// maintenant, sans rattraper ce qui a été manqué, comme cron.
const due = new Map<string, Date>();

function plan(task: Task): void {
  if (task.enabled) due.set(task.id, nextRuns(task.schedule)[0]);
  else due.delete(task.id);
}

function tick(log: Log): void {
  const now = new Date();
  for (const [id, at] of due) {
    if (at > now) continue;
    const task = db.select().from(scheduledTasks).where(eq(scheduledTasks.id, id)).get();
    const project = task && db.select().from(projects).where(eq(projects.id, task.projectId)).get();
    if (!task || !project) {
      due.delete(id);
      continue;
    }
    // Conteneurs en cours de remplacement : on garde l'échéance et on réessaie.
    if (isDeploying(project.id) || isRestoring(project.slug)) continue;
    plan(task);
    // L'exécution précédente n'est pas finie : cette échéance est sautée.
    if (!running.has(id)) void execute(project, task, "schedule", log);
  }
}

// --- Historique ------------------------------------------------------------------

const logPath = (runId: string) => join(config.taskLogsDir, `${runId}.log`);

function toRun({ taskId: _, startedAt, finishedAt, ...run }: typeof taskRuns.$inferSelect): TaskRun {
  return { ...run, startedAt: startedAt.toISOString(), finishedAt: finishedAt?.toISOString() ?? null };
}

function runsOf(taskId: string) {
  return db.select().from(taskRuns).where(eq(taskRuns.taskId, taskId)).orderBy(desc(taskRuns.startedAt)).all();
}

function removeRuns(runs: { id: string }[]): void {
  for (const { id } of runs) {
    db.delete(taskRuns).where(eq(taskRuns.id, id)).run();
    rmSync(logPath(id), { force: true });
  }
}

function toTask({ projectId: _, createdAt: __, ...task }: Task): ScheduledTask {
  return { ...task, nextRunAt: due.get(task.id)?.toISOString() ?? null, runs: runsOf(task.id).map(toRun) };
}

export function listTasks(projectId: string): ScheduledTask[] {
  return db.select().from(scheduledTasks).where(eq(scheduledTasks.projectId, projectId)).orderBy(scheduledTasks.createdAt).all().map(toTask);
}

export function findTask(projectId: string, taskId: string): Task | null {
  return db.select().from(scheduledTasks).where(and(eq(scheduledTasks.id, taskId), eq(scheduledTasks.projectId, projectId))).get() ?? null;
}

export function readRunLog(taskId: string, runId: string): string | null {
  const run = db.select().from(taskRuns).where(and(eq(taskRuns.id, runId), eq(taskRuns.taskId, taskId))).get();
  if (!run) return null;
  return existsSync(logPath(runId)) ? readFileSync(logPath(runId), "utf-8") : "";
}

export function createTask(projectId: string, input: TaskInput): ScheduledTask {
  nextRuns(input.schedule);
  const task = db.insert(scheduledTasks).values({ ...input, id: randomUUID(), projectId, createdAt: new Date() }).returning().get();
  plan(task);
  return toTask(task);
}

export function updateTask(id: string, input: TaskInput): ScheduledTask {
  nextRuns(input.schedule);
  const task = db.update(scheduledTasks).set(input).where(eq(scheduledTasks.id, id)).returning().get();
  plan(task);
  return toTask(task);
}

export function deleteTask(id: string): void {
  due.delete(id);
  running.get(id)?.stop("Tâche supprimée.");
  db.delete(scheduledTasks).where(eq(scheduledTasks.id, id)).run();
  removeRuns(runsOf(id));
}

export function deleteProjectTasks(projectId: string): void {
  for (const { id } of db.select().from(scheduledTasks).where(eq(scheduledTasks.projectId, projectId)).all()) deleteTask(id);
}

// --- Exécution -------------------------------------------------------------------

const STOPPED_BY_HAND = "Arrêtée à la main.";
const running = new Map<string, { stop: (reason: string) => void }>();
export const isTaskRunning = () => running.size > 0;

export function runTaskNow(project: Project, task: Task, log: Log): void {
  if (running.has(task.id)) throw new TaskError("Cette tâche est déjà en cours.");
  if (isDeploying(project.id) || isRestoring(project.slug)) throw new TaskError("Le projet est en cours de déploiement ou de restauration : attendez la fin.");
  void execute(project, task, "manual", log);
}

export function stopTask(id: string): void {
  const current = running.get(id);
  if (!current) throw new TaskError("Cette tâche n'est pas en cours.");
  current.stop(STOPPED_BY_HAND);
}

const PID = /^CP_PID=(\d+)\r?\n/;
// Annonce son numéro de processus, pour pouvoir arrêter la commande : couper
// `docker exec` la laisserait tourner dans le conteneur.
const EXEC_SCRIPT = 'echo "CP_PID=$$"; exec sh -c "$1"';

async function command(project: Project, task: Task, containerName: string): Promise<{ args: string[]; container: string }> {
  const user = task.user ? ["--user", task.user] : [];
  if (task.mode === "run") {
    const args = ["compose", "--progress", "quiet", "run", "--rm", "--no-deps", "-T", "--name", containerName, ...user, task.service, "sh", "-c", task.command];
    return { args, container: containerName };
  }
  const container = (await serviceContainerId(resolveProjectDir(project), task.service).catch(() => null))?.split("\n")[0];
  if (!container) throw new TaskError(`Le service « ${task.service} » n'a pas de conteneur en marche.`);
  return { args: ["exec", ...user, container, "sh", "-c", EXEC_SCRIPT, "sh", task.command], container };
}

async function execute(project: Project, task: Task, trigger: TaskRun["trigger"], log: Log): Promise<void> {
  const previous = runsOf(task.id)[0];
  const id = randomUUID();
  let stopReason: string | null = null;
  let kill = () => {};
  running.set(task.id, {
    stop: (reason) => {
      stopReason ??= reason;
      kill();
    },
  });
  db.insert(taskRuns).values({ id, taskId: task.id, trigger, status: "running", startedAt: new Date() }).run();

  let exitCode: number | null = null;
  let message: string | null = null;
  try {
    const { args, container } = await command(project, task, CONTAINER_PREFIX + id.slice(0, 8));
    const timer = setTimeout(() => running.get(task.id)?.stop(`Arrêtée après ${task.timeoutMinutes} min, sa durée maximale.`), task.timeoutMinutes * 60_000);
    try {
      exitCode = await run(args, resolveProjectDir(project), id, (pid) => {
        kill = () => {
          if (task.mode === "run" || pid()) killCommand(task.mode, container, pid());
          // Arrêt demandé avant même que la commande ait annoncé son numéro.
          else setTimeout(() => running.has(task.id) && kill(), 500);
        };
        if (stopReason) kill();
      });
    } finally {
      clearTimeout(timer);
    }
    if (exitCode !== 0) message = `La commande a échoué (code ${exitCode ?? "inconnu"}).`;
  } catch (err) {
    message = (err as Error).message;
  }
  message = stopReason ?? message;
  running.delete(task.id);

  // Supprimée pendant qu'elle tournait : plus rien à garder.
  if (!db.select().from(scheduledTasks).where(eq(scheduledTasks.id, task.id)).get()) return removeRuns([{ id }]);
  const status = message === null ? "success" : "failed";
  db.update(taskRuns).set({ status, exitCode, message, finishedAt: new Date() }).where(eq(taskRuns.id, id)).run();
  removeRuns(runsOf(task.id).slice(KEEP_RUNS));
  // Un arrêt demandé n'est pas une panne : ni alerte, ni « rétablie » ensuite.
  if (message === STOPPED_BY_HAND) return;
  await notify(project, task, status, message, previous?.message === STOPPED_BY_HAND ? null : (previous?.status ?? null), log);
}

// Seulement quand le résultat change : une tâche lancée chaque minute qui échoue
// toute la nuit donne une alerte, pas cinq cents.
async function notify(project: Project, task: Task, status: string, message: string | null, previous: string | null, log: Log): Promise<void> {
  const name = `${project.name} / ${task.name}`;
  if (status === "failed" && previous !== "failed") {
    const text = `${message}\nLa sortie complète est dans l'onglet Tâches du projet.`;
    logEvent("warning", `Tâche planifiée échouée : ${name}`, text);
    await alertByEmail(`Tâche planifiée échouée : ${name}`, text, log);
  } else if (status === "success" && previous === "failed") {
    logEvent("info", `Tâche planifiée rétablie : ${name}`, "La dernière exécution a réussi.");
  }
}

function run(args: string[], cwd: string, runId: string, onStart: (pid: () => string | null) => void): Promise<number | null> {
  mkdirSync(config.taskLogsDir, { recursive: true, mode: 0o700 });
  const output = openSync(logPath(runId), "w", 0o600);
  let written = 0;
  let pid: string | null = null;
  // Début de la sortie, gardé jusqu'à la ligne d'annonce du processus.
  let head: Buffer | null = args[0] === "exec" ? Buffer.alloc(0) : null;

  const write = (data: Buffer) => {
    if (written >= MAX_OUTPUT_BYTES) return;
    const kept = data.subarray(0, MAX_OUTPUT_BYTES - written);
    writeSync(output, kept);
    written += kept.length;
    if (written >= MAX_OUTPUT_BYTES) writeSync(output, "\n[… suite de la sortie non gardée]\n");
  };
  const flushHead = () => {
    if (head === null) return;
    const match = PID.exec(head.toString("latin1"));
    if (match) pid = match[1];
    const rest = match ? head.subarray(match[0].length) : head;
    head = null;
    write(rest);
  };

  return new Promise<number | null>((done, reject) => {
    const child = spawn("docker", args, { cwd, env: dockerEnv, stdio: ["ignore", "pipe", "pipe"] });
    child.stdout.on("data", (data: Buffer) => {
      if (head === null) return write(data);
      head = Buffer.concat([head, data]);
      if (head.includes("\n")) flushHead();
    });
    child.stderr.on("data", write);
    child.on("error", reject);
    child.on("close", (code) => {
      flushHead();
      done(code);
    });
    onStart(() => pid);
  }).finally(() => closeSync(output));
}

function killCommand(mode: Task["mode"], container: string, pid: string | null): void {
  if (mode === "run") {
    execDocker(["rm", "-f", container]).catch(() => {});
    return;
  }
  if (!pid) return;
  // Tout le groupe de processus, puis de force s'il insiste.
  const script = 'kill -TERM -- "-$1" 2>/dev/null || kill -TERM "$1"; for i in 1 2 3 4 5 6 7 8 9 10; do kill -0 -- "-$1" 2>/dev/null || exit 0; sleep 1; done; kill -KILL -- "-$1"';
  execDocker(["exec", "--user", "0", container, "sh", "-c", script, "sh", pid]).catch(() => {});
}

// --- Démarrage -------------------------------------------------------------------

export async function startTaskScheduler(log: Log): Promise<void> {
  const interrupted = { status: "failed", message: "Le panel s'est arrêté pendant l'exécution.", finishedAt: new Date() } as const;
  db.update(taskRuns).set(interrupted).where(eq(taskRuns.status, "running")).run();
  const { stdout } = await execDocker(["ps", "-aq", "--filter", `name=^/?${CONTAINER_PREFIX}`]).catch(() => ({ stdout: "" }));
  const leftovers = stdout.split("\n").filter(Boolean);
  if (leftovers.length > 0) await execDocker(["rm", "-f", ...leftovers]).catch((err) => log.warn(err, "retrait des conteneurs de tâches échoué"));
  for (const task of db.select().from(scheduledTasks).where(eq(scheduledTasks.enabled, true)).all()) {
    try {
      plan(task);
    } catch (err) {
      log.warn(err, `tâche « ${task.name} » non planifiée`);
    }
  }
  setInterval(() => tick(log), TICK_MS).unref();
}
