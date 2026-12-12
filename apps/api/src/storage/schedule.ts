import { eq } from "drizzle-orm";
import { db } from "../db/client.js";
import { settings } from "../db/schema.js";
import { cleanAutomatically } from "./clean.js";
import { storageSettings } from "./settings.js";

const TICK_MS = 10 * 60_000;
const KEY = "storage.lastScheduled";

// Après les sauvegardes de 3 h (réglage par défaut).
export function lastDue(now: Date): Date {
  const due = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 4, 30);
  if (due > now) due.setDate(due.getDate() - 1);
  return due;
}

const lastRun = () => new Date(String(db.select().from(settings).where(eq(settings.key, KEY)).get()?.value ?? 0));
export function markScheduled(date = new Date()): void {
  const value = date.toISOString();
  db.insert(settings).values({ key: KEY, value }).onConflictDoUpdate({ target: settings.key, set: { value } }).run();
}

export function startStorageCleaner(log: { warn: (obj: unknown, msg: string) => void }): void {
  setInterval(async () => {
    const now = new Date();
    if (!storageSettings().autoClean || lastRun() >= lastDue(now)) return;
    try {
      // null : une autre opération est en cours, nouvel essai au prochain passage.
      if ((await cleanAutomatically("schedule")) !== null) markScheduled(now);
    } catch (err) {
      markScheduled(now);
      log.warn(err, "nettoyage Docker planifié échoué");
    }
  }, TICK_MS).unref();
}
