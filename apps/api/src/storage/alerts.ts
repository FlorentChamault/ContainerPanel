import type { StorageDisk, StorageSettings } from "@containerpanel/shared";
import { alertByEmail, logEvent } from "../metrics/alerts.js";
import { cleanAutomatically } from "./clean.js";
import { listDisks } from "./disks.js";
import { storageReport } from "./report.js";
import { storageSettings } from "./settings.js";

interface Log {
  warn: (obj: unknown, msg: string) => void;
}

export type DiskLevel = 0 | 1 | 2; // normal, avertissement, critique

// Mesures consécutives avant de changer d'état (une toutes les 30 s par défaut).
const CONFIRM_SAMPLES = 5;
// Marge pour redescendre : sans elle, un disque pile au seuil alerterait en boucle.
const MARGIN = 2;

export function nextLevel(current: DiskLevel, percent: number, s: Pick<StorageSettings, "warningPercent" | "criticalPercent">): DiskLevel {
  const reached: DiskLevel = percent >= s.criticalPercent ? 2 : percent >= s.warningPercent ? 1 : 0;
  if (reached >= current) return reached;
  const limit = current === 2 ? s.criticalPercent : s.warningPercent;
  return percent < limit - MARGIN ? reached : current;
}

const levels = new Map<string, { level: DiskLevel; pending: number }>();
let checking = false;

export async function checkDisks(log: Log): Promise<void> {
  if (checking) return;
  checking = true;
  try {
    const settings = storageSettings();
    for (const disk of await listDisks()) {
      const state = levels.get(disk.path) ?? { level: 0, pending: 0 };
      levels.set(disk.path, state);
      const level = nextLevel(state.level, disk.percent, settings);
      state.pending = level === state.level ? 0 : state.pending + 1;
      if (state.pending < CONFIRM_SAMPLES) continue;
      const worse = level > state.level;
      Object.assign(state, { level, pending: 0 });
      if (worse) await reportFullDisk(disk, level, settings, log);
      else await notify("info", `Disque ${disk.path} : de la place de nouveau`, `${describe(disk)}.`, log);
    }
  } catch (err) {
    log.warn(err, "contrôle de l'espace disque échoué");
  } finally {
    checking = false;
  }
}

const GB = 1e9;
export const formatGB = (bytes: number) => `${(bytes / GB).toFixed(1).replace(".", ",")} Go`;
const describe = (disk: StorageDisk) => `${disk.percent.toFixed(0)} % utilisés, ${formatGB(disk.totalBytes - disk.usedBytes)} libres`;

async function notify(level: "info" | "warning" | "critical", title: string, message: string, log: Log): Promise<void> {
  logEvent(level, title, message);
  await alertByEmail(title, message, log);
}

async function reportFullDisk(disk: StorageDisk, level: DiskLevel, settings: StorageSettings, log: Log): Promise<void> {
  const details: string[] = [];
  let current = disk;
  if (settings.autoClean) {
    const run = await cleanAutomatically("alert").catch((err: Error) => (log.warn(err, "nettoyage automatique échoué"), null));
    if (run) {
      details.push(`Le nettoyage automatique a rendu ${formatGB(run.freedBytes)}.`);
      current = (await listDisks()).find((d) => d.path === disk.path) ?? disk;
    }
  }
  const report = await storageReport().catch(() => null);
  if (report) {
    const images = report.images.filter((i) => i.usedBy === null).reduce((total, i) => total + i.uniqueBytes, 0);
    const volumes = report.volumes.reduce((total, v) => total + v.sizeBytes, 0);
    details.push(
      `Récupérable dans Admin Area > Stockage : ${formatGB(report.buildCacheReclaimable)} de cache de build, ${formatGB(images)} d'images inutilisées, ${formatGB(volumes)} de volumes orphelins (à vérifier un par un).`,
    );
  }
  const severity = level === 2 ? "critical" : "warning";
  const title = level === 2 ? `Disque ${disk.path} presque plein` : `Disque ${disk.path} au-dessus de ${settings.warningPercent} %`;
  await notify(severity, title, [`${describe(current)}.`, ...details].join("\n"), log);
}
