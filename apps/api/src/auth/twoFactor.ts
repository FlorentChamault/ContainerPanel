import { createHash, randomBytes } from "node:crypto";
import { join } from "node:path";
import type { TwoFactorStatus } from "@containerpanel/shared";
import { config } from "../config.js";
import { readSecretFile, writeSecretFile } from "../secretFile.js";
import { rmSync } from "node:fs";
import { base32Encode, verifyTotp } from "./totp.js";

// Supprimer ce fichier désactive la double authentification : c'est le recours
// documenté quand le téléphone et les codes de secours sont perdus
// (docs/security.md). Relu à chaque fois, donc sans redémarrer le panel.
const FILE = join(config.secretsDir, "two-factor.json");
const RECOVERY_CODES = 10;

interface TwoFactorConfig {
  secret: string;
  enabledAt: string;
  // Empreintes des codes de secours encore utilisables. SHA-256 suffit : ils
  // sont aléatoires (80 bits), pas choisis par quelqu'un.
  recoveryCodes: string[];
  // Période du dernier code accepté (voir verifyTotp).
  lastStep: number;
}

const read = () => readSecretFile<TwoFactorConfig>(FILE);

const normalizeRecoveryCode = (code: string) => code.toUpperCase().replace(/[^A-Z2-7]/g, "");
const hash = (code: string) => createHash("sha256").update(normalizeRecoveryCode(code)).digest("hex");

function newRecoveryCodes(): string[] {
  return Array.from({ length: RECOVERY_CODES }, () => base32Encode(randomBytes(10)).match(/.{4}/g)!.join("-"));
}

export function isTwoFactorEnabled(): boolean {
  return read() !== null;
}

export function twoFactorStatus(): TwoFactorStatus {
  const current = read();
  return { enabled: current !== null, enabledAt: current?.enabledAt ?? null, recoveryCodesLeft: current?.recoveryCodes.length ?? 0 };
}

// Renvoie les codes de secours en clair (affichés une seule fois), ou null si le
// code ne correspond pas au secret.
export function enableTwoFactor(secret: string, code: string): string[] | null {
  const step = verifyTotp(secret, code);
  if (step === null) return null;
  const codes = newRecoveryCodes();
  writeSecretFile(FILE, {
    secret,
    enabledAt: new Date().toISOString(),
    recoveryCodes: codes.map(hash),
    lastStep: step,
  } satisfies TwoFactorConfig);
  return codes;
}

export function disableTwoFactor(): void {
  rmSync(FILE, { force: true });
}

export function renewRecoveryCodes(): string[] {
  const current = read();
  if (!current) throw new Error("La double authentification n'est pas activée.");
  const codes = newRecoveryCodes();
  writeSecretFile(FILE, { ...current, recoveryCodes: codes.map(hash) });
  return codes;
}

// Accepte un code de l'application ou un code de secours ; dans les deux cas il
// ne peut pas resservir.
export function consumeSecondFactor(input: string): "totp" | "recovery" | null {
  const current = read();
  if (!current) return null;
  const step = verifyTotp(current.secret, input.replace(/\s/g, ""), current.lastStep);
  if (step !== null) {
    writeSecretFile(FILE, { ...current, lastStep: step });
    return "totp";
  }
  const digest = hash(input);
  if (!current.recoveryCodes.includes(digest)) return null;
  writeSecretFile(FILE, { ...current, recoveryCodes: current.recoveryCodes.filter((c) => c !== digest) });
  return "recovery";
}
