import { statSync, statfsSync } from "node:fs";
import { resolve } from "node:path";
import type { StorageDisk } from "@containerpanel/shared";
import { config } from "../config.js";
import { execDocker } from "../projects/compose.js";

// Comme `df` : la part réservée à root n'est pas disponible pour le reste.
export function diskUsage(path: string): StorageDisk {
  const { blocks, bfree, bavail, bsize } = statfsSync(path);
  const used = (blocks - bfree) * bsize;
  const available = bavail * bsize;
  return { path, totalBytes: blocks * bsize, usedBytes: used, percent: used + available > 0 ? (used / (used + available)) * 100 : 0 };
}

let dockerRoot: string | null = null;
async function dockerRootDir(): Promise<string> {
  dockerRoot ??= (await execDocker(["info", "--format", "{{.DockerRootDir}}"])).stdout.trim() || null;
  return dockerRoot ?? "/var/lib/docker";
}

// Système, données du panel et données de Docker ; un seul par disque réel.
export async function listDisks(): Promise<StorageDisk[]> {
  const seen = new Set<number>();
  const disks: StorageDisk[] = [];
  for (const path of ["/", resolve(config.projectsRoot), await dockerRootDir().catch(() => "/var/lib/docker")]) {
    try {
      const { dev } = statSync(path);
      if (seen.has(dev)) continue;
      seen.add(dev);
      disks.push(diskUsage(path));
    } catch {
      // Dossier absent ou inaccessible : rien à en dire.
    }
  }
  return disks;
}
