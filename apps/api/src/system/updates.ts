import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { and, eq } from "drizzle-orm";
import type { UpdateInfo } from "@containerpanel/shared";
import { config } from "../config.js";
import { db } from "../db/client.js";
import { currentSchemaVersion } from "../db/migrate.js";
import { events } from "../db/schema.js";

const execFileAsync = promisify(execFile);

// apps/api/{src,dist}/system/updates.{ts,js} → racine du dépôt d'installation.
export const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../../..");
// Même convention que scripts/update.sh (qui tourne en root et écrit ici) ;
// <install>/data est dans les ReadWritePaths du service.
const STATE_DIR = join(REPO_ROOT, "data", "update");
const REQUEST_FILE = join(STATE_DIR, "request");
const STATUS_FILE = join(STATE_DIR, "status.json");
const LOG_FILE = join(STATE_DIR, "update.log");
const LOG_TAIL_LINES = 200;

const UPDATE_UNIT = `${config.systemdUnitPrefix}-update.service`;
const TRIGGER_UNIT = `${config.systemdUnitPrefix}-update.path`;

const SEMVER_TAG = /^v(\d+)\.(\d+)\.(\d+)$/;

export const CURRENT_VERSION: string = JSON.parse(readFileSync(join(REPO_ROOT, "package.json"), "utf-8")).version;

function compareSemver(a: string, b: string): number {
  const pa = a.replace(/^v/, "").split(".").map(Number);
  const pb = b.replace(/^v/, "").split(".").map(Number);
  for (let i = 0; i < 3; i++) {
    if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return (pa[i] ?? 0) - (pb[i] ?? 0);
  }
  return 0;
}

interface CheckState {
  latestVersion: string | null;
  checkedAt: Date | null;
  checkError: string | null;
}
const checkState: CheckState = { latestVersion: null, checkedAt: null, checkError: null };
let checking: Promise<void> | null = null;

function shortError(err: unknown): string {
  const e = err as { stderr?: string; message?: string };
  const text = (e.stderr?.trim() || e.message || String(err)).split("\n").filter(Boolean);
  return (text.at(-1) ?? "erreur inconnue").slice(0, 300);
}

// Dernière version publiée = plus grand tag vX.Y.Z de l'origin. `git
// ls-remote` ne touche pas au dépôt local (rien à écrire, compatible avec
// ProtectSystem=strict) et marche quel que soit l'hébergeur git.
async function fetchLatestVersion(): Promise<string | null> {
  const { stdout } = await execFileAsync("git", ["ls-remote", "--tags", "--refs", "origin"], {
    cwd: REPO_ROOT,
    timeout: 20_000,
    env: {
      ...process.env,
      GIT_TERMINAL_PROMPT: "0",
      GIT_SSH_COMMAND: "ssh -o BatchMode=yes -o ConnectTimeout=10",
    },
  });
  const tags = stdout
    .split("\n")
    .map((line) => line.split("\t")[1]?.replace("refs/tags/", "") ?? "")
    .filter((tag) => SEMVER_TAG.test(tag));
  return tags.sort(compareSemver).at(-1) ?? null;
}

function notifyNewVersion(version: string): void {
  const title = `Mise à jour disponible : ${version}`;
  // Un seul event par version, même après des redémarrages du panel.
  const already = db.select({ id: events.id }).from(events).where(and(eq(events.level, "info"), eq(events.title, title))).get();
  if (already) return;
  db.insert(events)
    .values({
      id: randomUUID(),
      level: "info",
      title,
      message: `Version installée v${CURRENT_VERSION}. Mise à jour depuis Admin Area > Mises à jour.`,
      createdAt: new Date(),
    })
    .run();
}

export async function checkForUpdates(): Promise<void> {
  // Une seule vérification à la fois (bouton + minuterie).
  checking ??= (async () => {
    try {
      checkState.latestVersion = await fetchLatestVersion();
      checkState.checkError = null;
      if (checkState.latestVersion && compareSemver(checkState.latestVersion, CURRENT_VERSION) > 0) {
        notifyNewVersion(checkState.latestVersion);
      }
    } catch (err) {
      checkState.checkError = `Impossible de lister les versions publiées (git ls-remote origin) : ${shortError(err)}`;
    } finally {
      checkState.checkedAt = new Date();
      checking = null;
    }
  })();
  return checking;
}

export function startUpdateChecker(log: { info: (msg: string) => void; warn: (obj: unknown, msg: string) => void }): void {
  if (!config.updateCheckEnabled) {
    log.info("vérification des mises à jour désactivée (UPDATE_CHECK=false)");
    return;
  }
  const run = () =>
    checkForUpdates().then(() => {
      if (checkState.checkError) log.warn({ error: checkState.checkError }, "vérification des mises à jour échouée");
    });
  // Pas au démarrage même : laisse le panel finir de démarrer.
  setTimeout(run, 30_000).unref();
  setInterval(run, config.updateCheckIntervalMs).unref();
}

export async function unitProperty(unit: string, property: string): Promise<string> {
  try {
    const { stdout } = await execFileAsync("systemctl", ["show", "-p", property, "--value", unit], { timeout: 5000 });
    return stdout.trim();
  } catch {
    return "";
  }
}

function readRun(): UpdateInfo["run"] {
  try {
    return JSON.parse(readFileSync(STATUS_FILE, "utf-8")) as UpdateInfo["run"];
  } catch {
    return null;
  }
}

function readLogTail(): string {
  try {
    return readFileSync(LOG_FILE, "utf-8").split("\n").slice(-LOG_TAIL_LINES).join("\n").trimEnd();
  } catch {
    return "";
  }
}

export async function getUpdateInfo(): Promise<UpdateInfo> {
  const [triggerState, updateState] = await Promise.all([
    unitProperty(TRIGGER_UNIT, "ActiveState"),
    unitProperty(UPDATE_UNIT, "ActiveState"),
  ]);
  const latest = checkState.latestVersion;
  return {
    currentVersion: CURRENT_VERSION,
    schemaVersion: currentSchemaVersion(),
    checkEnabled: config.updateCheckEnabled,
    latestVersion: latest,
    updateAvailable: !!latest && compareSemver(latest, CURRENT_VERSION) > 0,
    checkedAt: checkState.checkedAt?.toISOString() ?? null,
    checkError: checkState.checkError,
    triggerInstalled: triggerState === "active",
    run: readRun(),
    pending: existsSync(REQUEST_FILE) || updateState === "activating" || updateState === "active",
    logTail: readLogTail(),
  };
}

export class UpdateRequestError extends Error {}

// Le panel ne lance rien lui-même (NoNewPrivileges : pas de sudo possible) :
// il dépose une demande que containerpanel-update.path transmet à systemd.
export async function requestUpdate(): Promise<void> {
  const info = await getUpdateInfo();
  if (!info.triggerInstalled) {
    throw new UpdateRequestError(
      "Le déclencheur de mise à jour (containerpanel-update.path) n'est pas installé ou pas actif sur ce serveur : relancez scripts/install.sh, ou mettez à jour en ligne de commande (sudo scripts/update.sh). Voir docs/updates.md.",
    );
  }
  if (info.pending) throw new UpdateRequestError("Une mise à jour est déjà en cours.");
  if (!info.updateAvailable) throw new UpdateRequestError("Aucune nouvelle version à installer.");

  mkdirSync(STATE_DIR, { recursive: true });
  writeFileSync(REQUEST_FILE, JSON.stringify({ requestedAt: new Date().toISOString(), target: info.latestVersion }) + "\n");
}
