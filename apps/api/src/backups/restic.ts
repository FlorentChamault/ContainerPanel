import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { promisify } from "node:util";
import { CLOUD_PROVIDERS } from "@containerpanel/shared";
import { config } from "../config.js";
import { dockerEnv } from "../projects/dockerEnv.js";
import { cloudImage, rcloneEnv } from "./rclone.js";
import { type Destination, isCloud } from "./store.js";

const execFileAsync = promisify(execFile);

// restic tourne dans un conteneur éphémère, pour deux raisons : rien à installer
// sur l'hôte, et lire/écrire les volumes Docker demande root, que le panel n'a
// pas (NoNewPrivileges) mais que le conteneur a sur ce qu'on lui monte.

const CONTAINER_LABEL = `containerpanel.backup=${config.systemdUnitPrefix}`;
export const CACHE_VOLUME = `${config.systemdUnitPrefix}_restic_cache`;
// Nom d'hôte fixe : celui d'un conteneur change à chaque exécution, et restic
// s'en sert pour regrouper les snapshots et retrouver le précédent.
const HOST = "containerpanel";

// Codes de sortie documentés de restic.
const EXIT_PARTIAL = 3;
const EXIT_NO_REPOSITORY = 10;
const EXIT_LOCKED = 11;
const EXIT_WRONG_PASSWORD = 12;

export class ResticError extends Error {
  constructor(
    message: string,
    public exitCode: number | null,
  ) {
    super(message);
  }
}

export interface Mount {
  type: "bind" | "volume";
  source: string;
  target: string;
  readonly: boolean;
}

function mountArgs(mounts: Mount[]): string[] {
  // --mount et pas -v : échoue si un dossier source n'existe pas, au lieu de le
  // créer vide (disque de sauvegarde non monté, volume absent…).
  return mounts.flatMap((m) => [
    "--mount",
    `type=${m.type},src=${m.source},dst=${m.target}${m.readonly ? ",readonly" : ""}`,
  ]);
}

function errorMessage(err: { stderr?: string; message: string; code?: unknown }, destination: Destination): string {
  if (err.code === EXIT_NO_REPOSITORY) {
    return destination.type === "local"
      ? `Aucun dépôt de sauvegarde dans ${destination.path} (disque démonté ou dossier vidé ?).`
      : `Aucun dépôt de sauvegarde à cet emplacement${isCloud(destination) ? ` (dossier « ${destination.folder} » supprimé ?)` : " du bucket"}.`;
  }
  if (err.code === EXIT_WRONG_PASSWORD) return "Mot de passe du dépôt incorrect.";
  if (isCloud(destination) && /invalid_grant|invalid_client|unauthorized_client|expired_access_token|invalid_access_token/.test(err.stderr ?? "")) {
    return `${CLOUD_PROVIDERS[destination.type].label} refuse l'accès du panel (autorisation expirée ou retirée). Utilisez « Reconnecter » dans Admin Area > Backups.`;
  }
  if (err.code === EXIT_LOCKED) return "Dépôt verrouillé par une autre opération.";
  if (destination.type === "local" && err.stderr?.includes(`bind source path does not exist: ${destination.path}`)) {
    return `Le dossier ${destination.path} n'existe pas sur le serveur (disque démonté ?). Créez-le d'abord.`;
  }
  const lines = (err.stderr || err.message).split("\n").filter((l) => l.trim());
  // Avec --json, restic écrit aussi ses erreurs en JSON.
  const last = lines
    .map((l) => {
      try {
        const j = JSON.parse(l) as { message?: string; error?: { message?: string } };
        return j.message ?? j.error?.message ?? l;
      } catch {
        return l;
      }
    })
    // Essais successifs de la même erreur : n'en garder que la cause.
    .map((l) => l.replace(/^.*returned error, retrying after [^:]*: (\w+: )?/, ""));
  return [...new Set(last)].slice(-3).join(" ").slice(0, 600);
}

interface RunOptions {
  mounts?: Mount[];
  // Commande shell à la place de `restic <args>` ; les args deviennent $1, $2…
  shell?: string;
  allowPartial?: boolean;
  timeoutMs?: number;
}

// restic réessaie pendant ~15 min sur une erreur S3, même définitive (clé
// refusée). Bien pour une sauvegarde nocturne, pas quand quelqu'un attend.
const INTERACTIVE_TIMEOUT_MS = 30_000;
// Google Drive et Dropbox répondent bien plus lentement, et créer un dépôt y
// demande plus de 250 dossiers, un par un.
const CLOUD_TIMEOUT_MS = 2 * 60_000;
const CLOUD_INIT_TIMEOUT_MS = 10 * 60_000;
const CLOUD_PROBE = "rclone lsf destination: --max-depth 1 --retries 1 --low-level-retries 3 >/dev/null || exit 90";
const interactiveTimeout = (destination: Destination) => (isCloud(destination) ? CLOUD_TIMEOUT_MS : INTERACTIVE_TIMEOUT_MS);

async function runRestic(
  destination: Destination,
  args: string[],
  { mounts = [], shell, allowPartial = false, timeoutMs }: RunOptions = {},
): Promise<{ stdout: string; partial: boolean }> {
  const env: Record<string, string | undefined> = {
    ...dockerEnv,
    RESTIC_PASSWORD: destination.password,
    RESTIC_PROGRESS_FPS: "0.01",
  };
  // `-e NOM` sans valeur : docker la lit dans son environnement, les secrets
  // n'apparaissent donc pas dans la ligne de commande (visible via ps).
  const envNames = ["RESTIC_PASSWORD", "RESTIC_PROGRESS_FPS", "RESTIC_REPOSITORY"];
  let image = config.resticImage;
  const allMounts: Mount[] = [...mounts, { type: "volume", source: CACHE_VOLUME, target: "/cache", readonly: false }];

  if (destination.type === "local") {
    env.RESTIC_REPOSITORY = "/repo";
    allMounts.push({ type: "bind", source: destination.path, target: "/repo", readonly: false });
  } else if (isCloud(destination)) {
    image = await cloudImage();
    env.RESTIC_REPOSITORY = `rclone:destination:${destination.folder}`;
    // Moins de fichiers, plus gros : ces services limitent surtout leur nombre.
    env.RESTIC_PACK_SIZE = "64";
    env.RCLONE_LOG_LEVEL = "ERROR";
    const rclone = rcloneEnv(destination);
    Object.assign(env, rclone);
    envNames.push("RESTIC_PACK_SIZE", "RCLONE_LOG_LEVEL", ...Object.keys(rclone));
  } else {
    env.RESTIC_REPOSITORY = `s3:${destination.endpoint}/${[destination.bucket, destination.prefix].filter(Boolean).join("/")}`;
    env.AWS_ACCESS_KEY_ID = destination.accessKeyId;
    env.AWS_SECRET_ACCESS_KEY = destination.secretAccessKey;
    envNames.push("AWS_ACCESS_KEY_ID", "AWS_SECRET_ACCESS_KEY");
    if (destination.region) {
      env.AWS_DEFAULT_REGION = destination.region;
      envNames.push("AWS_DEFAULT_REGION");
    }
  }

  // Avec Google Drive et Dropbox, restic réessaie longtemps un accès refusé et n'en
  // donne pas la raison : rclone teste d'abord la connexion, en une seconde.
  const script = isCloud(destination) ? `${CLOUD_PROBE}\n${shell ?? 'exec restic "$@"'}` : shell;
  const command = script ? ["--entrypoint", "sh", image, "-ec", script, "sh", ...args] : [image, ...args];

  const containerName = `${config.systemdUnitPrefix}-restic-${randomUUID().slice(0, 8)}`;
  let timedOut = false;
  // On arrête le conteneur, pas le client docker : lui seul s'arrêter laisserait
  // restic tourner en arrière-plan.
  const timer =
    timeoutMs &&
    setTimeout(() => {
      timedOut = true;
      execFileAsync("docker", ["rm", "-f", containerName], { env: dockerEnv }).catch(() => {});
    }, timeoutMs);

  try {
    const { stdout } = await execFileAsync(
      "docker",
      [
        "run",
        "--rm",
        "--name",
        containerName,
        "--label",
        CONTAINER_LABEL,
        "--hostname",
        HOST,
        ...(destination.type === "local" ? ["--network", "none"] : []),
        ...envNames.flatMap((name) => ["-e", name]),
        "-e",
        "RESTIC_CACHE_DIR=/cache",
        ...mountArgs(allMounts),
        ...command,
      ],
      { env, maxBuffer: 256 * 1024 * 1024 },
    );
    return { stdout, partial: false };
  } catch (err) {
    const e = err as { code?: unknown; stdout?: string; stderr?: string; message: string };
    if (allowPartial && e.code === EXIT_PARTIAL) return { stdout: e.stdout ?? "", partial: true };
    const detail = errorMessage(e, destination);
    if (timedOut) throw new ResticError(`La destination ne répond pas correctement après ${timeoutMs! / 1000} s. ${detail}`, null);
    throw new ResticError(detail, typeof e.code === "number" ? e.code : null);
  } finally {
    clearTimeout(timer);
  }
}

// Crée le dépôt s'il n'existe pas, sinon vérifie que le mot de passe l'ouvre.
// Appelé uniquement à l'ajout d'une destination : si le dépôt disparaît plus
// tard, une sauvegarde doit échouer bruyamment, pas repartir de zéro.
export async function openOrInitRepository(destination: Destination): Promise<"opened" | "created"> {
  try {
    await runRestic(destination, ["cat", "config"], { timeoutMs: interactiveTimeout(destination) });
    return "opened";
  } catch (err) {
    if (!(err instanceof ResticError) || err.exitCode !== EXIT_NO_REPOSITORY) throw err;
  }
  await runRestic(destination, ["init"], { timeoutMs: isCloud(destination) ? CLOUD_INIT_TIMEOUT_MS : INTERACTIVE_TIMEOUT_MS });
  return "created";
}

export async function checkRepository(destination: Destination): Promise<void> {
  await runRestic(destination, ["cat", "config"], { timeoutMs: interactiveTimeout(destination) });
}

export interface BackupSummary {
  snapshotId: string;
  bytesTotal: number;
  bytesAdded: number;
  partial: boolean;
}

export async function resticBackup(
  destination: Destination,
  params: { tags: string[]; mounts: Mount[]; excludes: string[] },
): Promise<BackupSummary> {
  const { stdout, partial } = await runRestic(
    destination,
    [
      "backup",
      "/backup",
      "--json",
      "--host",
      HOST,
      "--retry-lock",
      "5m",
      ...params.tags.flatMap((t) => ["--tag", t]),
      ...params.excludes.flatMap((e) => ["--exclude", e]),
    ],
    { mounts: params.mounts, allowPartial: true },
  );
  for (const line of stdout.trim().split("\n").reverse()) {
    const entry = JSON.parse(line) as Record<string, unknown>;
    if (entry.message_type !== "summary") continue;
    return {
      snapshotId: String(entry.snapshot_id),
      bytesTotal: Number(entry.total_bytes_processed ?? 0),
      bytesAdded: Number(entry.data_added_packed ?? entry.data_added ?? 0),
      partial,
    };
  }
  throw new ResticError("restic n'a pas confirmé la création de la sauvegarde.", null);
}

export interface ResticSnapshot {
  id: string;
  time: string;
  tags?: string[];
  summary?: { total_bytes_processed?: number };
}

export async function listSnapshots(destination: Destination, tag: string): Promise<ResticSnapshot[]> {
  const { stdout } = await runRestic(destination, ["snapshots", "--json", "--no-lock", "--tag", tag], { timeoutMs: interactiveTimeout(destination) });
  return JSON.parse(stdout) as ResticSnapshot[];
}

export async function dumpFile(destination: Destination, snapshotId: string, path: string): Promise<string> {
  return (await runRestic(destination, ["dump", "--no-lock", snapshotId, path], { timeoutMs: interactiveTimeout(destination) })).stdout;
}

// Restaure un sous-dossier du snapshot dans un montage. `mirror` supprime ce qui
// n'est pas dans la sauvegarde (volumes) ; sans lui, les fichiers en plus restent.
export async function restoreSubtree(
  destination: Destination,
  params: { snapshotId: string; subtree: string; mount: Omit<Mount, "target" | "readonly">; mirror: boolean; chown?: { fromUid: number; uid: number; gid: number } },
): Promise<void> {
  const mounts: Mount[] = [{ ...params.mount, target: "/restore", readonly: false }];
  const source = `${params.snapshotId}:${params.subtree}`;
  const restore = `restic restore "$1" --target /restore --retry-lock 5m ${params.mirror ? "--delete" : ""} >/dev/null`;
  // Serveur différent : l'utilisateur du panel peut avoir un autre uid.
  const chown = params.chown ? ` && find /restore -uid "$2" -exec chown -h "$3" {} +` : "";
  const args = params.chown ? [source, String(params.chown.fromUid), `${params.chown.uid}:${params.chown.gid}`] : [source];
  await runRestic(destination, args, { mounts, shell: restore + chown });
}

// Extrait les dumps dans un dossier lisible par le panel (restic écrit en root).
export async function extractDumps(destination: Destination, snapshotId: string, stagingDir: string): Promise<void> {
  await runRestic(destination, [`${snapshotId}:/backup/dumps`, `${process.getuid!()}:${process.getgid!()}`], {
    mounts: [{ type: "bind", source: stagingDir, target: "/restore", readonly: false }],
    shell: 'restic restore "$1" --target /restore --retry-lock 5m >/dev/null && chown -R "$2" /restore',
  });
}

export interface Retention {
  keepLast: number;
  keepDaily: number;
  keepWeekly: number;
  keepMonthly: number;
}

export async function forgetSnapshots(destination: Destination, tag: string, keep: Retention): Promise<void> {
  const flags = [
    ["--keep-last", keep.keepLast],
    ["--keep-daily", keep.keepDaily],
    ["--keep-weekly", keep.keepWeekly],
    ["--keep-monthly", keep.keepMonthly],
  ] as const;
  const active = flags.filter(([, n]) => n > 0).flatMap(([flag, n]) => [flag, String(n)]);
  if (active.length === 0) return; // jamais de forget sans règle : il supprimerait tout
  await runRestic(destination, ["forget", "--tag", tag, "--group-by", "host", "--retry-lock", "5m", ...active]);
}

export async function pruneRepository(destination: Destination): Promise<void> {
  await runRestic(destination, ["prune", "--retry-lock", "5m"]);
}

// Conteneurs restic laissés par un arrêt brutal du panel.
export async function removeOrphanContainers(): Promise<void> {
  const { stdout } = await execFileAsync("docker", ["ps", "-aq", "--filter", `label=${CONTAINER_LABEL}`], { env: dockerEnv });
  const ids = stdout.split("\n").filter(Boolean);
  if (ids.length > 0) await execFileAsync("docker", ["rm", "-f", ...ids], { env: dockerEnv });
}
