import { mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { FirewallReport, FirewallRule, ListeningPort, PortExposure } from "@containerpanel/shared";
import { config } from "../config.js";
import { execDocker } from "../projects/compose.js";
import { REPO_ROOT, unitProperty } from "./updates.js";

// Pare-feu UFW et ports ouverts, en lecture seule. Root est nécessaire pour les deux :
// même principe que le redémarrage de Caddy (caddyRestart.ts), le résultat est écrit
// dans /run par scripts/firewall-status.sh.
const STATE_DIR = join(REPO_ROOT, "data", "firewall");
const REQUEST_FILE = join(STATE_DIR, "request");
const TRIGGER_UNIT = `${config.systemdUnitPrefix}-firewall.path`;
const STATUS_FILE = `/run/${config.systemdUnitPrefix}-firewall/status`;
const TIMEOUT_MS = 15_000;

export class FirewallError extends Error {}

const modifiedAt = () => statSync(STATUS_FILE, { throwIfNoEntry: false })?.mtimeMs ?? 0;

async function refreshStatus(): Promise<string> {
  if ((await unitProperty(TRIGGER_UNIT, "ActiveState")) !== "active") {
    throw new FirewallError(`Le déclencheur ${TRIGGER_UNIT} n'est pas actif sur ce serveur : lancez « sudo scripts/install-units.sh » dans le dossier du panel.`);
  }
  const before = modifiedAt();
  mkdirSync(STATE_DIR, { recursive: true });
  writeFileSync(REQUEST_FILE, "");
  const deadline = Date.now() + TIMEOUT_MS;
  while (modifiedAt() === before) {
    if (Date.now() > deadline) {
      rmSync(REQUEST_FILE, { force: true });
      throw new FirewallError(`Pas de réponse du serveur : voir « journalctl -u ${config.systemdUnitPrefix}-firewall ».`);
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  return readFileSync(STATUS_FILE, "utf-8");
}

// --- Lecture des sorties ------------------------------------------------------------

export function parseUfw(text: string): Pick<FirewallReport, "ufw" | "defaultIncoming" | "rules"> {
  const status = /^Status: (\w+)/m.exec(text)?.[1];
  if (!status) return { ufw: "absent", defaultIncoming: null, rules: [] };
  if (status !== "active") return { ufw: "inactive", defaultIncoming: null, rules: [] };
  const rules: FirewallRule[] = [];
  for (const line of text.split("\n")) {
    const match = /^(\S.*?)\s{2,}((?:ALLOW|DENY|REJECT|LIMIT)(?: (?:IN|OUT|FWD))?)\s{2,}(.+?)(?:\s+# (.*))?\s*$/.exec(line);
    if (match) rules.push({ to: match[1], action: match[2], from: match[3].trim(), comment: match[4] ?? null });
  }
  return { ufw: "active", defaultIncoming: /^Default: (\w+) \(incoming\)/m.exec(text)?.[1] ?? null, rules };
}

// « 80/tcp », « 80,443/tcp », « 6000:6007/udp », « 22 », « 80/tcp (Nginx HTTP) »,
// « 10.0.0.1 22/tcp », « 22/tcp on eth0 », « Anywhere ».
export function ruleCovers(to: string, port: number, protocol: string): boolean {
  const target = to.replace(/\s*\([^)]*\)/g, "").replace(/ on \S+$/, "").trim().split(" ").pop()!;
  if (target === "Anywhere") return true;
  const match = /^([\d:,]+)(?:\/(tcp|udp))?$/.exec(target);
  if (!match || (match[2] && match[2] !== protocol)) return false;
  return match[1].split(",").some((part) => {
    const [from, until = from] = part.split(":").map(Number);
    return port >= from && port <= until;
  });
}

// Comme UFW : la première règle qui correspond décide, sinon la politique par défaut.
export function ufwExposure(port: number, protocol: string, ufw: Pick<FirewallReport, "ufw" | "defaultIncoming" | "rules">): PortExposure {
  if (ufw.ufw !== "active") return "public";
  let restricted = false;
  for (const rule of ufw.rules) {
    if (/ (OUT|FWD)$/.test(rule.action) || !ruleCovers(rule.to, port, protocol)) continue;
    const everyone = /^Anywhere(?: \(v6\))?$/.test(rule.from);
    const allowed = /^(ALLOW|LIMIT)/.test(rule.action);
    if (everyone) return allowed ? "public" : restricted ? "restricted" : "blocked";
    if (allowed) restricted = true;
  }
  return ufw.defaultIncoming === "allow" ? "public" : restricted ? "restricted" : "blocked";
}

interface Socket {
  protocol: "tcp" | "udp";
  address: string;
  port: number;
  owner: string | null;
  docker: boolean;
}

export function parseSockets(text: string): Socket[] {
  return text.split("\n").flatMap((line) => {
    const [protocol, , , , local, , ...rest] = line.trim().split(/\s+/);
    const match = /^(.*):(\d+)$/.exec(local ?? "");
    if (!match || (protocol !== "tcp" && protocol !== "udp")) return [];
    const address = match[1].replace(/%.*$/, "").replace(/^\[(.*)\]$/, "$1").replace(/^::ffff:/, "");
    return [{ protocol, address: address === "*" ? "0.0.0.0" : address, port: Number(match[2]), owner: /\(\("([^"]+)"/.exec(rest.join(" "))?.[1] ?? null, docker: false }];
  });
}

// « 127.0.0.1:8080->80/tcp, [::]:443->443/tcp, 0.0.0.0:6000-6002->6000-6002/udp »
export function parseDockerPorts(name: string, ports: string): Socket[] {
  return ports.split(", ").flatMap((entry) => {
    const match = /^(.*):(\d+)(?:-(\d+))?->.*\/(tcp|udp)$/.exec(entry);
    if (!match) return [];
    const first = Number(match[2]);
    const count = Number(match[3] ?? first) - first + 1;
    const base = { protocol: match[4] as "tcp" | "udp", address: match[1].replace(/^\[(.*)\]$/, "$1"), owner: name, docker: true };
    return Array.from({ length: count }, (_, i) => ({ ...base, port: first + i }));
  });
}

const isLoopback = (address: string) => /^127\.|^::1$/.test(address);
const isPrivate = (address: string) => /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|169\.254\.|f[cd][0-9a-f]{2}:|fe80:)/i.test(address);
const RANK: Record<PortExposure, number> = { local: 0, blocked: 1, restricted: 2, public: 3 };

export function listPorts(sockets: Socket[], ufw: Pick<FirewallReport, "ufw" | "defaultIncoming" | "rules">): ListeningPort[] {
  const ports = new Map<string, ListeningPort>();
  for (const socket of sockets) {
    const { port, protocol, address, docker } = socket;
    const key = `${protocol}/${port}`;
    const exposure: PortExposure = isLoopback(address) ? "local" : isPrivate(address) ? "restricted" : docker ? "public" : ufwExposure(port, protocol, ufw);
    const entry = ports.get(key) ?? { port, protocol, addresses: [], owner: null, docker: false, exposure };
    if (!entry.addresses.includes(address)) entry.addresses.push(address);
    // docker-proxy écoute pour un conteneur : c'est lui qu'on nomme.
    if (docker || entry.owner === null) entry.owner = socket.owner;
    entry.docker ||= docker;
    if (RANK[exposure] > RANK[entry.exposure]) entry.exposure = exposure;
    ports.set(key, entry);
  }
  return [...ports.values()].sort((a, b) => RANK[b.exposure] - RANK[a.exposure] || a.port - b.port);
}

async function build(): Promise<FirewallReport> {
  const [text, containers] = await Promise.all([
    refreshStatus(),
    execDocker(["ps", "--format", "{{.Names}}\t{{.Ports}}"]).then(({ stdout }) => stdout.split("\n").filter(Boolean)),
  ]);
  const [ufwText, socketText = ""] = text.split("## ports\n");
  const ufw = parseUfw(ufwText);
  const docker = containers.flatMap((line) => {
    const [name, ports = ""] = line.split("\t");
    return parseDockerPorts(name, ports);
  });
  // Déjà donnés par Docker, avec le nom du conteneur.
  const sockets = parseSockets(socketText).filter((s) => s.owner !== "docker-proxy");
  return { ...ufw, ports: listPorts([...docker, ...sockets], ufw), checkedAt: new Date().toISOString() };
}

let running: Promise<FirewallReport> | null = null;
export function firewallReport(): Promise<FirewallReport> {
  running ??= build().finally(() => (running = null));
  return running;
}
