import { randomUUID } from "node:crypto";
import { createServer } from "node:net";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, expect, it } from "vitest";
import { config } from "../src/config.js";
import { db } from "../src/db/client.js";
import { migrate } from "../src/db/migrate.js";
import { projects } from "../src/db/schema.js";
import { resolveProjectDir } from "../src/projects/paths.js";
import { allocatePort } from "../src/projects/ports.js";
import { uniqueSlug } from "../src/projects/slug.js";
import { writeProjectCaddyfile } from "../src/proxy/projectCaddyfile.js";
import { withProjectImports } from "../src/proxy/sync.js";

function addProject(slug: string, parentId: string | null = null) {
  const project = { id: randomUUID(), slug, name: slug, repoUrl: null, parentId, isGroup: false, createdAt: new Date() };
  db.insert(projects).values(project).run();
  const dir = resolveProjectDir(project);
  mkdirSync(dir, { recursive: true });
  return { ...project, dir };
}

beforeAll(() => migrate({ info: () => {} }));

it("donne un identifiant propre et unique à chaque projet", () => {
  expect(uniqueSlug("Été à Montréal !")).toBe("ete-a-montreal");
  expect(uniqueSlug("../../etc")).toBe("etc");
  expect(uniqueSlug("🚀")).toBe("project");
  addProject("boutique");
  expect(uniqueSlug("Boutique")).toBe("boutique-2");
});

it("range un sous-projet dans le dossier de son parent", () => {
  const parent = addProject("groupe");
  const child = addProject("enfant", parent.id);
  expect(child.dir).toBe(join(config.projectsRoot, "groupe", "enfant"));
});

it("n'attribue ni un port déjà déclaré (même dans un sous-projet) ni un port occupé", async () => {
  const start = config.projectPortRangeStart;
  const parent = addProject("ports");
  const child = addProject("ports-enfant", parent.id);
  const compose = (port: number) => `services:\n  web:\n    image: nginx\n    ports: ["127.0.0.1:${port}:80"]\n`;
  const first = await allocatePort();
  expect(first).toBeGreaterThanOrEqual(start);
  writeFileSync(join(child.dir, "docker-compose.yml"), compose(first));
  const second = await allocatePort();
  expect(second).toBeGreaterThan(first);

  const server = createServer();
  await new Promise<void>((resolve) => server.listen(second, "127.0.0.1", resolve));
  expect(await allocatePort()).toBeGreaterThan(second);
  server.close();
  expect(await allocatePort(new Set([second]))).toBeGreaterThan(second);
});

it("régénère le bloc d'imports Caddy sans toucher au reste", () => {
  const { dir } = addProject("site");
  addProject("sans-fichier-caddy");
  writeProjectCaddyfile(dir, "site.fr {\n}\n");
  const admin = "panel.fr {\n\treverse_proxy 127.0.0.1:3000\n}\n";
  const once = withProjectImports(admin);
  expect(once.startsWith(admin.trimEnd())).toBe(true);
  expect(once.match(/^import /gm)).toHaveLength(1);
  expect(withProjectImports(once)).toBe(once);
  expect(withProjectImports(`${once}\nautre.fr {\n}\n`)).toContain("\nautre.fr {");
});
