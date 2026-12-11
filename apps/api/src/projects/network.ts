import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { dockerEnv } from "./dockerEnv.js";

const execFileAsync = promisify(execFile);

export function sharedNetworkName(slug: string): string {
  return `cp-net-${slug}`;
}

export interface NetworkInfo {
  exists: boolean;
  containers: string[];
}

export async function networkInfo(name: string): Promise<NetworkInfo> {
  try {
    const { stdout } = await execFileAsync("docker", ["network", "inspect", name], { env: dockerEnv });
    const [info] = JSON.parse(stdout) as [{ Containers?: Record<string, { Name: string }> }];
    return { exists: true, containers: Object.values(info.Containers ?? {}).map((c) => c.Name) };
  } catch {
    return { exists: false, containers: [] };
  }
}

export async function createNetwork(name: string): Promise<void> {
  await execFileAsync("docker", ["network", "create", name], { env: dockerEnv });
}

export async function removeNetwork(name: string): Promise<void> {
  await execFileAsync("docker", ["network", "rm", name], { env: dockerEnv });
}
