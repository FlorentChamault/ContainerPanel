import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { gitSshCommand } from "../system/ssh.js";

const execFileAsync = promisify(execFile);

function friendlyGitError(err: unknown): Error {
  const message = (err as Error).message;
  if (/Permission denied \(publickey\)/.test(message) || /Could not read from remote repository/.test(message)) {
    return new Error(
      "Accès refusé par le dépôt Git (SSH). Ajoutez la clé publique du serveur comme Deploy Key " +
        "(lecture seule) sur ce dépôt — voir Réglages > Clé SSH du serveur.",
    );
  }
  return err as Error;
}

export async function cloneRepo(repoUrl: string, targetDir: string): Promise<void> {
  try {
    await execFileAsync("git", ["clone", "--depth", "1", repoUrl, targetDir], {
      env: { ...process.env, GIT_SSH_COMMAND: gitSshCommand() },
    });
  } catch (err) {
    throw friendlyGitError(err);
  }
}

// Rafraîchit un dépôt déjà cloné avec une sécurité stricte : refuse s'il y a
// des modifications locales non commitées, et refuse tout aussi strictement
// si la mise à jour n'est pas un simple fast-forward (dépôt local divergé) —
// jamais de rebase ni de merge automatique qui pourrait écraser du travail.
export async function pullRepo(dir: string): Promise<string> {
  const { stdout: statusOut } = await execFileAsync("git", ["status", "--porcelain"], { cwd: dir });
  if (statusOut.trim()) {
    throw new Error(
      "Des modifications locales non commitées existent dans ce dossier — résolvez-les (commit ou stash en SSH) avant de rafraîchir.",
    );
  }

  try {
    const { stdout } = await execFileAsync("git", ["pull", "--ff-only"], {
      cwd: dir,
      env: { ...process.env, GIT_SSH_COMMAND: gitSshCommand() },
    });
    return stdout.trim();
  } catch (err) {
    const message = (err as Error).message;
    if (/not possible to fast-forward/i.test(message) || /diverged/i.test(message)) {
      throw new Error(
        "Le dépôt local a divergé de la branche distante (pas de fast-forward possible) — mise à jour refusée " +
          "pour ne jamais écraser ou rebaser vos changements automatiquement. Résolvez manuellement en SSH.",
      );
    }
    throw friendlyGitError(err);
  }
}
