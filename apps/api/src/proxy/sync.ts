import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { config } from "../config.js";
import { db } from "../db/client.js";
import { projects } from "../db/schema.js";
import { resolveProjectDir } from "../projects/paths.js";
import { type AdaptedConfig, adaptCaddyfile, loadFullConfig } from "./caddy.js";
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

// Ports locaux redirigés le temps d'un remplacement sans coupure : port normal
// du service -> port du conteneur temporaire. En mémoire seulement : les fichiers
// ne changent jamais, et un redémarrage du panel ou de Caddy revient aux ports
// normaux. Appliqué à chaque chargement, pour qu'une config enregistrée pendant
// un remplacement n'annule pas la redirection.
const portRedirects = new Map<number, number>();

const LOCAL_DIAL = /^(?:127\.0\.0\.1|localhost|\[::1\]):(\d+)$/;

function applyRedirects(value: unknown, used: Set<number>): unknown {
  if (Array.isArray(value)) return value.map((v) => applyRedirects(v, used));
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, v]) => {
      const port = key === "dial" && typeof v === "string" ? Number(LOCAL_DIAL.exec(v)?.[1]) : NaN;
      const target = portRedirects.get(port);
      if (target === undefined) return [key, applyRedirects(v, used)];
      used.add(port);
      return [key, `127.0.0.1:${target}`];
    }),
  );
}

// Remplace toutes les redirections des ports donnés (null = port normal) et
// recharge Caddy. Les requêtes en cours finissent sur l'ancienne destination.
// Renvoie les ports redirigés réellement utilisés par la config.
export function redirectPorts(changes: Map<number, number | null>): Promise<Set<number>> {
  return serialized(async () => {
    const previous = new Map(portRedirects);
    for (const [port, target] of changes) {
      if (target === null) portRedirects.delete(port);
      else portRedirects.set(port, target);
    }
    try {
      const used = new Set<number>();
      const adapted = await adaptCaddyfile(readFileSync(config.caddyfilePath, "utf-8"));
      await loadFullConfig(applyRedirects(adapted, used) as AdaptedConfig);
      return used;
    } catch (err) {
      portRedirects.clear();
      for (const [port, target] of previous) portRedirects.set(port, target);
      throw err;
    }
  });
}

// Valide (via /adapt — rien n'est écrit si la config est invalide), persiste
// le Caddyfile principal puis bascule la config vivante via /load. /adapt ne
// vérifie que la syntaxe : un port déjà pris ou un fichier de log impossible à
// ouvrir n'apparaissent qu'au /load. Caddy garde alors sa config en mémoire, et
// on remet l'ancienne sur le disque : sinon il ne redémarrerait pas.
async function applyMainCaddyfile(content: string): Promise<void> {
  const adapted = await adaptCaddyfile(content);
  const previous = readFileSync(config.caddyfilePath, "utf-8");
  writeFileSync(config.caddyfilePath, content);
  try {
    await loadFullConfig(applyRedirects(adapted, new Set()) as AdaptedConfig);
  } catch (err) {
    // Imports recalculés : l'ancien bloc peut citer un projet supprimé ou déplacé
    // depuis, et un import vers un fichier absent bloque aussi le démarrage.
    writeFileSync(config.caddyfilePath, withProjectImports(previous));
    throw err;
  }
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
