import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { config } from "../config.js";
import { db } from "../db/client.js";
import { projects } from "../db/schema.js";
import { resolveProjectDir } from "../projects/paths.js";
import { adaptCaddyfile, loadFullConfig } from "./caddy.js";
import { projectCaddyfilePath, readProjectCaddyfile, writeProjectCaddyfile } from "./projectCaddyfile.js";

// Le Caddyfile principal (/etc/caddy/Caddyfile) importe le fichier Caddy de
// chaque projet (data/projects/.../containerpanel.caddy) via une ligne
// `import <chemin absolu>`. Ces lignes vivent dans un bloc délimité par des
// marqueurs, régénéré entièrement depuis la DB à chaque changement (création,
// suppression, déplacement d'un projet, édition de sa config) — tout le reste
// du fichier appartient à l'admin et n'est jamais touché. Caddy relit donc
// lui-même tous les fichiers au démarrage/reload : plus aucune route injectée
// dynamiquement à réappliquer après un restart.
const BLOCK_START = "# >>> ContainerPanel : imports des projets (bloc géré automatiquement, ne pas éditer) >>>";
const BLOCK_END = "# <<< ContainerPanel <<<";

function renderImportsBlock(): string {
  const lines = db
    .select()
    .from(projects)
    .all()
    .map((project) => projectCaddyfilePath(resolveProjectDir(project)))
    // Un import vers un fichier absent fait échouer toute la config Caddy.
    .filter((path) => existsSync(path))
    .sort()
    .map((path) => `import ${path}`);
  return [BLOCK_START, ...lines, BLOCK_END].join("\n");
}

// Remplace le bloc géré s'il existe déjà, sinon l'ajoute en fin de fichier.
export function withProjectImports(caddyfile: string): string {
  const block = renderImportsBlock();
  const start = caddyfile.indexOf(BLOCK_START);
  const end = caddyfile.indexOf(BLOCK_END, start);
  if (start !== -1 && end !== -1) {
    return caddyfile.slice(0, start) + block + caddyfile.slice(end + BLOCK_END.length);
  }
  return `${caddyfile.trimEnd()}\n\n${block}\n`;
}

// Toutes les écritures de Caddyfile passent par cette file d'attente : deux
// requêtes concurrentes (ex. sauvegarde de deux projets) ne doivent jamais
// entrelacer leurs lecture/validation/écriture du même fichier.
let queue: Promise<unknown> = Promise.resolve();
function serialized<T>(fn: () => Promise<T>): Promise<T> {
  const run = queue.then(fn, fn);
  queue = run.catch(() => {});
  return run;
}

// Valide (via /adapt — rien n'est écrit si la config est invalide), persiste
// le Caddyfile principal puis bascule la config vivante via /load.
async function applyMainCaddyfile(content: string): Promise<void> {
  const adapted = await adaptCaddyfile(content);
  writeFileSync(config.caddyfilePath, content);
  await loadFullConfig(adapted);
}

// Régénère le bloc d'imports du Caddyfile principal et recharge Caddy —
// à appeler après tout changement qui affecte la liste ou l'emplacement des
// fichiers Caddy de projets.
export function syncCaddyImports(): Promise<void> {
  return serialized(() => applyMainCaddyfile(withProjectImports(readFileSync(config.caddyfilePath, "utf-8"))));
}

// Sauvegarde du Caddyfile principal depuis l'éditeur global (Admin Area) :
// le bloc d'imports y est réimposé tel que la DB le décrit, même si l'admin
// l'a modifié ou supprimé dans l'éditeur.
export function saveMainCaddyfile(content: string): Promise<void> {
  return serialized(() => applyMainCaddyfile(withProjectImports(content)));
}

// Écrit le fichier Caddy d'un projet puis valide la config complète ; en cas
// d'échec (erreur de syntaxe, domaine déjà déclaré ailleurs...), l'ancien
// contenu est restauré pour ne jamais laisser sur disque un fichier qui
// casserait le prochain redémarrage de Caddy.
export function saveProjectCaddyfile(projectDir: string, content: string): Promise<void> {
  return serialized(async () => {
    const previous = readProjectCaddyfile(projectDir);
    writeProjectCaddyfile(projectDir, content);
    try {
      await applyMainCaddyfile(withProjectImports(readFileSync(config.caddyfilePath, "utf-8")));
    } catch (err) {
      writeProjectCaddyfile(projectDir, previous);
      throw err;
    }
  });
}
