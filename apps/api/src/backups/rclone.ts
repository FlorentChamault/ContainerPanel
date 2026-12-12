import { execFile } from "node:child_process";
import { config } from "../config.js";
import { execDocker } from "../projects/compose.js";
import { dockerEnv } from "../projects/dockerEnv.js";
import type { CloudDestination } from "./store.js";

// restic ne connaît ni Google Drive ni Dropbox : il passe par rclone, absent de son
// image. On assemble donc une image locale à partir des deux images officielles.

const version = (image: string) => image.split(":").pop()!.replace(/[^\w.-]/g, "_");
export const CLOUD_IMAGE = `${config.systemdUnitPrefix}-restic-rclone:${version(config.resticImage)}-${version(config.rcloneImage)}`;
const DOCKERFILE = `FROM ${config.resticImage}\nCOPY --from=${config.rcloneImage} /usr/local/bin/rclone /usr/bin/rclone\n`;

export async function cloudImage(): Promise<string> {
  const exists = await execDocker(["image", "inspect", "--format", "{{.Id}}", CLOUD_IMAGE]).then(
    () => true,
    () => false,
  );
  if (!exists) await buildImage();
  return CLOUD_IMAGE;
}

let building: Promise<void> | null = null;
function buildImage(): Promise<void> {
  // `-` : Dockerfile sur l'entrée standard, aucun fichier du serveur envoyé au build.
  building ??= new Promise<void>((done, reject) => {
    const child = execFile("docker", ["build", "-q", "-t", CLOUD_IMAGE, "-"], { env: dockerEnv }, (err, _stdout, stderr) =>
      err ? reject(new Error(`Impossible de préparer rclone : ${(stderr || err.message).trim().split("\n").slice(-2).join(" ")}`)) : done(),
    );
    child.stdin!.end(DOCKERFILE);
  }).finally(() => (building = null));
  return building;
}

// Configuration de rclone entièrement par variables d'environnement : aucun fichier,
// rien dans la ligne de commande.
export function rcloneEnv(d: CloudDestination): Record<string, string> {
  return {
    RCLONE_CONFIG_DESTINATION_TYPE: d.type,
    RCLONE_CONFIG_DESTINATION_CLIENT_ID: d.clientId,
    RCLONE_CONFIG_DESTINATION_CLIENT_SECRET: d.clientSecret,
    // Déjà expiré : rclone demande lui-même un jeton d'accès frais.
    RCLONE_CONFIG_DESTINATION_TOKEN: JSON.stringify({
      access_token: "expired",
      token_type: "Bearer",
      refresh_token: d.refreshToken,
      expiry: "2020-01-01T00:00:00Z",
    }),
    ...(d.type === "drive"
      ? {
          RCLONE_CONFIG_DESTINATION_SCOPE: "drive.file",
          // Sinon les sauvegardes supprimées par la rétention occupent la corbeille 30 jours.
          RCLONE_CONFIG_DESTINATION_USE_TRASH: "false",
        }
      : {}),
  };
}
