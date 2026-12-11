import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { config } from "../config.js";
import { REPO_ROOT, unitProperty } from "./updates.js";

// Redémarrage de Caddy depuis le panel. Le service tourne avec
// NoNewPrivileges=true : pas de sudo possible. Comme pour les mises à jour, on
// dépose une demande dans data/ ; containerpanel-caddy-restart.path démarre
// alors containerpanel-caddy-restart.service (root), qui supprime la demande
// puis lance `systemctl restart caddy`. On suit le résultat via systemctl show.
const STATE_DIR = join(REPO_ROOT, "data", "caddy-restart");
const REQUEST_FILE = join(STATE_DIR, "request");
const RESTART_UNIT = `${config.systemdUnitPrefix}-caddy-restart.service`;
const TRIGGER_UNIT = `${config.systemdUnitPrefix}-caddy-restart.path`;
const TIMEOUT_MS = 30_000;

export class CaddyRestartError extends Error {}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function restartCaddy(): Promise<void> {
  if ((await unitProperty(TRIGGER_UNIT, "ActiveState")) !== "active") {
    throw new CaddyRestartError(
      `Le déclencheur ${TRIGGER_UNIT} n'est pas installé ou pas actif sur ce serveur : lancez « sudo scripts/install-units.sh » dans le dossier du panel.`,
    );
  }
  if (existsSync(REQUEST_FILE)) throw new CaddyRestartError("Un redémarrage de Caddy est déjà en cours.");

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
