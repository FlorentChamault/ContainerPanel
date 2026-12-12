import type { CleanStorageInput, CleanupProgress, CleanupRun, CleanupState, StorageReport } from "@containerpanel/shared";
import { isBackupBusy } from "../backups/jobs.js";
import { logEvent } from "../metrics/alerts.js";
import { dockerError, execDocker } from "../projects/compose.js";
import { hasManualOperation, isDeploying } from "../projects/deploymentState.js";
import { listDisks } from "./disks.js";
import { storageReport } from "./report.js";
import { lastCleanup, saveLastCleanup, storageSettings } from "./settings.js";

// Demande refusée telle quelle ; le message explique pourquoi.
export class CleanupError extends Error {}

const DAY_MS = 24 * 60 * 60 * 1000;

// Un seul nettoyage à la fois, lancé à la main ou non. En mémoire : il ne survit pas
// à un redémarrage du panel.
let current: (Omit<CleanupProgress, "freedBytes"> & { freeBefore: number | null }) | null = null;
let error: string | null = null;

export const isCleaning = () => current !== null;

export async function cleanupState(): Promise<CleanupState> {
  if (!current) return { current: null, last: lastCleanup(), error };
  const { freeBefore, ...progress } = current;
  const freedBytes = freeBefore === null ? 0 : Math.max(0, (await freeBytes()) - freeBefore);
  return { current: { ...progress, freedBytes }, last: lastCleanup(), error };
}

export function cleanupBlocker(): string | null {
  if (current) return "Un nettoyage est déjà en cours.";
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

interface Operation {
  step: string;
  label: string;
  args: string[];
}

function operations(input: CleanStorageInput, report: StorageReport): Operation[] {
  const short = (id: string) => id.replace("sha256:", "").slice(0, 12);
  const chosen = new Set(input.images);
  // Une par une plutôt que `docker image prune`, qui emporterait aussi l'image
  // désignée par empreinte (postgres@sha256:…) d'un projet arrêté.
  const dangling = input.danglingImages ? report.images.filter((i) => i.names.length === 0 && i.usedBy === null && !chosen.has(i.id)) : [];
  const age = input.buildCacheDays ? ["--filter", `until=${input.buildCacheDays * 24}h`] : [];
  return [
    // Les conteneurs d'abord : ils retiennent leur image. Sans -v : leurs volumes
    // anonymes restent, et apparaîtront dans la liste des volumes.
    ...input.containers.map((id) => ({ step: "Conteneur", label: report.containers.find((c) => c.id === id)!.name, args: ["rm", id] })),
    ...input.images.map((id) => {
      const { names } = report.images.find((i) => i.id === id)!;
      // Par tous ses noms : un identifiant qui en a plusieurs serait refusé sans --force.
      return { step: "Image", label: names[0] ?? short(id), args: ["image", "rm", ...(names.length > 0 ? names : [id])] };
    }),
    ...dangling.map(({ id }) => ({ step: "Ancien build", label: short(id), args: ["image", "rm", id] })),
    ...input.volumes.map((name) => ({ step: "Volume", label: name, args: ["volume", "rm", name] })),
    ...(input.buildCacheDays === null ? [] : [{ step: "Cache de build", label: "", args: ["builder", "prune", "-a", "-f", ...age] }]),
  ];
}

async function perform(trigger: CleanupRun["trigger"], select: (report: StorageReport) => CleanStorageInput): Promise<CleanupRun> {
  const progress = { trigger, startedAt: new Date().toISOString(), step: "Vérification de ce qui est utilisé", done: 0, total: 0, freeBefore: null as number | null };
  current = progress;
  error = null;
  try {
    const report = await storageReport();
    const input = select(report);
    assertRemovable(input, report);
    const todo = operations(input, report);
    const before = await freeBytes();
    Object.assign(progress, { total: todo.length, freeBefore: before });

    const errors: string[] = [];
    let removed = 0;
    for (const { step, label, args } of todo) {
      const name = [step, label].filter(Boolean).join(" ");
      progress.step = name;
      try {
        await execDocker(args, { maxBuffer: 64 * 1024 * 1024 });
        // Le cache n'a pas d'éléments à compter, seulement une taille.
        if (args[0] !== "builder") removed++;
      } catch (err) {
        errors.push(`${name} : ${dockerError(err)}`);
      }
      progress.done++;
    }
    const run = { at: new Date().toISOString(), trigger, freedBytes: Math.max(0, (await freeBytes()) - before), removed, errors };
    saveLastCleanup(run);
    return run;
  } catch (err) {
    error = err instanceof CleanupError ? err.message : `Docker n'a pas pu répondre : ${dockerError(err)}`;
    throw err;
  } finally {
    current = null;
  }
}

export async function cleanStorage(input: CleanStorageInput): Promise<CleanupRun> {
  const blocker = cleanupBlocker();
  if (blocker) throw new CleanupError(blocker);
  return perform("manual", () => input);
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
  const run = await perform(trigger, (report) => automaticSelection(report, storageSettings()));
  if (run.errors.length > 0) logEvent("warning", "Nettoyage Docker incomplet", run.errors.join("\n"));
  return run;
}
