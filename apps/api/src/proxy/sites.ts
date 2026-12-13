import { connect } from "node:net";
import { connect as tlsConnect } from "node:tls";
import type { CaddySite } from "@containerpanel/shared";
import { type AdaptedConfig, readLiveConfig } from "./caddy.js";

// Sites que Caddy sert à cet instant, lus dans sa config vivante : ceux des projets
// comme ceux écrits à la main dans le Caddyfile principal.

interface Route {
  match?: { host?: string[] }[];
  handle?: Handler[];
}
interface Handler {
  handler: string;
  routes?: Route[];
  upstreams?: { dial?: string }[];
  status_code?: number | string;
  headers?: Record<string, string[]>;
}
type Server = { listen?: string[]; routes?: Route[]; tls_connection_policies?: unknown[] };
export type ConfiguredSite = Omit<CaddySite, "upstreams" | "certificateExpiresAt"> & { dials: string[]; port: number };

export function parseSites(config: AdaptedConfig): ConfiguredSite[] {
  const sites = new Map<string, ConfiguredSite>();
  const httpsPort = config.apps?.http?.https_port ?? 443;
  for (const server of Object.values(config.apps?.http?.servers ?? {}) as Server[]) {
    const port = Number(/:(\d+)$/.exec(server.listen?.[0] ?? "")?.[1] ?? 443);
    const https = port === httpsPort || !!server.tls_connection_policies;
    const walk = (routes: Route[], inherited: string[]) => {
      for (const route of routes) {
        const own = (route.match ?? []).flatMap((m) => m.host ?? []);
        const hosts = own.length > 0 ? own : inherited;
        for (const host of hosts.length > 0 ? hosts : [`:${port}`]) {
          const key = `${host} ${port}`;
          const site = sites.get(key) ?? { host, port, https, dials: [], redirect: null, files: false };
          sites.set(key, site);
          for (const h of route.handle ?? []) {
            if (h.handler === "reverse_proxy") site.dials = [...new Set([...site.dials, ...(h.upstreams ?? []).flatMap((u) => u.dial ?? [])])];
            if (h.handler === "file_server") site.files = true;
            if (h.handler === "static_response" && /^3/.test(String(h.status_code))) site.redirect ??= h.headers?.Location?.[0]?.replace("{http.request.uri}", "") ?? null;
          }
        }
        for (const h of route.handle ?? []) if (h.routes) walk(h.routes, hosts);
      }
    };
    walk(server.routes ?? [], []);
  }
  return [...sites.values()].sort((a, b) => a.host.localeCompare(b.host));
}

function isUp(dial: string): Promise<boolean> {
  const match = /^(.+):(\d+)$/.exec(dial);
  const target = match ? { host: match[1].replace(/^\[|\]$/g, ""), port: Number(match[2]) } : { path: dial.replace(/^unix\/+/, "/") };
  return new Promise((done) => {
    const socket = connect(target);
    const end = (up: boolean) => (socket.destroy(), done(up));
    socket.setTimeout(2000, () => end(false)).once("connect", () => end(true)).once("error", () => end(false));
  });
}

// Demandé à Caddy lui-même, en local : c'est ce que reçoit un visiteur.
function certificateExpiry(host: string, port: number): Promise<string | null> {
  return new Promise((done) => {
    const socket = tlsConnect({ host: "127.0.0.1", port, servername: host, rejectUnauthorized: false });
    const end = (date: string | null) => (socket.destroy(), done(date));
    socket
      .setTimeout(3000, () => end(null))
      .once("secureConnect", () => {
        const until = Date.parse(socket.getPeerCertificate().valid_to);
        end(Number.isNaN(until) ? null : new Date(until).toISOString());
      })
      .once("error", () => end(null));
  });
}

export async function listSites(): Promise<CaddySite[]> {
  return Promise.all(
    parseSites(await readLiveConfig()).map(async ({ dials, port, ...site }) => ({
      ...site,
      upstreams: await Promise.all(dials.map(async (address) => ({ address, up: await isUp(address) }))),
      certificateExpiresAt: site.https && !/[*:]/.test(site.host) ? await certificateExpiry(site.host, port) : null,
    })),
  );
}
