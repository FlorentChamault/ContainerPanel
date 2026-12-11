import { eq } from "drizzle-orm";
import { db, sqlite } from "../db/client.js";
import { projects } from "../db/schema.js";
import { getServicePort } from "../projects/compose.js";
import { resolveProjectDir } from "../projects/paths.js";
import { readProjectCaddyfile, writeProjectCaddyfile } from "./projectCaddyfile.js";

interface OldServiceRoute {
  id: string;
  project_id: string;
  service_name: string;
  domain: string;
  caddy_extra: string | null;
}

// Le routage Caddy est passé d'un modèle par service (table service_routes,
// un domaine + éventuelles directives par conteneur) à un modèle par projet
// (un seul fichier Caddy, texte Caddyfile libre pouvant contenir plusieurs
// blocs de site) — plus simple à gérer, comme le .env. Cette migration
// ponctuelle convertit les anciennes routes en blocs de site équivalents
// ajoutés au fichier Caddy du projet, puis supprime la table
// devenue inutile. Idempotente : ne fait rien si la table n'existe pas ou
// est déjà vide.
export async function migrateServiceRoutesToProjectCaddy(log: { warn: (obj: unknown, msg: string) => void }): Promise<void> {
  const tableExists = sqlite
    .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='service_routes'")
    .get();
  if (!tableExists) return;

  const rows = sqlite.prepare("SELECT * FROM service_routes").all() as OldServiceRoute[];

  const byProject = new Map<string, OldServiceRoute[]>();
  for (const row of rows) {
    if (!byProject.has(row.project_id)) byProject.set(row.project_id, []);
    byProject.get(row.project_id)!.push(row);
  }

  for (const [projectId, routes] of byProject) {
    const project = db.select().from(projects).where(eq(projects.id, projectId)).get();
    if (!project) continue;

    const dir = resolveProjectDir(project);
    let blocks = "";
    for (const route of routes) {
      let body = route.caddy_extra;
      if (!body) {
        const port = await getServicePort(dir, route.service_name).catch(() => null);
        body = port
          ? `reverse_proxy 127.0.0.1:${port}`
          : "# port introuvable au moment de la migration — à compléter manuellement";
      }
      blocks += `${route.domain} {\n${body}\n}\n\n`;
    }

    const merged = `${readProjectCaddyfile(dir)}\n\n${blocks}`.trim();
    writeProjectCaddyfile(dir, `${merged}\n`);
    log.warn({ projectId, count: routes.length }, `routes par service migrées vers la config Caddy du projet "${project.slug}"`);
  }

  sqlite.exec("DROP TABLE service_routes");
}
