import { config } from "../config.js";

// Environnement des commandes docker et git. Seulement ce dont elles ont besoin :
// pour Compose, l'environnement passe avant le .env du projet. Hériter de celui du
// panel donnerait au projet les valeurs du panel (un `${ADMIN_PASSWORD}` recevrait
// le mot de passe administrateur du panel, pas le sien).
const INHERITED = /^(?:PATH|HOME|USER|LOGNAME|LANG|LC_\w+|TZ|SSL_CERT_(?:FILE|DIR)|(?:https?|no|all)_proxy|(?:XDG|DOCKER|COMPOSE|BUILDKIT|BUILDX|GIT_SSL)_\w+)$/i;

export function commandEnv(source: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  return Object.fromEntries(Object.entries(source).filter(([name]) => INHERITED.test(name)));
}

// À passer en `env` à chaque execFile("docker", ...) — voir config.ts
// (dockerTmpDir) pour l'explication du TMPDIR.
export const dockerEnv: NodeJS.ProcessEnv = { ...commandEnv(), TMPDIR: config.dockerTmpDir };
