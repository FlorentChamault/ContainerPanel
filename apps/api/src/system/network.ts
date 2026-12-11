import { readFileSync } from "node:fs";

const VIRTUAL_IFACE_PREFIXES = ["lo", "docker", "br-", "veth", "cni", "flannel", "cali", "tun"];

function isPhysicalInterface(name: string): boolean {
  return !VIRTUAL_IFACE_PREFIXES.some((prefix) => name.startsWith(prefix));
}

interface NetCounters {
  rxBytes: number;
  txBytes: number;
}

// Somme les compteurs cumulés (depuis le boot) des interfaces "physiques"
// uniquement (exclut loopback, ponts et veth Docker) — sinon le trafic
// inter-conteneurs fausserait complètement la mesure de bande passante
// réellement utilisée par le serveur vers l'extérieur.
export function readNetCounters(): NetCounters {
  const lines = readFileSync("/proc/net/dev", "utf-8").split("\n").slice(2);
  let rxBytes = 0;
  let txBytes = 0;

  for (const line of lines) {
    const [ifacePart, statsPart] = line.split(":");
    if (!ifacePart || !statsPart) continue;
    const iface = ifacePart.trim();
    if (!isPhysicalInterface(iface)) continue;

    const fields = statsPart.trim().split(/\s+/).map(Number);
    rxBytes += fields[0] ?? 0;
    txBytes += fields[8] ?? 0;
  }

  return { rxBytes, txBytes };
}
