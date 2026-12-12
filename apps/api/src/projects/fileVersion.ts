import { createHmac } from "node:crypto";
import type { EditedFile } from "@containerpanel/shared";
import { config } from "../config.js";

// Empreinte d'un fichier édité dans le panel. Avec une clé, pour qu'elle ne
// permette pas de vérifier une hypothèse sur le contenu masqué d'un .env.
export function fileVersion(content: string): string {
  return createHmac("sha256", config.sessionSecret).update(content).digest("base64url");
}

export const editedFile = (shown: string, onDisk = shown): EditedFile => ({ content: shown, version: fileVersion(onDisk) });

export const FILE_CHANGED = {
  error: "Le fichier a changé depuis son ouverture (git pull, autre onglet…). Copiez vos modifications, rechargez, puis refaites-les.",
};
