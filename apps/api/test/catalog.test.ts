import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseEnv } from "node:util";
import { beforeAll, describe, expect, it } from "vitest";
import { parse } from "yaml";
import { CATALOG, type CatalogId } from "@containerpanel/shared";
import { config } from "../src/config.js";
import { db } from "../src/db/client.js";
import { migrate } from "../src/db/migrate.js";
import { projects } from "../src/db/schema.js";
import { CatalogError, installCatalogService } from "../src/projects/catalog.js";
import { OVERRIDE_FILE, composeConfigJson, removeServiceDefinition } from "../src/projects/compose.js";
import { resolveProjectDir } from "../src/projects/paths.js";

let hasCompose = true;
try {
  execFileSync("docker", ["compose", "version"], { stdio: "ignore" });
} catch {
  hasCompose = false;
}

function createProject(slug: string, parentId: string | null = null) {
  const project = { id: randomUUID(), slug, name: slug, repoUrl: null, parentId, isGroup: false, createdAt: new Date() };
  db.insert(projects).values(project).run();
  const dir = resolveProjectDir(project);
  mkdirSync(dir, { recursive: true });
  return { project, dir };
}
const install = (project: Parameters<typeof installCatalogService>[0], template: CatalogId, name: string, extra = {}) =>
  installCatalogService(project, { template, name, version: CATALOG[template].versions[0], shareNetwork: false, publish: false, ...extra }, "cp-net-groupe");
const env = (dir: string) => parseEnv(readFileSync(join(dir, ".env"), "utf-8")) as Record<string, string>;

describe.skipIf(!hasCompose)("catalogue", () => {
  // Sans démon Docker (voir setup.ts), `compose config` marche et `up` échoue :
  // le service est défini, jamais démarré.
  beforeAll(() => migrate({ info: () => {} }));

  it("écrit un compose valide pour chaque service, sans port public ni secret en clair", async () => {
    const { project, dir } = createProject("tout");
    for (const id of Object.keys(CATALOG) as CatalogId[]) {
      const result = await install(project, id, id, { publish: true });
      expect(result.startError).toBeTruthy();
      expect(result.ports.every((p) => p.published! >= config.projectPortRangeStart)).toBe(true);
      const definition = (await composeConfigJson(dir))!.services[id];
      expect(definition.healthcheck?.test?.[0]).toBe("CMD-SHELL");
      expect(definition.ports!.every((p) => p.host_ip === "127.0.0.1")).toBe(true);
      const compose = readFileSync(join(dir, "docker-compose.yml"), "utf-8");
      for (const { name, value } of result.variables.filter((v) => /PASSWORD|KEY|URL/.test(v.name))) expect(compose, name).not.toContain(value);
      expect(result.variables.map((v) => v.value)).not.toContain("");
    }
    // Un port par service publié, jamais deux fois le même.
    const ports = Object.values((await composeConfigJson(dir))!.services).flatMap((s) => s.ports!.map((p) => p.published));
    expect(new Set(ports).size).toBe(5);
  });

  it("garde les identifiants d'un service supprimé puis remis, dont le volume existe encore", async () => {
    const { project, dir } = createProject("remis");
    writeFileSync(join(dir, ".env"), "PORT=1");
    const first = await install(project, "postgres", "db");
    removeServiceDefinition(project, dir, "db");
    expect((await composeConfigJson(dir))?.services.db).toBeUndefined();
    const second = await install(project, "postgres", "db");
    expect(second).toMatchObject({ reused: true, variables: first.variables });
    expect(env(dir)).toMatchObject({ PORT: "1", DB_USER: "app" });
    expect(env(dir).DB_URL).toBe(`postgresql://app:${env(dir).DB_PASSWORD}@db:5432/app`);
  });

  it("n'écrit pas dans un docker-compose.yml suivi par git", async () => {
    const { project, dir } = createProject("depot");
    const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=T", "-c", "user.email=t@example.com", ...args], { cwd: dir, stdio: "pipe" }).toString();
    const original = "# commentaire\nservices:\n  web:\n    image: nginx:alpine\n";
    writeFileSync(join(dir, "docker-compose.yml"), original);
    git("init", "-q");
    git("add", ".");
    git("commit", "-qm", "un");

    expect((await install(project, "redis", "cache")).file).toBe(OVERRIDE_FILE);
    expect(readFileSync(join(dir, "docker-compose.yml"), "utf-8")).toBe(original);
    expect(git("status", "--porcelain")).toBe("");
    expect(Object.keys((await composeConfigJson(dir))!.services).sort()).toEqual(["cache", "web"]);

    removeServiceDefinition(project, dir, "cache");
    expect(readFileSync(join(dir, "docker-compose.yml"), "utf-8")).toBe(original);
    expect(Object.keys((await composeConfigJson(dir))!.services)).toEqual(["web"]);
  });

  it("refuse un nom déjà pris dans le projet ou sur le réseau du regroupement", async () => {
    const group = createProject("groupe");
    const a = createProject("a", group.project.id);
    const b = createProject("b", group.project.id);
    const result = await install(a.project, "postgres", "db", { shareNetwork: true });
    expect(result.sharedHost).toBe("cp-a-db");
    expect(parse(readFileSync(join(a.dir, "docker-compose.yml"), "utf-8")).services.db.networks).toEqual(["default", "cp-net-groupe"]);
    await expect(install(a.project, "mysql", "db")).rejects.toThrow(CatalogError);
    await expect(install(b.project, "redis", "db", { shareNetwork: true })).rejects.toThrow("« a »");
    // Hors du réseau partagé, aucun conflit.
    await install(b.project, "redis", "db");
  });

  it("ne laisse rien si Compose refuse le résultat", async () => {
    const { project, dir } = createProject("casse");
    writeFileSync(join(dir, "docker-compose.yml"), "services:\n  web:\n    image: ${ABSENTE:?obligatoire}\n");
    await expect(install(project, "postgres", "db")).rejects.toThrow(CatalogError);
    expect(existsSync(join(dir, ".env"))).toBe(false);
  });
});
