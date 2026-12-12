import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { config } from "../src/config.js";
import { writeComposeFileRaw } from "../src/projects/compose.js";
import { checkProjectFiles, composeError, composeWarnings, yamlError } from "../src/projects/validate.js";

describe("yamlError", () => {
  it("donne la ligne de l'erreur", () => {
    expect(yamlError("services:\n  web:\n    image: nginx\n   ports: []\n")).toMatch(/^Ligne 4, colonne \d+ : /);
    expect(yamlError("services:\n  web:\n    image: nginx\n")).toBeNull();
  });
});

describe("composeError", () => {
  it("ne recopie jamais un morceau du .env", () => {
    const message = composeError('failed to read /x/.env: line 3: unterminated quoted value "hunter2\nAUTRE=secret', { "/x/.env": ".env" });
    expect(message).toBe("failed to read .env: line 3: unterminated quoted value (valeur masquée)");
  });
});

describe("composeWarnings", () => {
  it("signale les variables absentes et les ports ouverts sur Internet", () => {
    const stderr = 'time="x" level=warning msg="The \\"TOKEN\\" variable is not set. Defaulting to a blank string."\n'.repeat(2);
    const port = (published: string, host_ip?: string) => ({ target: 80, published, protocol: "tcp", host_ip });
    const warnings = composeWarnings(stderr, { services: { web: { ports: [port("8080"), port("8081", "127.0.0.1"), port("8082", "0.0.0.0")] } } });
    expect(warnings).toHaveLength(3);
    expect(warnings[0]).toContain("TOKEN");
    expect(warnings[1]).toContain("8080");
    expect(warnings[2]).toContain("8082");
  });
});

function hasCompose(): boolean {
  try {
    execFileSync("docker", ["compose", "version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

// Ne demande que la CLI (aucun conteneur lancé), absente des images de la CI GitLab.
describe.skipIf(!hasCompose())("avec docker compose", () => {
  const dir = join(config.projectsRoot, "demo");
  const compose = "services:\n  web:\n    image: nginx\n    environment:\n      T: ${TOKEN}\n";
  beforeEach(() => {
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "docker-compose.yml"), compose);
    writeFileSync(join(dir, ".env"), "TOKEN=abc\n");
  });

  it("utilise le .env du projet, ou celui proposé", async () => {
    expect(await checkProjectFiles(dir, { compose })).toEqual({ error: null, warnings: [] });
    const { error, warnings } = await checkProjectFiles(dir, { env: "AUTRE=1\n" });
    expect(error).toBeNull();
    expect(warnings).toEqual([expect.stringContaining("TOKEN")]);
  });

  it("refuse un .env mal écrit sans montrer la valeur, et un compose invalide", async () => {
    const env = await checkProjectFiles(dir, { env: 'TOKEN="hunter2\n' });
    expect(env.error).toContain(".env");
    expect(env.error).not.toContain("hunter2");
    expect((await checkProjectFiles(dir, { compose: "services:\n  web:\n    imag: nginx\n" })).error).toBeTruthy();
  });

  it("laisse enregistrer un .env correct même si le compose est cassé", async () => {
    writeFileSync(join(dir, "docker-compose.yml"), "services:\n  web:\n    image: ${IMAGE:?manquante}\n");
    const { error, warnings } = await checkProjectFiles(dir, { env: "TOKEN=1\n" });
    expect(error).toBeNull();
    expect(warnings[0]).toContain("IMAGE");
  });

  it("ne laisse rien derrière lui", async () => {
    await checkProjectFiles(dir, { env: "A=1\n" });
    expect(readdirSync(config.dockerTmpDir)).toEqual([]);
    expect(readFileSync(join(dir, ".env"), "utf-8")).toBe("TOKEN=abc\n");
  });

  it("remet l'ancien docker-compose.yml si le nouveau est refusé", async () => {
    await expect(writeComposeFileRaw(dir, "services: [")).rejects.toThrow();
    expect(readFileSync(join(dir, "docker-compose.yml"), "utf-8")).toBe(compose);
    const empty = join(config.projectsRoot, "vide");
    mkdirSync(empty, { recursive: true });
    await expect(writeComposeFileRaw(empty, "services: [")).rejects.toThrow();
    expect(existsSync(join(empty, "docker-compose.yml"))).toBe(false);
  });
});
