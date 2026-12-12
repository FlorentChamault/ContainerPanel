import { execFile, spawn } from "node:child_process";
import { dockerEnv } from "../projects/dockerEnv.js";

// Shell interactif dans un conteneur. `docker exec -it` exige un vrai terminal :
// `script` (paquet bsdutils, toujours présent sur Debian et Ubuntu) en fournit un,
// ce qui évite un module natif à compiler sur chaque serveur.

const START = "CP_TTY=";
const PID = "CP_PID=";

// Dans le pseudo-terminal, côté serveur : annonce son nom (pour le redimensionner)
// puis laisse la place à docker. Ctrl-P, le raccourci par défaut de docker pour se
// détacher, sert à rappeler une commande : remplacé par une combinaison inusitée.
const HOST_SCRIPT = `printf '${START}%s\\n' "$(tty)"; stty rows "$CP_ROWS" cols "$CP_COLS"; exec docker exec -it --detach-keys 'ctrl-^,ctrl-^' -e TERM=xterm-256color "$CP_CONTAINER" sh -c "$CP_SHELL"`;
// Dans le conteneur : annonce son numéro de processus, pour pouvoir l'arrêter.
const CONTAINER_SCRIPT = `echo "${PID}$$"; if command -v bash >/dev/null 2>&1; then exec bash; fi; exec sh`;

export interface Shell {
  write: (data: string) => void;
  resize: (cols: number, rows: number) => void;
  // Suspend la lecture quand le navigateur ne suit pas.
  pause: () => void;
  resume: () => void;
  close: () => void;
}

// Retire les deux lignes d'annonce du début de la sortie.
export function announcementReader(onOutput: (data: Buffer) => void): { push: (data: Buffer) => void; found: { tty?: string; pid?: string } } {
  const found: { tty?: string; pid?: string } = {};
  let pending: Buffer | null = Buffer.alloc(0);
  const push = (data: Buffer) => {
    if (!pending) return onOutput(data);
    pending = Buffer.concat([pending, data]);
    while (pending) {
      const marker = found.tty === undefined ? START : PID;
      const head = pending.subarray(0, marker.length).toString("latin1");
      const end = pending.indexOf("\n");
      if (head === marker && end !== -1) {
        found[marker === START ? "tty" : "pid"] = pending.subarray(marker.length, end).toString("latin1").trim();
        pending = pending.subarray(end + 1);
        if (marker === START) continue;
      } else if (marker.startsWith(head)) {
        return; // Annonce incomplète : on attend la suite.
      }
      // Annonces lues, ou message d'erreur à la place (pas de shell dans l'image…).
      const rest: Buffer = pending;
      pending = null;
      if (rest.length > 0) onOutput(rest);
    }
  };
  return { push, found };
}

export function openShell(
  container: string,
  size: { cols: number; rows: number },
  events: { onOutput: (data: Buffer) => void; onExit: () => void },
): Shell {
  const child = spawn("script", ["-qfc", HOST_SCRIPT, "/dev/null"], {
    env: {
      ...dockerEnv,
      // `script` lance $SHELL, qui vaut nologin pour l'utilisateur du service.
      SHELL: "/bin/sh",
      TERM: "xterm-256color",
      CP_CONTAINER: container,
      CP_SHELL: CONTAINER_SCRIPT,
      CP_COLS: String(size.cols),
      CP_ROWS: String(size.rows),
    },
    stdio: ["pipe", "pipe", "ignore"],
  });
  const { push, found } = announcementReader(events.onOutput);
  let exited = false;
  const exit = () => {
    if (exited) return;
    exited = true;
    events.onExit();
  };
  child.stdout.on("data", push);
  // Écrire dans un shell qui vient de se fermer n'est pas une erreur.
  child.stdin.on("error", () => {});
  child.on("error", exit);
  child.on("close", exit);

  return {
    write: (data) => void child.stdin.write(data),
    resize: (cols, rows) => {
      if (!exited && found.tty?.startsWith("/dev/pts/")) {
        execFile("stty", ["-F", found.tty, "rows", String(rows), "cols", String(cols)], () => {});
      }
    },
    pause: () => void child.stdout.pause(),
    resume: () => void child.stdout.resume(),
    close: () => {
      if (exited) return;
      child.kill("SIGKILL");
      // Couper docker exec laisse le shell, et ce qu'il a lancé, tourner dans le
      // conteneur. À sa mort, le noyau prévient la commande au premier plan.
      if (found.pid && /^\d+$/.test(found.pid)) {
        execFile("docker", ["exec", container, "sh", "-c", `kill -HUP ${found.pid}`], { env: dockerEnv }, () => {});
      }
    },
  };
}
