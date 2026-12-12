import type { CleanStorageInput, CleanupRun, StorageReport } from "@containerpanel/shared";
import { isBackupBusy } from "../backups/jobs.js";
import { logEvent } from "../metrics/alerts.js";
import { dockerError, execDocker } from "../projects/compose.js";
import { hasManualOperation, isDeploying } from "../projects/deploymentState.js";
import { listDisks } from "./disks.js";
import { storageReport } from "./report.js";
import { saveLastCleanup, storageSettings } from "./settings.js";

// Demande refusée telle quelle ; le message explique pourquoi.
export class CleanupError extends Error {}

const DAY_MS = 24 * 60 * 60 * 1000;
let cleaning = false;

export function cleanupBlocker(): string | null {
  if (cleaning) return "Un nettoyage est déjà en cours.";
  if (isDeploying() || hasManualOperation()) return "Un déploiement ou un rebuild est en cours : attendez la fin.";
  if (isBackupBusy()) return "Une sauvegarde ou une restauration est en cours : attendez la fin.";
  return null;
}

const freeBytes = async () => (await listDisks()).reduce((total, disk) => total + disk.totalBytes - disk.usedBytes, 0);

// Vérifié sur un état des lieux tout juste refait, jamais sur celui de la page : ce
// qui a servi entre-temps n'est plus supprimable. Docker refuse en plus de retirer
// une image ou un volume utilisés, et on n'ajoute jamais --force.
function assertRemovable(input: CleanStorageInput, report: StorageReport): void {
  const removable = {
    images: new Set(report.images.filter((i) => i.usedBy === null && (report.blocked === null || i.names.length === 0)).map((i) => i.id)),
    containers: new Set(report.containers.map((c) => c.id)),
    volumes: new Set(report.blocked === null ? report.volumes.map((v) => v.name) : []),
  };
  for (const kind of ["images", "containers", "volumes"] as const) {
    const refused = input[kind].filter((id) => !removable[kind].has(id));
    if (refused.length === 0) continue;
    if (report.blocked && kind !== "containers") throw new CleanupError(report.blocked);
    throw new CleanupError(`Toujours utilisé, ou déjà supprimé : ${refused.map((id) => id.replace("sha256:", "").slice(0, 24)).join(", ")}. Rechargez la page.`);
  }
}

async function perform(input: CleanStorageInput, report: StorageReport, trigger: CleanupRun["trigger"]): Promise<CleanupRun> {
  assertRemovable(input, report);
  const errors: string[] = [];
  let removed = 0;
  const before = await freeBytes();
  const attempt = async (label: string, args: string[]) => {
    try {
      await execDocker(args, { maxBuffer: 64 * 1024 * 1024 });
      // Le cache n'a pas d'éléments à compter, seulement une taille.
      if (args[0] !== "builder") removed++;
    } catch (err) {
      errors.push(`${label} : ${dockerError(err)}`);
    }
  };

  // Les conteneurs d'abord : ils retiennent leur image. Sans -v : leurs volumes
  // anonymes restent, et apparaîtront dans la liste des volumes.
  for (const id of input.containers) await attempt(report.containers.find((c) => c.id === id)!.name, ["rm", id]);
  for (const id of input.images) {
    const { names } = report.images.find((i) => i.id === id)!;
    // Par tous ses noms : un identifiant qui en a plusieurs serait refusé sans --force.
    await attempt(names[0] ?? id.slice(7, 19), ["image", "rm", ...(names.length > 0 ? names : [id])]);
  }
  if (input.danglingImages) {
    // Une par une plutôt que `docker image prune`, qui emporterait aussi l'image
    // désignée par empreinte (postgres@sha256:…) d'un projet arrêté.
    for (const image of report.images) {
      if (image.names.length === 0 && image.usedBy === null && !input.images.includes(image.id)) await attempt(image.id.slice(7, 19), ["image", "rm", image.id]);
    }
  }
  for (const name of input.volumes) await attempt(name, ["volume", "rm", name]);
  if (input.buildCacheDays !== null) {
    const filter = input.buildCacheDays > 0 ? ["--filter", `until=${input.buildCacheDays * 24}h`] : [];
    await attempt("Cache de build", ["builder", "prune", "-a", "-f", ...filter]);
  }

  return { at: new Date().toISOString(), trigger, freedBytes: Math.max(0, (await freeBytes()) - before), removed, errors };
}

export async function cleanStorage(input: CleanStorageInput): Promise<CleanupRun> {
  const blocker = cleanupBlocker();
  if (blocker) throw new CleanupError(blocker);
  cleaning = true;
  try {
    const run = await perform(input, await storageReport(), "manual");
    saveLastCleanup(run);
    return run;
  } finally {
    cleaning = false;
  }
}

// Ce que le nettoyage automatique a le droit de retirer : uniquement ce qu'un build
// ou un téléchargement peut refaire. Jamais un volume ni un conteneur.
export function automaticSelection(report: StorageReport, settings: StorageReport["settings"], now = Date.now()): CleanStorageInput {
  const old = (date: string) => now - Date.parse(date) > settings.keepDays * DAY_MS;
  return {
    danglingImages: true,
    buildCacheDays: settings.keepDays,
    images:
      settings.unusedImages && report.blocked === null
        ? report.images.filter((i) => i.names.length > 0 && i.usedBy === null && old(i.createdAt)).map((i) => i.id)
        : [],
    containers: [],
    volumes: [],
  };
}

// null : reporté, une autre opération est en cours.
export async function cleanAutomatically(trigger: "schedule" | "alert"): Promise<CleanupRun | null> {
  if (cleanupBlocker()) return null;
  cleaning = true;
  try {
    const report = await storageReport();
    const run = await perform(automaticSelection(report, storageSettings()), report, trigger);
    saveLastCleanup(run);
    if (run.errors.length > 0) logEvent("warning", "Nettoyage Docker incomplet", run.errors.join("\n"));
    return run;
  } finally {
    cleaning = false;
  }
}
