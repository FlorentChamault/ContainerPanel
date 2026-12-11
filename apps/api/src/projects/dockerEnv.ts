import { config } from "../config.js";

// À passer en `env` à chaque execFile("docker", ...) — voir config.ts
// (dockerTmpDir) pour l'explication du problème que ça évite.
export const dockerEnv = { ...process.env, TMPDIR: config.dockerTmpDir };
