import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { SystemHealth } from "@containerpanel/shared";
import { dockerEnv } from "../projects/dockerEnv.js";
import { pingCaddyAdmin } from "../proxy/caddy.js";

const execFileAsync = promisify(execFile);

// Délai court : la sidebar interroge cet endpoint en boucle, un démon figé
// doit apparaître « down » plutôt que bloquer la requête.
const TIMEOUT_MS = 3000;

function shortError(err: unknown): string {
  const e = err as { stderr?: string; message?: string };
  return (e.stderr?.trim() || e.message || String(err)).split("\n")[0].slice(0, 200);
}

async function dockerStatus(): Promise<SystemHealth["docker"]> {
  try {
    // `docker version` interroge le démon (Server.Version) sans le coût de `docker info`.
    const { stdout } = await execFileAsync("docker", ["version", "--format", "{{.Server.Version}}"], {
      env: dockerEnv,
      timeout: TIMEOUT_MS,
    });
    return { ok: true, version: stdout.trim() || null, error: null };
  } catch (err) {
    return { ok: false, version: null, error: shortError(err) };
  }
}

async function caddyStatus(): Promise<SystemHealth["caddy"]> {
  try {
    await pingCaddyAdmin(TIMEOUT_MS);
    return { ok: true, version: null, error: null };
  } catch (err) {
    return { ok: false, version: null, error: `Admin API injoignable : ${shortError(err)}` };
  }
}

export async function getSystemHealth(): Promise<SystemHealth> {
  const [docker, caddy] = await Promise.all([dockerStatus(), caddyStatus()]);
  return { docker, caddy };
}
