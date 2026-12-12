import { randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { type AddressInfo, createServer } from "node:net";
import { join } from "node:path";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { db } from "../src/db/client.js";
import { migrate } from "../src/db/migrate.js";
import { projects } from "../src/db/schema.js";
import { listServices } from "../src/projects/compose.js";
import { resolveProjectDir } from "../src/projects/paths.js";
import { checkPortConflicts } from "../src/projects/ports.js";

vi.mock("../src/projects/compose.js", async (original) => ({ ...(await original<object>()), listServices: vi.fn() }));

// Deux ports réellement occupés, comme par un conteneur en marche.
const servers = [createServer(), createServer()];
const listening = () => servers.map((s) => (s.address() as AddressInfo).port);
beforeAll(async () => {
  migrate({ info: () => {} });
  await Promise.all(servers.map((s) => new Promise<void>((done) => s.listen(0, "127.0.0.1", done))));
});
afterAll(() => servers.forEach((s) => s.close()));

it("un service en marche n'est pas en conflit avec ses propres ports, même s'il en publie plusieurs", async () => {
  const project = { id: randomUUID(), slug: "stockage", name: "stockage", repoUrl: null, parentId: null, isGroup: false, createdAt: new Date() };
  db.insert(projects).values(project).run();
  const dir = resolveProjectDir(project);
  mkdirSync(dir, { recursive: true });
  const ports = listening();
  writeFileSync(join(dir, "docker-compose.yml"), `services:\n  s3:\n    image: x\n    ports:\n${ports.map((p, i) => `      - "127.0.0.1:${p}:900${i}"\n`).join("")}`);

  const service = (status: string) =>
    [{ name: "s3", status, definition: { ports: ports.map((p) => ({ published: String(p) })) } }] as unknown as Awaited<ReturnType<typeof listServices>>;
  vi.mocked(listServices).mockResolvedValue(service("running"));
  expect(await checkPortConflicts(project)).toEqual([]);

  // Arrêté : les ports sont pris par quelqu'un d'autre.
  vi.mocked(listServices).mockResolvedValue(service("exited"));
  expect((await checkPortConflicts(project)).map((c) => c.port).sort()).toEqual([...ports].sort());
});
