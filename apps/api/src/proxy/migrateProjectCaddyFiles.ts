import { existsSync } from "node:fs";
import { sqlite } from "../db/client.js";
import { resolveProjectDir } from "../projects/paths.js";
import { projectCaddyfilePath, writeProjectCaddyfile } from "./projectCaddyfile.js";

interface ProjectRow {
  slug: string;
  parent_id: string | null;
  caddy_config?: string | null;
}

// La config Caddy d'un projet est passée de la DB (colonne caddy_config,
// appliquée en routes dynamiques via l'Admin API) à un fichier dans le
// dossier du projet, importé par le Caddyfile principal. Cette migration,
// rejouée à chaque démarrage (idempotente) :
// - écrit la colonne vers le fichier si celui-ci n'existe pas encore (le
//   fichier fait foi s'il existe), puis supprime la colonne une fois tous
//   les projets migrés sans erreur ;
// - garantit que chaque projet a son fichier (vide si pas de config), pour
//   qu'il ait sa ligne d'import dans le Caddyfile principal.
export function migrateProjectCaddyFiles(log: { warn: (obj: unknown, msg: string) => void }): void {
  const columns = sqlite.prepare("PRAGMA table_info(projects)").all() as { name: string }[];
  const hasColumn = columns.some((col) => col.name === "caddy_config");
  const rows = sqlite
    .prepare(`SELECT slug, parent_id${hasColumn ? ", caddy_config" : ""} FROM projects`)
    .all() as ProjectRow[];

  let failed = false;
  for (const row of rows) {
    const dir = resolveProjectDir({ slug: row.slug, parentId: row.parent_id });
    if (!existsSync(dir) || existsSync(projectCaddyfilePath(dir))) continue;
    try {
      writeProjectCaddyfile(dir, row.caddy_config ?? "");
      if (row.caddy_config?.trim()) {
        log.warn({ path: projectCaddyfilePath(dir) }, `config Caddy du projet "${row.slug}" migrée de la DB vers son fichier`);
      }
    } catch (err) {
      failed = true;
      log.warn(err, `échec de l'écriture du fichier Caddy du projet "${row.slug}"`);
    }
  }

  if (hasColumn && !failed) sqlite.exec("ALTER TABLE projects DROP COLUMN caddy_config");
}
