import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { nextRuns } from "../src/projects/tasks.js";
import { lineFilter } from "../src/projects/logs.js";
import { Browser, createTestApp } from "./helpers.js";

let app: FastifyInstance;
let browser: Browser;
let projectId: string;
beforeAll(async () => {
  app = await createTestApp();
  browser = new Browser(app);
  await browser.login();
  projectId = (await browser.post("/api/projects", { name: "Taches" })).json<{ id: string }>().id;
});
afterAll(() => app.close());

const input = { name: "Ménage", service: "web", mode: "exec", command: "rm -rf cache/*", user: null, schedule: "0 3 * * *", timeoutMinutes: 5, enabled: true };
const url = () => `/api/projects/${projectId}/tasks`;

describe("planification", () => {
  it("donne les prochains passages", () => {
    const from = new Date(2026, 11, 12, 10, 0);
    expect(nextRuns("0 3 * * *", 2, from)).toEqual([new Date(2026, 11, 13, 3), new Date(2026, 11, 14, 3)]);
    expect(nextRuns("*/15 * * * *", 1, from)).toEqual([new Date(2026, 11, 12, 10, 15)]);
  });

  it("refuse une expression fausse, à six champs, ou sans échéance", () => {
    for (const schedule of ["", "bonjour", "0 0 3 * * *", "61 * * * *", "0 0 31 2 *"]) expect(() => nextRuns(schedule), schedule).toThrow();
  });
});

describe("tâches d'un projet", () => {
  it("se créent, se modifient et se suppriment", async () => {
    const created = await browser.post(url(), input);
    expect(created.statusCode).toBe(201);
    const task = created.json<{ id: string; nextRunAt: string }>();
    expect(Date.parse(task.nextRunAt)).toBeGreaterThan(Date.now());

    const paused = await browser.put(`${url()}/${task.id}`, { ...input, enabled: false });
    expect(paused.json()).toMatchObject({ enabled: false, nextRunAt: null });
    expect((await browser.get(url())).json()).toHaveLength(1);

    // Une tâche ne se modifie qu'à travers son propre projet.
    const other = (await browser.post("/api/projects", { name: "Autre" })).json<{ id: string }>().id;
    expect((await browser.delete(`/api/projects/${other}/tasks/${task.id}`)).statusCode).toBe(404);

    expect((await browser.delete(`${url()}/${task.id}`)).statusCode).toBe(204);
    expect((await browser.get(url())).json()).toEqual([]);
  });

  it("refuse une saisie invalide", async () => {
    for (const change of [{ schedule: "jamais" }, { command: " " }, { user: "root; id" }, { user: "--privileged" }, { timeoutMinutes: 0 }]) {
      expect((await browser.post(url(), { ...input, ...change })).statusCode, JSON.stringify(change)).toBeGreaterThanOrEqual(400);
    }
    expect((await browser.get(url())).json()).toEqual([]);
  });

  it("garde une trace de l'échec quand Docker ne répond pas", async () => {
    const { id } = (await browser.post(url(), input)).json<{ id: string }>();
    expect((await browser.post(`${url()}/${id}/run`)).statusCode).toBe(202);
    await expect
      .poll(async () => (await browser.get(url())).json<{ runs: { status: string; message: string }[] }[]>()[0].runs[0], { timeout: 5000 })
      .toMatchObject({ status: "failed", trigger: "manual", message: "Le service « web » n'a pas de conteneur en marche." });
  });

  it("disparaissent avec leur projet", async () => {
    expect((await browser.delete(`/api/projects/${projectId}`)).statusCode).toBeLessThan(300);
    expect((await browser.get(url())).statusCode).toBe(404);
  });
});

describe("filtre des logs", () => {
  const keep = (text: string, q?: string, errors?: boolean) => lineFilter({ q, errors })(text);
  it("cherche tous les mots, sans casse, et exclut ceux précédés d'un tiret", () => {
    expect(keep("GET /login Timeout", "timeout login")).toBe(true);
    expect(keep("GET /login", "timeout login")).toBe(false);
    expect(keep("GET /health timeout", "timeout -health")).toBe(false);
    expect(keep("a - b", "-")).toBe(true);
    expect(keep("n'importe quoi")).toBe(true);
  });

  it("reconnaît une erreur sans se tromper sur les mots voisins", () => {
    for (const text of ["ERROR: x", "TypeError: y", "java.io.IOException", '{"level":50}', 'GET / HTTP/1.1" 502 12', "connection failed"]) {
      expect(keep(text, undefined, true), text).toBe(true);
    }
    for (const text of ["terrorist", '"level":30', 'GET / HTTP/1.1" 200 500', "stderr ouvert"]) expect(keep(text, undefined, true), text).toBe(false);
  });
});
