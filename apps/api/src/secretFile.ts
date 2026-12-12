import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

// Réglages contenant des secrets : un fichier JSON 0600 dans un dossier 0700,
// plutôt que la base SQLite (lisible par tous, ses copies de sauvegarde aussi).

// null si le fichier n'existe pas. Un fichier illisible ou corrompu lève :
// l'appelant ne doit jamais confondre « cassé » et « pas configuré ».
export function readSecretFile<T>(path: string): T | null {
  return existsSync(path) ? (JSON.parse(readFileSync(path, "utf-8")) as T) : null;
}

export function writeSecretFile(path: string, value: unknown): void {
  const dir = dirname(path);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  // Le dossier peut déjà exister avec des droits plus larges.
  chmodSync(dir, 0o700);
  const tmp = `${path}.tmp`;
  writeFileSync(tmp, JSON.stringify(value, null, 2) + "\n", { mode: 0o600 });
  renameSync(tmp, path);
}
