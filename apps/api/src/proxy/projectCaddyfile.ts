import { appendFileSync, chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

// Nom du fichier Caddy propre à chaque projet, à la racine de son dossier —
// volontairement pas "Caddyfile" : un dépôt cloné peut déjà en versionner un
// (pour son propre usage), qu'on ne doit ni écraser ni importer par erreur.
export const PROJECT_CADDYFILE = "containerpanel.caddy";

// Chemin absolu : il est écrit tel quel dans une directive `import` du
// Caddyfile principal, résolue par le processus Caddy (autre cwd que l'API).
export function projectCaddyfilePath(projectDir: string): string {
  return resolve(join(projectDir, PROJECT_CADDYFILE));
}

export function readProjectCaddyfile(projectDir: string): string {
  const path = projectCaddyfilePath(projectDir);
  return existsSync(path) ? readFileSync(path, "utf-8") : "";
}

// Si le dossier du projet est un clone git, le fichier est ajouté à
// .git/info/exclude (local, jamais commité) — sinon il apparaîtrait comme
// fichier non suivi dans `git status --porcelain` et pullRepo refuserait
// tout rafraîchissement du dépôt.
function excludeFromGit(projectDir: string): void {
  const excludePath = join(projectDir, ".git", "info", "exclude");
  if (!existsSync(join(projectDir, ".git", "info"))) return;
  const current = existsSync(excludePath) ? readFileSync(excludePath, "utf-8") : "";
  if (current.split("\n").some((line) => line.trim() === `/${PROJECT_CADDYFILE}`)) return;
  appendFileSync(excludePath, `${current && !current.endsWith("\n") ? "\n" : ""}/${PROJECT_CADDYFILE}\n`);
}

// Lisible par tous : c'est l'utilisateur système `caddy` qui le lit, pas
// celui du panel (chmod explicite, le mode de writeFileSync ne s'applique
// qu'à la création et reste soumis à l'umask).
export function writeProjectCaddyfile(projectDir: string, content: string): void {
  const path = projectCaddyfilePath(projectDir);
  writeFileSync(path, content);
  chmodSync(path, 0o644);
  excludeFromGit(projectDir);
}
