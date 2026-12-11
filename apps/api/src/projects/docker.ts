import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { dockerEnv } from "./dockerEnv.js";

const execFileAsync = promisify(execFile);

export interface ContainerStats {
  cpuPercent: string;
  memUsage: string;
  netIO: string;
}

// Accepte un ID ou un nom de conteneur.
export async function containerStats(containerRef: string): Promise<ContainerStats> {
  const { stdout } = await execFileAsync(
    "docker",
    ["stats", "--no-stream", "--format", "{{.CPUPerc}}|{{.MemUsage}}|{{.NetIO}}", containerRef],
    { env: dockerEnv },
  );
  const [cpuPercent, memUsage, netIO] = stdout.trim().split("|");
  return { cpuPercent, memUsage, netIO };
}
