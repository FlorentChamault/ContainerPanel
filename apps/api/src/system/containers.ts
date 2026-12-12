import { execFile } from "node:child_process";
import { resolve } from "node:path";
import { promisify } from "node:util";
import type { ContainersSummary } from "@containerpanel/shared";
import { db } from "../db/client.js";
import { projects } from "../db/schema.js";
import { readComposeDocs } from "../projects/compose.js";
import { dockerEnv } from "../projects/dockerEnv.js";
import { resolveProjectDir } from "../projects/paths.js";

const execFileAsync = promisify(execFile);

interface DockerPsLabels {
  workingDir: string;
  service: string;
  running: boolean;
  unhealthy: boolean;
}

interface ServiceState {
  running: boolean;
  unhealthy: boolean;
}

// Un seul appel pour tout l'hôte (~30 ms), au lieu d'un `docker compose ps`
// par projet : cet endpoint est interrogé en boucle par la sidebar.
async function listHostContainers(): Promise<DockerPsLabels[]> {
  const { stdout } = await execFileAsync(
    "docker",
    [
      "ps",
      "-a",
      "--format",
      '{{.Label "com.docker.compose.project.working_dir"}}|{{.Label "com.docker.compose.service"}}|{{.State}}|{{.Label "com.docker.compose.oneoff"}}|{{.Status}}',
    ],
    { env: dockerEnv },
  );
  return stdout
    .split("\n")
    .filter((line) => line.trim())
    .map((line) => {
      const [workingDir, service, state, oneoff, status] = line.split("|");
      return {
        workingDir,
        // `docker compose run` : compté sur l'hôte, pas comme un service.
        service: oneoff === "True" ? "" : service,
        running: state === "running",
        unhealthy: state === "running" && status.includes("(unhealthy)"),
      };
    });
}

function countStates(states: ServiceState[]) {
  return {
    running: states.filter((s) => s.running).length,
    total: states.length,
    unhealthy: states.filter((s) => s.unhealthy).length,
  };
}

export async function getContainersSummary(): Promise<ContainersSummary> {
  const containers = await listHostContainers();

  // working_dir -> service -> au moins un conteneur running / unhealthy ?
  const byDir = new Map<string, Map<string, ServiceState>>();
  for (const c of containers) {
    if (!c.workingDir || !c.service) continue;
    const services = byDir.get(c.workingDir) ?? new Map<string, ServiceState>();
    const previous = services.get(c.service);
    services.set(c.service, {
      running: c.running || (previous?.running ?? false),
      unhealthy: c.unhealthy || (previous?.unhealthy ?? false),
    });
    byDir.set(c.workingDir, services);
  }

  const perProject = db
    .select()
    .from(projects)
    .all()
    .map((project) => {
      const dir = resolve(resolveProjectDir(project));
      const services = new Map(byDir.get(dir));
      // Services déclarés mais jamais créés : absents de `docker ps`, mais
      // comptés dans le total comme sur la page projet (statut "non créé").
      try {
        for (const name of readComposeDocs(dir).flatMap((doc) => Object.keys(doc.services))) {
          if (!services.has(name)) services.set(name, { running: false, unhealthy: false });
        }
      } catch {
        // compose illisible : on s'en tient aux conteneurs existants
      }
      const values = [...services.values()];
      return { projectId: project.id, ...countStates(values) };
    });

  return {
    projects: perProject,
    services: {
      running: perProject.reduce((n, p) => n + p.running, 0),
      total: perProject.reduce((n, p) => n + p.total, 0),
      unhealthy: perProject.reduce((n, p) => n + p.unhealthy, 0),
    },
    hostContainers: countStates(containers),
  };
}
