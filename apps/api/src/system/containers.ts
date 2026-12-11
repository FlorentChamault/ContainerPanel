import { execFile } from "node:child_process";
import { resolve } from "node:path";
import { promisify } from "node:util";
import type { ContainersSummary } from "@containerpanel/shared";
import { db } from "../db/client.js";
import { projects } from "../db/schema.js";
import { readComposeDoc } from "../projects/compose.js";
import { dockerEnv } from "../projects/dockerEnv.js";
import { resolveProjectDir } from "../projects/paths.js";

const execFileAsync = promisify(execFile);

interface DockerPsLabels {
  workingDir: string;
  service: string;
  running: boolean;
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
      '{{.Label "com.docker.compose.project.working_dir"}}|{{.Label "com.docker.compose.service"}}|{{.State}}',
    ],
    { env: dockerEnv },
  );
  return stdout
    .split("\n")
    .filter((line) => line.trim())
    .map((line) => {
      const [workingDir, service, state] = line.split("|");
      return { workingDir, service, running: state === "running" };
    });
}

export async function getContainersSummary(): Promise<ContainersSummary> {
  const containers = await listHostContainers();

  // working_dir -> service -> au moins un conteneur running ?
  const byDir = new Map<string, Map<string, boolean>>();
  for (const c of containers) {
    if (!c.workingDir || !c.service) continue;
    const services = byDir.get(c.workingDir) ?? new Map<string, boolean>();
    services.set(c.service, (services.get(c.service) ?? false) || c.running);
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
        for (const name of Object.keys(readComposeDoc(dir).services ?? {})) {
          if (!services.has(name)) services.set(name, false);
        }
      } catch {
        // compose illisible : on s'en tient aux conteneurs existants
      }
      const values = [...services.values()];
      return { projectId: project.id, running: values.filter(Boolean).length, total: values.length };
    });

  return {
    projects: perProject,
    services: {
      running: perProject.reduce((n, p) => n + p.running, 0),
      total: perProject.reduce((n, p) => n + p.total, 0),
    },
    hostContainers: {
      running: containers.filter((c) => c.running).length,
      total: containers.length,
    },
  };
}
