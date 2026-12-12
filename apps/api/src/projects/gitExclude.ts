import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

// Fichiers que le panel ajoute à un clone git : notés dans .git/info/exclude
// (local, jamais commité), sinon pullRepo verrait un dossier modifié et
// refuserait toute mise à jour. Sans effet sur un fichier suivi par le dépôt.
export function excludeFromGit(projectDir: string, path: string): void {
  const info = join(projectDir, ".git", "info");
  if (!existsSync(info)) return;
  const file = join(info, "exclude");
  const current = existsSync(file) ? readFileSync(file, "utf-8") : "";
  if (current.split("\n").some((line) => line.trim() === `/${path}`)) return;
  appendFileSync(file, `${current && !current.endsWith("\n") ? "\n" : ""}/${path}\n`);
}
