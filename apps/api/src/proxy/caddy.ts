import { config } from "../config.js";

async function caddyFetch(path: string, init?: RequestInit): Promise<Response> {
  let res: Response;
  try {
    res = await fetch(`${config.caddyAdminUrl}${path}`, {
      ...init,
      // Depuis Caddy 2.9+, l'Admin API exige un header Origin correspondant
      // (protection CSRF) — sans ça, toute requête est rejetée en 403.
      headers: { "Content-Type": "application/json", Origin: config.caddyAdminUrl, ...init?.headers },
    });
  } catch (err) {
    throw new Error(`Impossible de joindre l'Admin API Caddy (${config.caddyAdminUrl}) : ${(err as Error).message}`);
  }
  if (!res.ok && res.status !== 404) {
    const body = await res.text().catch(() => "");
    throw new Error(`Caddy admin API ${path} -> HTTP ${res.status}: ${body}`);
  }
  return res;
}

// Sonde légère de l'Admin API (pied de sidebar) : /config/admin est une
// toute petite section, contrairement à /config/ qui renvoie toute la config.
export async function pingCaddyAdmin(timeoutMs = 2000): Promise<void> {
  const res = await fetch(`${config.caddyAdminUrl}/config/admin`, {
    headers: { Origin: config.caddyAdminUrl },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
}

export interface AdaptedConfig {
  apps?: { http?: { https_port?: number; servers?: Record<string, { routes?: unknown[] }> } };
  [key: string]: unknown;
}

// Convertit du texte Caddyfile en JSON via l'endpoint /adapt de Caddy — c'est
// le processus Caddy lui-même qui résout les `import` du Caddyfile principal
// (fichiers des projets), donc valider le Caddyfile principal valide aussi
// la config de tous les projets d'un coup.
export async function adaptCaddyfile(text: string): Promise<AdaptedConfig> {
  let res: Response;
  try {
    res = await fetch(`${config.caddyAdminUrl}/adapt`, {
      method: "POST",
      headers: { "Content-Type": "text/caddyfile", Origin: config.caddyAdminUrl },
      body: text,
    });
  } catch (err) {
    throw new Error(`Impossible de joindre l'Admin API Caddy pour adapter la config : ${(err as Error).message}`);
  }
  if (!res.ok) {
    const errBody = await res.text().catch(() => "");
    throw new Error(`Config Caddy invalide : ${errBody}`);
  }
  const { result } = (await res.json()) as { result: AdaptedConfig };
  return result;
}

// Remplace la configuration Caddy vivante dans son intégralité (hot-swap
// atomique, sans redémarrer le processus) — appelé après chaque réécriture
// du Caddyfile principal ou d'un fichier Caddy de projet (voir sync.ts).
export async function loadFullConfig(adapted: AdaptedConfig): Promise<void> {
  await caddyFetch("/load", { method: "POST", body: JSON.stringify(adapted) });
}

// Requêtes en cours vers un port local, ou null si Caddy n'y envoie plus rien.
export async function activeRequests(port: number): Promise<number | null> {
  const res = await caddyFetch("/reverse_proxy/upstreams");
  const upstreams = (await res.json()) as { address: string; num_requests: number }[];
  const matching = upstreams.filter((u) => ["127.0.0.1", "localhost", "[::1]"].some((h) => u.address === `${h}:${port}`));
  return matching.length > 0 ? matching.reduce((n, u) => n + u.num_requests, 0) : null;
}

export async function readLiveConfig(): Promise<AdaptedConfig> {
  return ((await (await caddyFetch("/config/")).json()) as AdaptedConfig | null) ?? {};
}
