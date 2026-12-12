import { createServer } from "node:net";
import { config } from "../config.js";
import { db } from "../db/client.js";
import { projects } from "../db/schema.js";
import { composeFileExists, listServices, readComposeDocs } from "./compose.js";
import { resolveProjectDir } from "./paths.js";

function isPortFree(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const server = createServer();
    server.once("error", () => resolve(false));
    server.once("listening", () => server.close(() => resolve(true)));
    server.listen(port, "127.0.0.1");
  });
}

// Les ports publiés vivent dans les docker-compose.yml (source de vérité,
// pas de table dédiée en DB) — mais un port déclaré dans un compose pas
// encore démarré n'est pas "occupé" au sens OS (rien n'écoute dessus). Sans
// ça, deux services jamais démarrés pourraient se voir allouer le même
// port. On combine donc : ports déjà déclarés dans un compose existant
// (peu importe leur état) + test de disponibilité réelle au niveau OS.
//
// On énumère les projets via la DB (pas un scan de dossier) : avec les
// sous-projets imbriqués physiquement sous leur parent, un simple
// readdirSync(projectsRoot) ne verrait pas les enfants.
function publishedPorts(dir: string): Set<number> {
  const ports = new Set<number>();
  if (!composeFileExists(dir)) return ports;
  for (const service of readComposeDocs(dir).flatMap((doc) => Object.values(doc.services))) {
    for (const portMapping of service.ports ?? []) {
      const parts = String(portMapping).split(":");
      const published = parts.length >= 2 ? parseInt(parts[parts.length - 2], 10) : NaN;
      if (!Number.isNaN(published)) ports.add(published);
    }
  }
  return ports;
}

function declaredPorts(): Set<number> {
  const used = new Set<number>();
  for (const project of db.select().from(projects).all()) {
    for (const port of publishedPorts(resolveProjectDir(project))) used.add(port);
  }
  return used;
}

export async function allocatePort(reserved: ReadonlySet<number> = new Set()): Promise<number> {
  const declared = declaredPorts();

  for (let port = config.projectPortRangeStart; port <= config.projectPortRangeEnd; port++) {
    if (declared.has(port) || reserved.has(port)) continue;
    if (await isPortFree(port)) return port;
  }

  throw new Error("Plus aucun port disponible dans la plage configurée (PROJECT_PORT_RANGE_START/END).");
}

export interface PortConflict {
  port: number;
  reason: string;
}

// Garde-fou avant de lancer les conteneurs d'un projet (up/rebuild/restart) :
// un docker-compose.yml édité à la main (ou cloné avec ses propres ports en
// dur) peut déclarer un port déjà pris — mieux vaut un message clair ici
// qu'une erreur docker cryptique après coup.
export async function checkPortConflicts(project: {
  id: string;
  slug: string;
  parentId: string | null;
}): Promise<PortConflict[]> {
  const dir = resolveProjectDir(project);
  const ownPorts = publishedPorts(dir);
  if (ownPorts.size === 0) return [];

  const declaredByOthers = new Map<number, string>();
  for (const other of db.select().from(projects).all()) {
    if (other.id === project.id) continue;
    for (const port of publishedPorts(resolveProjectDir(other))) {
      if (ownPorts.has(port)) declaredByOthers.set(port, other.name);
    }
  }

  const ownServices = await listServices(dir);
  // Tous les ports d'un service, pas seulement le premier (celui qu'on affiche).
  const ownRunningPorts = new Set(
    ownServices.filter((s) => s.status === "running").flatMap((s) => (s.definition.ports ?? []).map((p) => Number(p.published))),
  );

  const conflicts: PortConflict[] = [];
  for (const port of ownPorts) {
    const otherProjectName = declaredByOthers.get(port);
    if (otherProjectName) {
      conflicts.push({ port, reason: `déjà utilisé par le projet "${otherProjectName}"` });
      continue;
    }
    if (ownRunningPorts.has(port)) continue;
    if (!(await isPortFree(port))) {
      conflicts.push({ port, reason: "déjà utilisé par un autre processus sur cette machine" });
    }
  }
  return conflicts;
}
