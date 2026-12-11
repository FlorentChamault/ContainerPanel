import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { dockerEnv } from "../projects/dockerEnv.js";

const execFileAsync = promisify(execFile);

export interface DockerImageSummary {
  id: string;
  repository: string;
  tag: string;
  sizeBytes: number;
  createdSince: string;
}

interface DockerImageJson {
  ID: string;
  Repository: string;
  Tag: string;
  Size: string;
  CreatedSince: string;
}

// `docker images` renvoie une taille déjà formatée en chaîne ("128MB") sans
// option pour la taille brute en octets — on la reparse pour rester cohérent
// avec formatBytes() côté frontend plutôt que d'afficher deux formats différents.
const SIZE_MULTIPLIERS: Record<string, number> = { B: 1, kB: 1000, MB: 1000 ** 2, GB: 1000 ** 3, TB: 1000 ** 4 };

function parseSizeToBytes(value: string): number {
  const match = value.trim().match(/^([\d.]+)\s*([A-Za-z]+)$/);
  if (!match) return 0;
  const [, amount, unit] = match;
  return Math.round(Number.parseFloat(amount) * (SIZE_MULTIPLIERS[unit] ?? 1));
}

export async function listAllImages(): Promise<DockerImageSummary[]> {
  const { stdout } = await execFileAsync("docker", ["images", "--format", "{{json .}}"], { env: dockerEnv });
  return stdout
    .split("\n")
    .filter((line) => line.trim())
    .map((line) => {
      const raw = JSON.parse(line) as DockerImageJson;
      return {
        id: raw.ID,
        repository: raw.Repository,
        tag: raw.Tag,
        sizeBytes: parseSizeToBytes(raw.Size),
        createdSince: raw.CreatedSince,
      };
    })
    .filter((img) => img.repository !== "<none>" || img.tag !== "<none>");
}

// Prune "dangling" host-wide : jamais une image encore taggée/référencée,
// quel que soit le projet.
export async function pruneDanglingImages(): Promise<string> {
  const { stdout } = await execFileAsync("docker", ["image", "prune", "-f"], { env: dockerEnv });
  return stdout.trim();
}

export async function removeImage(id: string): Promise<void> {
  await execFileAsync("docker", ["rmi", id], { env: dockerEnv });
}
