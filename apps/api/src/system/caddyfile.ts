import { readFileSync } from "node:fs";
import { config } from "../config.js";
import { saveMainCaddyfile } from "../proxy/sync.js";

export function readCaddyfile(): string {
  return readFileSync(config.caddyfilePath, "utf-8");
}

// Valide (via /adapt — jamais d'écriture si invalide), persiste sur disque
// et bascule la config vivante via /load (hot-swap, pas de systemctl requis).
// Le bloc d'imports des projets est réimposé au passage (voir sync.ts).
export async function writeCaddyfile(content: string): Promise<void> {
  await saveMainCaddyfile(content);
}
