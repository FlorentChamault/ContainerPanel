import { randomUUID } from "node:crypto";
import { rmSync } from "node:fs";
import { desc, eq, lt } from "drizzle-orm";
import type { BackupJob, BackupOverview, BackupRun, RestoreRequest } from "@containerpanel/shared";
import { db } from "../db/client.js";
import { backupRuns, projects } from "../db/schema.js";
import { notifyBackupProblem } from "../metrics/alerts.js";
import { isDeploying } from "../projects/deploymentState.js";
import { PANEL_TAG, type BackupResult, type Project, backupPanel, backupProject, getProjectBackupSettings, projectTag, restoreProject } from "./engine.js";
import { forgetSnapshots, pruneRepository, removeOrphanContainers } from "./restic.js";
import { lastDueBefore, nextDueAfter } from "./schedule.js";
import { type Destination, STAGING_ROOT, publicDestination, readBackupConfig, updateBackupConfig } from "./store.js";

export interface Log {
  info: (msg: string) => void;
  warn: (obj: unknown, msg: string) => void;
}

// Erreur attendue (mauvais moment, rien de configuré) : renvoyée telle quelle à l'UI.
export class BackupRequestError extends Error {}

const RUNS_RETENTION_MS = 90 * 24 * 60 * 60 * 1000;
const TICK_MS = 60_000;
const PANEL_NAME = "ContainerPanel";

// Une seule opération à la fois pour tout le panel : sauvegardes et
// restaurations se disputeraient les mêmes conteneurs, le même dépôt et le disque.
let currentJob: BackupJob | null = null;

export function isBackupBusy(): boolean {
  return currentJob !== null;
}

export function isRestoring(projectSlug: string): boolean {
  return currentJob?.kind === "restore" && currentJob.projectSlug === projectSlug;
}

function setStep(step: string): void {
  if (currentJob) currentJob = { ...currentJob, step };
}

function startJob(job: Omit<BackupJob, "startedAt" | "step">, log: Log, work: () => Promise<void>): void {
  if (currentJob) throw new BackupRequestError("Une sauvegarde ou une restauration est déjà en cours.");
  currentJob = { ...job, step: "Démarrage", startedAt: new Date().toISOString() };
  work()
    .catch((err) => log.warn(err, "opération de sauvegarde interrompue"))
    .finally(() => (currentJob = null));
}

function enabledDestinations(): Destination[] {
  const destinations = readBackupConfig().destinations.filter((d) => d.enabled);
  if (destinations.length === 0) throw new BackupRequestError("Aucune destination de sauvegarde active : ajoutez-en une dans Admin Area > Backups.");
  return destinations;
}

// --- Historique --------------------------------------------------------------

type RunRow = typeof backupRuns.$inferSelect;

function toRun(row: RunRow): BackupRun {
  return { ...row, startedAt: row.startedAt.toISOString(), finishedAt: row.finishedAt?.toISOString() ?? null };
}

export function recentRuns(limit: number, projectSlug?: string): BackupRun[] {
  const query = db.select().from(backupRuns);
  const filtered = projectSlug === undefined ? query : query.where(eq(backupRuns.projectSlug, projectSlug));
  return filtered.orderBy(desc(backupRuns.startedAt)).limit(limit).all().map(toRun);
}

function createRun(kind: RunRow["kind"], trigger: RunRow["trigger"], project: Project | null): string {
  const id = randomUUID();
  db.insert(backupRuns)
    .values({
      id,
      kind,
      trigger,
      projectSlug: project?.slug ?? null,
      projectName: project?.name ?? PANEL_NAME,
      status: "running",
      startedAt: new Date(),
    })
    .run();
  return id;
}

function finishRun(id: string, values: Partial<Pick<RunRow, "status" | "bytesTotal" | "bytesAdded" | "message">>): void {
  db.update(backupRuns)
    .set({ ...values, finishedAt: new Date() })
    .where(eq(backupRuns.id, id))
    .run();
}

// --- Sauvegardes ---------------------------------------------------------------

// Renvoie le problème rencontré, ou null si tout s'est bien passé.
async function runBackup(
  project: Project | null,
  destinations: Destination[],
  trigger: RunRow["trigger"],
  log: Log,
): Promise<{ level: "failed" | "warning"; message: string } | null> {
  if (currentJob) currentJob = { ...currentJob, projectSlug: project?.slug ?? null };
  const runId = createRun("backup", trigger, project);
  let result: BackupResult;
  try {
    result = project
      ? await backupProject(project, destinations, trigger, setStep)
      : await backupPanel(destinations, trigger === "schedule" ? "schedule" : "manual", setStep);
  } catch (err) {
    const message = (err as Error).message;
    log.warn(err, `sauvegarde de ${project?.slug ?? "panel"} échouée`);
    finishRun(runId, { status: "failed", message });
    return { level: "failed", message };
  }
  const message = [...result.failures, ...result.warnings].join("\n") || null;
  const status = result.failures.length > 0 ? "failed" : result.warnings.length > 0 ? "warning" : "success";
  finishRun(runId, { status, message, bytesTotal: result.bytesTotal, bytesAdded: result.bytesAdded });
  return status === "success" ? null : { level: status, message: message! };
}

export function requestProjectBackup(project: Project, log: Log): void {
  const destinations = enabledDestinations();
  startJob({ kind: "backup", projectSlug: project.slug }, log, async () => {
    await runBackup(project, destinations, "manual", log);
  });
}

export function requestFullBackup(trigger: "schedule" | "manual", log: Log): void {
  const destinations = enabledDestinations();
  startJob({ kind: "backup", projectSlug: null }, log, () => fullBackup(destinations, trigger, log));
}

async function fullBackup(destinations: Destination[], trigger: "schedule" | "manual", log: Log): Promise<void> {
  const { settings } = readBackupConfig();
  const problems: { level: "failed" | "warning"; text: string }[] = [];
  const report = (name: string, problem: Awaited<ReturnType<typeof runBackup>>) => {
    if (problem) problems.push({ level: problem.level, text: `${name} : ${problem.message}` });
  };

  const saved = db
    .select()
    .from(projects)
    .all()
    .filter((p) => getProjectBackupSettings(p.id).enabled);
  for (const project of saved) report(project.name, await runBackup(project, destinations, trigger, log));
  if (settings.includePanel) report(PANEL_NAME, await runBackup(null, destinations, trigger, log));

  // Rétention : seulement après les sauvegardes du jour, et seulement par le
  // planificateur ou un « tout sauvegarder », jamais sur une sauvegarde isolée.
  for (const destination of destinations) {
    setStep(`Rétention sur « ${destination.name} »`);
    try {
      for (const project of saved) await forgetSnapshots(destination, projectTag(project.slug), settings);
      if (settings.includePanel) await forgetSnapshots(destination, PANEL_TAG, settings);
      await pruneRepository(destination);
    } catch (err) {
      problems.push({ level: "warning", text: `Rétention sur « ${destination.name} » : ${(err as Error).message}` });
    }
  }

  // Un seul event/email par exécution, même si tout échoue.
  if (problems.length > 0) {
    const failed = problems.some((p) => p.level === "failed");
    await notifyBackupProblem(
      failed ? "critical" : "warning",
      failed ? "Sauvegarde en échec" : "Sauvegarde terminée avec des avertissements",
      problems.map((p) => p.text).join("\n"),
      log,
    );
  }
}

// --- Restauration ----------------------------------------------------------------

export function requestRestore(project: Project, request: RestoreRequest, log: Log): void {
  if (isDeploying(project.id)) throw new BackupRequestError("Un service de ce projet est en cours de remplacement : attendez la fin.");
  const destination = findDestination(request.destinationId);
  startJob({ kind: "restore", projectSlug: project.slug }, log, async () => {
    if (request.safetyBackup) {
      const problem = await runBackup(project, [destination], "pre-restore", log);
      if (problem?.level === "failed") {
        const id = createRun("restore", "manual", project);
        finishRun(id, {
          status: "failed",
          message: `Restauration annulée, rien n'a été modifié : la sauvegarde préalable a échoué. ${problem.message}`,
        });
        return;
      }
    }
    const runId = createRun("restore", "manual", project);
    try {
      const warnings = await restoreProject(project, destination, request, setStep);
      finishRun(runId, { status: warnings.length > 0 ? "warning" : "success", message: warnings.join("\n") || null });
    } catch (err) {
      const message = (err as Error).message;
      finishRun(runId, { status: "failed", message });
      await notifyBackupProblem("critical", `Restauration échouée : ${project.name}`, message, log);
    }
  });
}

export function findDestination(id: string): Destination {
  const destination = readBackupConfig().destinations.find((d) => d.id === id);
  if (!destination) throw new BackupRequestError("Destination de sauvegarde introuvable.");
  return destination;
}

// --- Vue d'ensemble et planification ------------------------------------------------

export function getBackupOverview(): BackupOverview {
  const { settings, destinations } = readBackupConfig();
  return {
    settings,
    destinations: destinations.map(publicDestination),
    nextRunAt:
      settings.enabled && destinations.some((d) => d.enabled) ? nextDueAfter(new Date(), settings).toISOString() : null,
    currentJob,
    runs: recentRuns(50),
  };
}

function scheduleTick(log: Log): void {
  const { settings, destinations, lastScheduledAt } = readBackupConfig();
  if (!settings.enabled || currentJob || !destinations.some((d) => d.enabled)) return;
  const due = lastDueBefore(new Date(), settings);
  if (lastScheduledAt && new Date(lastScheduledAt) >= due) return;
  // Marqué avant de lancer : un plantage pendant la sauvegarde ne doit pas la
  // relancer en boucle à chaque redémarrage du panel.
  updateBackupConfig((c) => (c.lastScheduledAt = new Date().toISOString()));
  requestFullBackup("schedule", log);
}

export async function startBackupScheduler(log: Log): Promise<void> {
  // Reste d'un arrêt du panel en pleine opération.
  const interrupted = db.select().from(backupRuns).where(eq(backupRuns.status, "running")).all();
  for (const run of interrupted) {
    const message = "Interrompue par l'arrêt du panel.";
    finishRun(run.id, { status: "failed", message });
    if (run.kind === "restore") {
      // Sans await : un SMTP injoignable ne doit pas retarder le démarrage.
      void notifyBackupProblem(
        "critical",
        `Restauration interrompue : ${run.projectName}`,
        "Le panel s'est arrêté pendant la restauration : les données du projet peuvent être incomplètes et ses services arrêtés. Relancez la restauration.",
        log,
      );
    }
  }
  if (interrupted.length > 0) await removeOrphanContainers().catch((err) => log.warn(err, "nettoyage des conteneurs restic échoué"));
  rmSync(STAGING_ROOT, { recursive: true, force: true });
  db.delete(backupRuns).where(lt(backupRuns.startedAt, new Date(Date.now() - RUNS_RETENTION_MS))).run();

  const tick = () => {
    try {
      scheduleTick(log);
    } catch (err) {
      log.warn(err, "planification des sauvegardes échouée");
    }
  };
  setInterval(tick, TICK_MS).unref();
}
