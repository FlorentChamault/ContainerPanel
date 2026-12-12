import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ServiceRestartStatus } from "@containerpanel/shared";
import { config } from "../config.js";
import { REPO_ROOT, unitProperty } from "./updates.js";

// Redémarrage de Caddy depuis le panel. Le service tourne avec
// NoNewPrivileges=true : pas de sudo possible. Comme pour les mises à jour, on
// dépose une demande dans data/ ; containerpanel-caddy-restart.path démarre
// alors containerpanel-caddy-restart.service (root), qui supprime la demande
// puis lance `systemctl restart caddy`. On suit le résultat via systemctl show.
//
// Le panel est lui-même servi par Caddy : la requête HTTP ne doit surtout pas
// attendre la fin du redémarrage. Caddy attend les requêtes en cours avant de
// s'arrêter ; les deux se bloqueraient jusqu'à ce que systemd tue Caddy, et le
// navigateur perdrait sa réponse. On répond donc d'abord, on redémarre ensuite,
// et la page interroge caddyRestartStatus().
const STATE_DIR = join(REPO_ROOT, "data", "caddy-restart");
const REQUEST_FILE = join(STATE_DIR, "request");
const RESTART_UNIT = `${config.systemdUnitPrefix}-caddy-restart.service`;
const TRIGGER_UNIT = `${config.systemdUnitPrefix}-caddy-restart.path`;
const TIMEOUT_MS = 30_000;
// Laisse le temps à la réponse HTTP de traverser Caddy avant de le redémarrer.
const RESPONSE_DELAY_MS = 500;

export class CaddyRestartError extends Error {}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

let status: ServiceRestartStatus = { state: "idle", message: null };

export function caddyRestartStatus(): ServiceRestartStatus {
  return status;
}

// Vérifie que le redémarrage est possible puis le lance en arrière-plan.
export async function requestCaddyRestart(log: { error: (obj: unknown, msg: string) => void }): Promise<void> {
  if (status.state === "running" || existsSync(REQUEST_FILE)) {
    throw new CaddyRestartError("Un redémarrage de Caddy est déjà en cours.");
  }
  const previous = status;
  status = { state: "running", message: null };
  if ((await unitProperty(TRIGGER_UNIT, "ActiveState")) !== "active") {
    status = previous;
    throw new CaddyRestartError(
      `Le déclencheur ${TRIGGER_UNIT} n'est pas installé ou pas actif sur ce serveur : lancez « sudo scripts/install-units.sh » dans le dossier du panel.`,
    );
  }

  setTimeout(() => {
    restartCaddy().then(
      () => {
        status = { state: "success", message: null };
      },
      (err: Error) => {
        log.error(err, "redémarrage de Caddy échoué");
        status = { state: "failed", message: err.message };
      },
    );
  }, RESPONSE_DELAY_MS);
}

async function restartCaddy(): Promise<void> {
  // Chaque exécution du service a un InvocationID différent : c'est ce qui
  // permet de reconnaître la fin de *notre* redémarrage.
  const previousInvocation = await unitProperty(RESTART_UNIT, "InvocationID");
  mkdirSync(STATE_DIR, { recursive: true });
  writeFileSync(REQUEST_FILE, JSON.stringify({ requestedAt: new Date().toISOString() }) + "\n");

  const deadline = Date.now() + TIMEOUT_MS;
  while (Date.now() < deadline) {
    await sleep(500);
    const [invocation, state, result] = await Promise.all([
      unitProperty(RESTART_UNIT, "InvocationID"),
      unitProperty(RESTART_UNIT, "ActiveState"),
      unitProperty(RESTART_UNIT, "Result"),
    ]);
    if (!invocation || invocation === previousInvocation) continue;
    if (state === "inactive" || state === "failed") {
      if (result === "success") return;
      throw new CaddyRestartError(
        `Le redémarrage de Caddy a échoué (${result || state}) : voir « journalctl -u caddy » et « journalctl -u ${RESTART_UNIT} ».`,
      );
    }
  }
  // Demande jamais prise en compte : on la retire, sinon elle bloquerait les suivantes.
  rmSync(REQUEST_FILE, { force: true });
  throw new CaddyRestartError(
    `Pas de réponse de ${RESTART_UNIT} après ${TIMEOUT_MS / 1000} s : vérifiez « systemctl status ${TRIGGER_UNIT} ${RESTART_UNIT} ».`,
  );
}
