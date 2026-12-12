import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CREDENTIALS, createTestApp } from "./helpers.js";

let app: FastifyInstance;
let cookie: string;
const HOST = "panel.example.com";
beforeAll(async () => {
  app = await createTestApp();
  const login = await app.inject({ method: "POST", url: "/api/auth/login", payload: CREDENTIALS, headers: { host: HOST, origin: `https://${HOST}` } });
  expect(login.statusCode).toBe(200);
  cookie = `sessionId=${encodeURIComponent(login.cookies.find((c) => c.name === "sessionId")!.value)}`;
});
afterAll(() => app.close());

// Sans corps, comme un formulaire piégé : aucune requête préalable du navigateur ne le bloque.
const send = async (method: "GET" | "POST" | "PUT" | "DELETE", url: string, origin?: string) =>
  (await app.inject({ method, url, headers: { host: HOST, cookie, ...(origin === undefined ? {} : { origin }) } })).statusCode;

describe("origine des demandes", () => {
  it("refuse les actions d'une autre page, même d'un sous-domaine voisin", async () => {
    for (const origin of ["https://projet.example.com", "https://example.com", `https://${HOST}.evil.com`, `https://${HOST}:8443`, "null", ""]) {
      expect(await send("POST", "/api/projects/x/compose/down", origin), origin).toBe(403);
      expect(await send("DELETE", "/api/projects/x", origin), origin).toBe(403);
      expect(await send("PUT", "/api/projects/x/env", origin), origin).toBe(403);
    }
  });

  it("accepte le panel lui-même et les appels hors navigateur", async () => {
    // 404 : le contrôle est passé, le projet n'existe pas.
    expect(await send("DELETE", "/api/projects/x", `https://${HOST}`)).toBe(404);
    expect(await send("DELETE", "/api/projects/x")).toBe(404);
    expect(await send("GET", "/api/projects", "https://projet.example.com")).toBe(200);
  });

  it("ne déconnecte pas sur demande d'une autre page", async () => {
    expect(await send("POST", "/api/auth/logout", "https://projet.example.com")).toBe(403);
    expect(await send("GET", "/api/projects")).toBe(200);
  });
});
