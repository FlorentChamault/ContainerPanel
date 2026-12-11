import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { config } from "../config.js";

const sshDir = join(dirname(config.databasePath), "ssh");
const keyPath = join(sshDir, "id_ed25519");

// Une seule paire de clés pour tout le panel (comme une clé de déploiement
// CI classique) — stockée dans le dossier de données du panel plutôt que
// dans le $HOME de l'utilisateur système, pour ne pas dépendre de comment
// systemd résout HOME. À ajouter comme "Deploy Key" (lecture seule) sur
// chaque dépôt Git privé à cloner — pas besoin de rendre le dépôt public.
export function ensureSshKey(): string {
  if (!existsSync(`${keyPath}.pub`)) {
    mkdirSync(sshDir, { recursive: true, mode: 0o700 });
    execFileSync("ssh-keygen", ["-t", "ed25519", "-N", "", "-f", keyPath, "-C", "containerpanel"]);
  }
  return keyPath;
}

export function getSshPublicKey(): string {
  ensureSshKey();
  return readFileSync(`${keyPath}.pub`, "utf-8").trim();
}

export function gitSshCommand(): string {
  const key = ensureSshKey();
  return `ssh -i ${key} -o IdentitiesOnly=yes -o UserKnownHostsFile=${sshDir}/known_hosts -o StrictHostKeyChecking=accept-new`;
}
