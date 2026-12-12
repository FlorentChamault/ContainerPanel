import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { ProjectGit, RepoCheck } from "@containerpanel/shared";
import { type GitAccess, gitInvocation } from "./gitAccess.js";

const execFileAsync = promisify(execFile);
const NETWORK_TIMEOUT_MS = 10 * 60_000;
const LOCAL: GitAccess = { type: "server" };

async function git(args: string[], options: { cwd?: string; access?: GitAccess; timeout?: number } = {}): Promise<string> {
  const { args: prefix, env } = gitInvocation(options.access ?? LOCAL);
  try {
    const { stdout } = await execFileAsync("git", [...prefix, ...args], {
      cwd: options.cwd,
      env,
      timeout: options.timeout ?? NETWORK_TIMEOUT_MS,
      maxBuffer: 64 * 1024 * 1024,
    });
    return stdout.trim();
  } catch (err) {
    const { killed, stderr, message } = err as { killed?: boolean; stderr?: string; message: string };
    throw friendlyGitError(killed ? "Le serveur Git n'a pas répondu à temps." : stderr?.trim() || message, options.access ?? LOCAL);
  }
}

const ACCESS_DENIED =
  /Permission denied|Could not read from remote repository|Authentication failed|could not read Username|Repository not found|repository '.*' not found|error: 40[13]|access denied/i;

const ACCESS_HINT: Record<GitAccess["type"], string> = {
  server: "Si le dépôt est privé, ajoutez-y la clé SSH du panel (lecture seule), ou choisissez une clé dédiée ou un jeton d'accès.",
  "deploy-key": "Vérifiez que la clé publique de ce projet est bien ajoutée aux clés de déploiement du dépôt.",
  token: "Vérifiez que le jeton n'a pas expiré et qu'il donne le droit de lire ce dépôt.",
};

function friendlyGitError(stderr: string, access: GitAccess): Error {
  const detail = stderr.split("\n").filter(Boolean).slice(-5).join("\n").slice(0, 800);
  if (ACCESS_DENIED.test(stderr)) return new Error(`Accès refusé par le dépôt Git, ou dépôt introuvable. ${ACCESS_HINT[access.type]}\n${detail}`);
  return new Error(detail);
}

// `--` : une adresse ne doit pas pouvoir passer pour une option de git.
export async function cloneRepo(repoUrl: string, targetDir: string, access: GitAccess): Promise<void> {
  await git(["clone", "--depth", "1", "--", repoUrl, targetDir], { access });
}

export async function checkRepo(repoUrl: string, access: GitAccess): Promise<RepoCheck> {
  try {
    const output = await git(["ls-remote", "--symref", "--", repoUrl, "HEAD"], { access, timeout: 30_000 });
    return { ok: true, branch: /^ref: refs\/heads\/(\S+)/m.exec(output)?.[1] ?? null, error: null };
  } catch (err) {
    return { ok: false, branch: null, error: (err as Error).message };
  }
}

export async function setRemoteUrl(dir: string, repoUrl: string): Promise<void> {
  await git(["remote", "set-url", "--", "origin", repoUrl], { cwd: dir });
}

export async function currentBranch(dir: string): Promise<string | null> {
  return git(["symbolic-ref", "--quiet", "--short", "HEAD"], { cwd: dir }).catch(() => null);
}

export async function currentCommit(dir: string): Promise<ProjectGit["commit"]> {
  try {
    const [sha, subject, author, date] = (await git(["log", "-1", "--format=%H%x00%s%x00%an%x00%cI"], { cwd: dir })).split("\0");
    return { sha, subject, author, date };
  } catch {
    return null;
  }
}

export async function isTracked(dir: string, path: string): Promise<boolean> {
  return git(["ls-files", "--error-unmatch", "--", path], { cwd: dir }).then(
    () => true,
    () => false,
  );
}

const lines = (output: string) => output.split("\0").filter(Boolean);

export const trackedFiles = async (dir: string, path: string) => lines(await git(["ls-files", "-z", "--", path], { cwd: dir }));

export const changedFiles = async (dir: string, from: string, to: string) =>
  lines(await git(["diff", "--name-only", "-z", from, to], { cwd: dir }));

// Rafraîchit un dépôt déjà cloné avec une sécurité stricte : refuse s'il y a
// des modifications locales non commitées, et refuse tout aussi strictement
// si la mise à jour n'est pas un simple fast-forward (dépôt local divergé) —
// jamais de rebase ni de merge automatique qui pourrait écraser du travail.
export async function pullRepo(dir: string, access: GitAccess): Promise<string> {
  const changes = (await git(["status", "--porcelain"], { cwd: dir })).split("\n").filter(Boolean);
  if (changes.length > 0) {
    const listed = changes.slice(0, 5).map((line) => line.trim().replace(/^\S+\s+/, ""));
    throw new Error(
      `Des fichiers ont été modifiés directement sur le serveur : ${listed.join(", ")}${changes.length > 5 ? ` et ${changes.length - 5} autre(s)` : ""}. ` +
        "Commitez-les ou mettez-les de côté (git stash) en SSH : la mise à jour est refusée pour ne pas les écraser.",
    );
  }
  try {
    return await git(["pull", "--ff-only"], { cwd: dir, access });
  } catch (err) {
    if (/not possible to fast-forward|diverg/i.test((err as Error).message)) {
      throw new Error(
        "Le dépôt local a divergé de la branche distante (pas de fast-forward possible) — mise à jour refusée " +
          "pour ne jamais écraser ou rebaser vos changements automatiquement. Résolvez manuellement en SSH.",
      );
    }
    throw err;
  }
}
