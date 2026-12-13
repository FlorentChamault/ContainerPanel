import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { config } from "../src/config.js";
import { db } from "../src/db/client.js";
import { migrate } from "../src/db/migrate.js";
import { projects } from "../src/db/schema.js";
import { readProjectCaddyfile, writeProjectCaddyfile } from "../src/proxy/projectCaddyfile.js";
import { saveMainCaddyfile, saveProjectCaddyfile, syncCaddyImports } from "../src/proxy/sync.js";

const dir = (slug: string) => join(config.projectsRoot, slug);
const onDisk = () => readFileSync(config.caddyfilePath, "utf-8");
const importOf = (slug: string) => `import ${join(dir(slug), "containerpanel.caddy")}`;

// Un Caddy qui accepte la syntaxe (/adapt), puis refuse ou non de charger (/load).
let refuse: "adapt" | "load" | null;
beforeAll(() => {
  migrate({ info: () => {} });
  for (const slug of ["boutique", "blog"]) {
    mkdirSync(dir(slug), { recursive: true });
    writeProjectCaddyfile(dir(slug), `# ${slug}`);
    db.insert(projects).values({ id: slug, slug, name: slug, createdAt: new Date() }).run();
  }
});
beforeEach(async () => {
  refuse = null;
  vi.stubGlobal("fetch", async (url: string) =>
    refuse !== null && url.endsWith(`/${refuse}`) ? new Response('{"error":"refusé"}', { status: 400 }) : new Response('{"result":{}}'),
  );
  writeFileSync(config.caddyfilePath, "# admin\n");
  await syncCaddyImports();
});
afterEach(() => vi.unstubAllGlobals());

it("enregistre une config acceptée, avec les imports des projets", async () => {
  await saveMainCaddyfile("# nouvelle\n");
  expect(onDisk()).toContain("# nouvelle");
  expect(onDisk()).toContain(importOf("boutique"));
});

it("garde l'ancien Caddyfile si Caddy refuse la nouvelle config, à la lecture ou au chargement", async () => {
  const before = onDisk();
  for (const step of ["adapt", "load"] as const) {
    refuse = step;
    await expect(saveMainCaddyfile("# mauvaise\n")).rejects.toThrow(/refusé/);
    expect(onDisk(), step).toBe(before);
  }
});

it("garde l'ancien fichier d'un projet si le chargement échoue", async () => {
  const before = onDisk();
  refuse = "load";
  await expect(saveProjectCaddyfile(dir("boutique"), "# mauvais")).rejects.toThrow(/refusé/);
  expect(readProjectCaddyfile(dir("boutique"))).toBe("# boutique");
  expect(onDisk()).toBe(before);
});

it("ne remet jamais l'import d'un projet dont le fichier a disparu", async () => {
  rmSync(dir("blog"), { recursive: true });
  refuse = "load";
  await expect(syncCaddyImports()).rejects.toThrow(/refusé/);
  expect(onDisk()).not.toContain(importOf("blog"));
  expect(onDisk()).toContain(importOf("boutique"));
});
