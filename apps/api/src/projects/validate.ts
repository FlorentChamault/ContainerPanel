import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { LineCounter, parseDocument } from "yaml";
import type { FileCheck } from "@containerpanel/shared";
import { config } from "../config.js";
import { type ComposeConfigJson, composeFileExists, execDocker, readComposeFileRaw } from "./compose.js";

// Vérifie un .env ou un docker-compose.yml avant de l'enregistrer : rien n'est
// écrit dans le projet, tout se passe dans un dossier temporaire.

export function yamlError(content: string): string | null {
  const lines = new LineCounter();
  const error = parseDocument(content, { lineCounter: lines, prettyErrors: false }).errors[0];
  if (!error) return null;
  const { line, col } = lines.linePos(error.pos[0]);
  return `Ligne ${line}, colonne ${col} : ${error.message}`;
}

// Compose recopie des morceaux du .env dans ses erreurs (« unterminated quoted
// value "motdepasse… ») : on garde l'explication, pas la valeur.
export function composeError(stderr: string, paths: Record<string, string> = {}): string {
  let text = stderr
    .split("\n")
    .filter((line) => line.trim() && !/level=warning/.test(line))
    .join("\n")
    .replace(/(quoted value|near|character) ["'`][\s\S]*$/, "$1 (valeur masquée)");
  for (const [path, label] of Object.entries(paths)) text = text.replaceAll(path, label);
  return text.trim().slice(0, 1500) || "docker compose a refusé le fichier sans explication.";
}

export function composeWarnings(stderr: string, resolved: ComposeConfigJson | null): string[] {
  const unset = new Set([...stderr.matchAll(/\\"(\w+)\\" variable is not set/g)].map((m) => m[1]));
  const warnings = [...unset].map((name) => `La variable ${name} n'est pas définie : elle sera remplacée par une valeur vide.`);
  for (const [service, definition] of Object.entries(resolved?.services ?? {})) {
    for (const port of definition.ports ?? []) {
      if (!port.published || port.host_ip?.startsWith("127.") || port.host_ip === "::1") continue;
      warnings.push(
        `Le service ${service} publie le port ${port.published} sur toutes les interfaces : il est joignable depuis Internet sans passer par Caddy, même avec ufw. Écrivez "127.0.0.1:${port.published}:${port.target}" pour l'éviter.`,
      );
    }
  }
  return warnings;
}

async function run(args: string[], cwd: string, paths: Record<string, string>): Promise<{ stdout: string; stderr: string }> {
  try {
    return await execDocker(["compose", ...args], { cwd });
  } catch (err) {
    throw new Error(composeError((err as { stderr?: string }).stderr ?? (err as Error).message, paths));
  }
}

// `change` ne contient que le fichier modifié ; l'autre est lu dans le projet.
export async function checkProjectFiles(projectDir: string, change: { compose: string } | { env: string }): Promise<FileCheck> {
  const compose = "compose" in change ? change.compose : readComposeFileRaw(projectDir);
  if ("compose" in change) {
    const error = yamlError(compose);
    if (error) return { error, warnings: [] };
  }

  const tmp = await mkdtemp(join(config.dockerTmpDir, "check-"));
  try {
    const composePath = join(tmp, `${randomUUID()}.yml`);
    const envPath = join(tmp, ".env");
    const paths = { [composePath]: "docker-compose.yml", [envPath]: ".env", [join(projectDir, ".env")]: ".env" };
    const envArgs: string[] = [];
    if ("env" in change) {
      await writeFile(envPath, change.env, { mode: 0o600 });
      envArgs.push("--env-file", envPath);
      // Le .env seul : sa syntaxe doit être bonne même si le compose est cassé.
      await writeFile(composePath, "services:\n  check:\n    image: check\n");
      await run([...envArgs, "-f", composePath, "config", "--quiet"], tmp, paths);
      if (!composeFileExists(projectDir)) return { error: null, warnings: [] };
    }

    await writeFile(composePath, compose, { mode: 0o600 });
    const override = join(projectDir, "docker-compose.override.yml");
    const files = ["-f", composePath, ...(existsSync(override) ? ["-f", override] : [])];
    try {
      const { stdout, stderr } = await run([...envArgs, ...files, "--project-directory", projectDir, "config", "--format", "json"], projectDir, paths);
      return { error: null, warnings: composeWarnings(stderr, JSON.parse(stdout) as ComposeConfigJson) };
    } catch (err) {
      // Un .env bien écrit s'enregistre toujours : il peut être la première
      // moitié de la correction d'un docker-compose.yml qui ne passe plus.
      if ("env" in change) return { error: null, warnings: [`Avec ce .env, le docker-compose.yml est refusé : ${(err as Error).message}`] };
      throw err;
    }
  } catch (err) {
    return { error: (err as Error).message, warnings: [] };
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
}
