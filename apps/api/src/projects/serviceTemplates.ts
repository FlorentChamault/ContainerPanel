import { DEFAULT_APP_PORT, DEFAULT_VERSION, type ProjectType } from "@containerpanel/shared";
import type { ComposeService } from "./compose.js";

export interface ServiceTemplateParams {
  projectSlug: string;
  serviceName: string;
  type: ProjectType;
  path: string; // chemin relatif au dossier projet, ex. "services/api"
  port: number; // port hôte publié (127.0.0.1:<port>)
  version?: string;
  appPort?: number;
}

// « Le service écoute sur son port », sans présumer de ses routes : une API qui
// répond 404 sur / est saine. start_period couvre npm/pip install au démarrage.
// Chaque commande n'utilise que ce que l'image contient.
function portHealthcheck(command: string[]): ComposeService["healthcheck"] {
  return { test: ["CMD", ...command], interval: "10s", timeout: "5s", retries: 3, start_period: "120s" };
}

export function buildServiceDefinition(params: ServiceTemplateParams): ComposeService {
  const { projectSlug, serviceName, type, path, port } = params;
  const version = params.version ?? DEFAULT_VERSION[type];
  const appPort = params.appPort ?? DEFAULT_APP_PORT[type];
  const containerName = `cp-${projectSlug}-${serviceName}`;

  switch (type) {
    case "static":
      return {
        image: "nginx:alpine",
        container_name: containerName,
        restart: "unless-stopped",
        volumes: [`./${path}:/usr/share/nginx/html:ro`],
        ports: [`127.0.0.1:${port}:80`],
        healthcheck: portHealthcheck(["nc", "-z", "127.0.0.1", "80"]),
      };
    case "php":
      return {
        image: `php:${version}-apache`,
        container_name: containerName,
        restart: "unless-stopped",
        volumes: [`./${path}:/var/www/html`],
        ports: [`127.0.0.1:${port}:80`],
        healthcheck: portHealthcheck(["php", "-r", "exit(@fsockopen('127.0.0.1', 80) ? 0 : 1);"]),
      };
    case "node":
      return {
        image: `node:${version}-alpine`,
        container_name: containerName,
        restart: "unless-stopped",
        working_dir: "/app",
        volumes: [`./${path}:/app`],
        environment: [`PORT=${appPort}`],
        command: `sh -c "[ -f package.json ] && npm install --omit=dev --no-audit --no-fund; node index.js"`,
        ports: [`127.0.0.1:${port}:${appPort}`],
        healthcheck: portHealthcheck([
          "node",
          "-e",
          `require("net").connect(${appPort}, "127.0.0.1").on("connect", () => process.exit(0)).on("error", () => process.exit(1))`,
        ]),
      };
    case "python":
      return {
        image: `python:${version}-slim`,
        container_name: containerName,
        restart: "unless-stopped",
        working_dir: "/app",
        volumes: [`./${path}:/app`],
        environment: [`PORT=${appPort}`],
        command: `sh -c "[ -f requirements.txt ] && pip install --quiet --no-cache-dir -r requirements.txt; python app.py"`,
        ports: [`127.0.0.1:${port}:${appPort}`],
        healthcheck: portHealthcheck(["python", "-c", `import socket; socket.create_connection(("127.0.0.1", ${appPort}), 3)`]),
      };
  }
}
