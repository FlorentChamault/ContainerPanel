import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { config } from "../config.js";

const keyPath = join(config.sshDir, "id_ed25519");

// Stockées dans le dossier de données du panel plutôt que dans le $HOME de
// l'utilisateur système, pour ne pas dépendre de comment systemd résout HOME.
export function generateSshKey(path: string, comment: string): void {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  execFileSync("ssh-keygen", ["-q", "-t", "ed25519", "-N", "", "-f", path, "-C", comment]);
}

// Clé commune à tout le panel, à ajouter comme « Deploy Key » (lecture seule) sur
// les dépôts privés. GitHub refuse la même clé sur deux dépôts : un projet peut
// avoir la sienne (projects/gitAccess.ts).
export function ensureSshKey(): string {
  if (!existsSync(`${keyPath}.pub`)) generateSshKey(keyPath, "containerpanel");
  return keyPath;
}

export function getSshPublicKey(): string {
  return readFileSync(`${ensureSshKey()}.pub`, "utf-8").trim();
}

export function sshCommand(key: string): string {
  return [
    `ssh -i "${key}" -o IdentitiesOnly=yes -o BatchMode=yes -o ConnectTimeout=15`,
    `-o "UserKnownHostsFile=${config.sshDir}/known_hosts" -o StrictHostKeyChecking=accept-new`,
  ].join(" ");
}
