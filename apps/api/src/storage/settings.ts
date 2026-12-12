import { eq } from "drizzle-orm";
import { type CleanupRun, type StorageSettings, storageSettingsSchema } from "@containerpanel/shared";
import { config } from "../config.js";
import { db } from "../db/client.js";
import { settings } from "../db/schema.js";

const read = (key: string): unknown => db.select().from(settings).where(eq(settings.key, key)).get()?.value ?? null;
const write = (key: string, value: unknown) =>
  db.insert(settings).values({ key, value }).onConflictDoUpdate({ target: settings.key, set: { value } }).run();

// ALERT_DISK_THRESHOLD, seul réglage avant cette page, sert de seuil critique initial.
function defaults(): StorageSettings {
  const critical = Math.min(99, Math.max(51, Math.round(config.alertDiskThreshold) || 90));
  return { warningPercent: Math.max(50, critical - 10), criticalPercent: critical, autoClean: false, keepDays: 14, unusedImages: false };
}

export function storageSettings(): StorageSettings {
  const parsed = storageSettingsSchema.safeParse(read("storage"));
  return parsed.success ? parsed.data : defaults();
}
export const saveStorageSettings = (value: StorageSettings) => write("storage", value);

export const lastCleanup = () => read("storage.lastCleanup") as CleanupRun | null;
export const saveLastCleanup = (value: CleanupRun) => write("storage.lastCleanup", value);
