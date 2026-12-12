import { randomBytes, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import type { GitAccessInput, GitKey, RepoAccess } from "@containerpanel/shared";
import { config } from "../config.js";
import { readSecretFile, writeSecretFile } from "../secretFile.js";
import { ensureSshKey, generateSshKey, sshCommand } from "../system/ssh.js";
import { commandEnv } from "./dockerEnv.js";

// Accès d'un projet à son dépôt, et secret de son webhook. Rien de tout ça n'est
// écrit dans la base, dans .git/config ni dans une ligne de commande.

export type GitAccess =
  | { type: "server" }
  | { type: "deploy-key"; keyId: string }
  // `origin` : le jeton n'est jamais présenté à un autre serveur.
  | { type: "token"; origin: string; username: string; token: string };

interface ProjectGitSecrets {
  access: GitAccess;
  webhookSecret: string | null;
}

const NO_SECRETS: ProjectGitSecrets = { access: { type: "server" }, webhookSecret: null };
const secretsDir = join(config.secretsDir, "git");
const keysDir = join(config.sshDir, "projects");
const secretsPath = (projectId: string) => join(secretsDir, `${projectId}.json`);
const keyPath = (keyId: string) => join(keysDir, keyId);

export function readGitSecrets(projectId: string): ProjectGitSecrets {
  return readSecretFile<ProjectGitSecrets>(secretsPath(projectId)) ?? NO_SECRETS;
}

export function writeGitSecrets(projectId: string, change: Partial<ProjectGitSecrets>): void {
  writeSecretFile(secretsPath(projectId), { ...readGitSecrets(projectId), ...change });
  removeUnusedKeys();
}

export function deleteGitSecrets(projectId: string): void {
  rmSync(secretsPath(projectId), { force: true });
  removeUnusedKeys();
}

export const newWebhookSecret = () => randomBytes(32).toString("hex");

// --- Clés propres à un projet ---

// Créée avant le projet : elle doit être ajoutée au dépôt avant le clone.
export function createGitKey(): GitKey {
  removeUnusedKeys();
  const id = randomUUID();
  generateSshKey(keyPath(id), "containerpanel-projet");
  return { id, publicKey: gitPublicKey(id) };
}

export function gitPublicKey(keyId: string): string {
  return readFileSync(`${keyPath(keyId)}.pub`, "utf-8").trim();
}

const UNUSED_KEY_TTL_MS = 7 * 24 * 60 * 60 * 1000;

// Clés d'un formulaire abandonné, ou d'un projet supprimé ou passé à un autre
// accès. Le délai laisse le temps de faire ajouter la clé par quelqu'un d'autre.
function removeUnusedKeys(): void {
  if (!existsSync(keysDir)) return;
  mkdirSync(secretsDir, { recursive: true, mode: 0o700 });
  const used = new Set<string>();
  try {
    for (const file of readdirSync(secretsDir).filter((f) => f.endsWith(".json"))) {
      const { access } = readSecretFile<ProjectGitSecrets>(join(secretsDir, file))!;
      if (access.type === "deploy-key") used.add(access.keyId);
    }
  } catch {
    // Un fichier illisible : on ne sait plus quelles clés servent, on n'efface rien.
    return;
  }
  for (const file of readdirSync(keysDir)) {
    const path = join(keysDir, file);
    if (!used.has(file.replace(/\.pub$/, "")) && Date.now() - statSync(path).mtimeMs > UNUSED_KEY_TTL_MS) rmSync(path, { force: true });
  }
}

// --- Utilisation ---

export function resolveAccess({ repoUrl, access }: RepoAccess): GitAccess {
  if (access.type === "token") {
    return { type: "token", origin: new URL(repoUrl).origin, username: access.username || "oauth2", token: access.token };
  }
  if (access.type === "deploy-key" && !existsSync(keyPath(access.keyId))) {
    throw new Error("Cette clé de déploiement n'existe plus : générez-en une autre.");
  }
  return access;
}

export const accessSummary = (access: GitAccess): { type: GitAccessInput["type"]; publicKey: string | null; username: string | null } => ({
  type: access.type,
  publicKey: access.type === "deploy-key" ? gitPublicKey(access.keyId) : null,
  username: access.type === "token" ? access.username : null,
});

// Répond à git à la place d'un humain. Le jeton est lu dans l'environnement : la
// ligne de commande, elle, est visible de tous les utilisateurs du serveur.
const CREDENTIAL_HELPER = '!f() { [ "$1" = get ] && printf "username=%s\\npassword=%s\\n" "$CP_GIT_USERNAME" "$CP_GIT_TOKEN"; }; f';

// Arguments à placer avant la sous-commande git, et environnement.
export function gitInvocation(access: GitAccess): { args: string[]; env: NodeJS.ProcessEnv } {
  const env: NodeJS.ProcessEnv = {
    ...commandEnv(),
    // Messages en anglais (git.ts en reconnaît certains), jamais de question.
    LC_ALL: "C",
    GIT_TERMINAL_PROMPT: "0",
    GIT_SSH_COMMAND: sshCommand(access.type === "deploy-key" ? keyPath(access.keyId) : ensureSshKey()),
  };
  // Oublie d'abord les identifiants configurés ailleurs sur le serveur.
  const args = ["-c", "credential.helper="];
  if (access.type === "token") {
    args.push("-c", `credential.${access.origin}.helper=${CREDENTIAL_HELPER}`);
    Object.assign(env, { CP_GIT_USERNAME: access.username, CP_GIT_TOKEN: access.token });
  }
  return { args, env };
}
