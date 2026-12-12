import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { excludeFromGit } from "../projects/gitExclude.js";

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

// Lisible par tous : c'est l'utilisateur système `caddy` qui le lit, pas
// celui du panel (chmod explicite, le mode de writeFileSync ne s'applique
// qu'à la création et reste soumis à l'umask).
export function writeProjectCaddyfile(projectDir: string, content: string): void {
  const path = projectCaddyfilePath(projectDir);
  writeFileSync(path, content);
  chmodSync(path, 0o644);
  excludeFromGit(projectDir, PROJECT_CADDYFILE);
}
