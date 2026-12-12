import { randomBytes, randomUUID } from "node:crypto";
import { statSync } from "node:fs";
import { join, resolve } from "node:path";
import { type BackupDestination, type BackupSettings, CLOUD_PROVIDERS, type CloudProvider, type CreateBackupDestinationInput, type StartCloudDestinationInput } from "@containerpanel/shared";
import { config } from "../config.js";
import { readSecretFile, writeSecretFile } from "../secretFile.js";

// Réglages globaux et destinations dans un fichier 0600 plutôt qu'en DB : il
// contient des secrets (clés S3, mots de passe des dépôts) et le fichier SQLite
// est lisible par tout le monde, ses copies de sauvegarde aussi.
const CONFIG_FILE = join(config.backupDir, "config.json");
export const DEFAULT_LOCAL_REPO = join(config.backupDir, "repo");
export const STAGING_ROOT = join(config.backupDir, "staging");

interface DestinationBase {
  id: string;
  name: string;
  enabled: boolean;
  // Mot de passe de chiffrement du dépôt restic. Perdu = sauvegardes illisibles.
  password: string;
}
export interface LocalDestination extends DestinationBase {
  type: "local";
  path: string;
}
export interface S3Destination extends DestinationBase {
  type: "s3";
  endpoint: string;
  region?: string;
  bucket: string;
  prefix?: string;
  accessKeyId: string;
  secretAccessKey: string;
}
// Google Drive ou Dropbox, par rclone (voir restic.ts). L'accès est limité au
// dossier de l'application que l'utilisateur a créée chez le fournisseur.
export interface CloudDestination extends DestinationBase {
  type: CloudProvider;
  folder: string;
  clientId: string;
  clientSecret: string;
  refreshToken: string;
}
export type Destination = LocalDestination | S3Destination | CloudDestination;
export const isCloud = (d: Destination): d is CloudDestination => d.type === "drive" || d.type === "dropbox";

interface BackupConfig {
  settings: BackupSettings;
  destinations: Destination[];
  // Dernière échéance traitée par le planificateur. Initialisée à l'activation :
  // une échéance manquée (serveur éteint) est rattrapée, mais activer la
  // planification ne lance rien tout de suite.
  lastScheduledAt: string | null;
}

const DEFAULT_CONFIG: BackupConfig = {
  settings: {
    enabled: false,
    frequency: "daily",
    hour: 3,
    minute: 0,
    weekday: 0,
    includePanel: true,
    keepLast: 3,
    keepDaily: 7,
    keepWeekly: 4,
    keepMonthly: 6,
  },
  destinations: [],
  lastScheduledAt: null,
};

export function readBackupConfig(): BackupConfig {
  return { ...structuredClone(DEFAULT_CONFIG), ...readSecretFile<BackupConfig>(CONFIG_FILE) };
}

// Lecture-modification-écriture synchrone : pas d'entrelacement possible.
export function updateBackupConfig(change: (value: BackupConfig) => void): void {
  const value = readBackupConfig();
  change(value);
  writeSecretFile(CONFIG_FILE, value);
}

const newBase = (input: { name: string; password?: string }): DestinationBase => ({
  id: randomUUID(),
  name: input.name,
  enabled: true,
  password: input.password ?? randomBytes(32).toString("base64url"),
});

export function newCloudDestination(input: StartCloudDestinationInput, refreshToken: string): CloudDestination {
  const { provider, folder, clientId, clientSecret } = input;
  return { ...newBase(input), type: provider, folder, clientId, clientSecret, refreshToken };
}

export function newDestination(input: CreateBackupDestinationInput): Destination {
  const base = newBase(input);
  if (input.type === "local") return { ...base, type: "local", path: resolve(input.path ?? DEFAULT_LOCAL_REPO) };
  return {
    ...base,
    type: "s3",
    endpoint: input.endpoint,
    region: input.region || undefined,
    bucket: input.bucket,
    prefix: input.prefix?.replace(/^\/+|\/+$/g, "") || undefined,
    accessKeyId: input.accessKeyId,
    secretAccessKey: input.secretAccessKey,
  };
}

export function destinationLocation(d: Destination): string {
  if (isCloud(d)) return `${CLOUD_PROVIDERS[d.type].label} : ${d.folder}`;
  return d.type === "local" ? d.path : `${d.endpoint}/${[d.bucket, d.prefix].filter(Boolean).join("/")}`;
}

function onSameDisk(d: Destination): boolean {
  if (d.type !== "local") return false;
  try {
    return statSync(d.path).dev === statSync(config.projectsRoot).dev;
  } catch {
    return false;
  }
}

export function publicDestination(d: Destination): BackupDestination {
  return { id: d.id, type: d.type, name: d.name, enabled: d.enabled, location: destinationLocation(d), sameDisk: onSameDisk(d) };
}
