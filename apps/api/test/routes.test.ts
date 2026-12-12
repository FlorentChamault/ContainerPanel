import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import { beforeAll, describe, expect, it } from "vitest";
import { MASKED_VALUE } from "@containerpanel/shared";
import { AUDIT_IGNORED, AUDIT_LABELS } from "../src/audit/actions.js";
import { db } from "../src/db/client.js";
import { auditLog, projects } from "../src/db/schema.js";
import { resolveProjectDir } from "../src/projects/paths.js";
import { Browser, createTestApp } from "./helpers.js";

let app: FastifyInstance;
let browser: Browser;
beforeAll(async () => {
  app = await createTestApp();
  browser = new Browser(app);
  await browser.login();
});

// Toutes les routes réellement enregistrées, telles que Fastify les connaît.
function allRoutes(): string[] {
  const routes: string[] = [];
  const stack: string[] = [];
  for (const line of app.printRoutes({ commonPrefix: false }).split("\n")) {
    const match = /^([│ ]*)[├└]── (\S+) \(([^)]+)\)/.exec(line);
    if (!match) continue;
    const depth = match[1].length / 4;
    stack.length = depth;
    stack.push(match[2]);
    for (const method of match[3].split(", ")) routes.push(`${method} ${stack.join("")}`);
  }
  return routes;
}

describe("toutes les routes", () => {
  it("sont listées par ce test", () => {
    const routes = allRoutes();
    expect(routes).toEqual(expect.arrayContaining(["GET /api/projects", "PUT /api/projects/:id/env", "POST /api/auth/login", "DELETE /api/notifications/:id"]));
    expect(routes.length).toBeGreaterThan(80);
  });

  it("exigent une connexion, sauf celles qui servent à se connecter", async () => {
    const open = new Set(["GET /health", "HEAD /health", "POST /api/auth/login", "POST /api/auth/login/code", "POST /api/auth/logout"]);
    // « POST /api/webhooks/git/:id » n'est pas dans cette liste : sans signature, elle répond 401 aussi.
    for (const route of allRoutes()) {
      if (open.has(route)) continue;
      const [method, url] = route.split(" ") as ["GET", string];
      const response = await app.inject({ method, url: url.replace(/:\w+/g, "x"), payload: method === "GET" || method === "HEAD" ? undefined : {} });
      expect(response.statusCode, route).toBe(401);
    }
  });

  it("qui modifient quelque chose ont un nom dans le journal d'audit", () => {
    const changing = allRoutes().filter((route) => !/^(GET|HEAD|OPTIONS) /.test(route));
    expect(changing.filter((route) => !(route in AUDIT_LABELS) && !AUDIT_IGNORED.has(route))).toEqual([]);
    const known = new Set(changing);
    expect([...Object.keys(AUDIT_LABELS), ...AUDIT_IGNORED].filter((route) => !known.has(route))).toEqual([]);
  });
});

describe(".env d'un projet", () => {
  const id = randomUUID();
  const url = `/api/projects/${id}/env`;
  let path: string;
  beforeAll(() => {
    const project = { id, slug: "secret", name: "Projet secret", repoUrl: null, parentId: null, isGroup: false, createdAt: new Date() };
    db.insert(projects).values(project).run();
    mkdirSync(resolveProjectDir(project), { recursive: true });
    path = join(resolveProjectDir(project), ".env");
    writeFileSync(path, "PORT=3000\nAPI_KEY=sk-secret\n");
  });

  it("arrive masqué ; l'afficher laisse une trace", async () => {
    const file = (await browser.get(url)).json();
    expect(file.content).toBe(`PORT=3000\nAPI_KEY=${MASKED_VALUE}\n`);
    db.delete(auditLog).run();
    const revealed = await browser.post(`${url}/reveal`, { content: file.content.replace("3000", "4000"), version: file.version });
    expect(revealed.json().content).toBe("PORT=4000\nAPI_KEY=sk-secret\n");
    expect(revealed.headers["cache-control"]).toBe("no-store");
    expect(db.select().from(auditLog).all()).toMatchObject([{ label: "Affichage des secrets du .env", target: "Projet secret" }]);
  });

  it("refuse d'écraser un fichier modifié entre-temps", async () => {
    const file = (await browser.get(url)).json();
    writeFileSync(path, "PORT=3000\nAPI_KEY=sk-autre\n");
    for (const response of [await browser.put(url, file), await browser.post(`${url}/reveal`, file)]) expect(response.statusCode).toBe(409);
    expect(readFileSync(path, "utf-8")).toContain("sk-autre");
  });

  it("refuse une valeur masquée impossible à retrouver", async () => {
    const file = (await browser.get(url)).json();
    const response = await browser.put(url, { ...file, content: file.content.replace("API_KEY", "AUTRE_CLE") });
    expect(response.statusCode).toBe(400);
    expect(response.json().error).toContain("AUTRE_CLE");
  });
});
