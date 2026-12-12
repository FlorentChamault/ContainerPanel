import { randomBytes } from "node:crypto";
import { request } from "node:http";
import type { AddressInfo } from "node:net";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { announcementReader } from "../src/terminal/shell.js";
import { Browser, createTestApp } from "./helpers.js";

describe("annonces au début de la sortie", () => {
  const read = (...chunks: string[]) => {
    let output = "";
    const { push, found } = announcementReader((data) => (output += data.toString()));
    for (const chunk of chunks) push(Buffer.from(chunk));
    return { output, found };
  };

  it("sont retirées, quel que soit le découpage", () => {
    const text = "CP_TTY=/dev/pts/3\r\nCP_PID=42\r\n/ # écran CP_PID=9\r\n";
    for (const chunks of [[text], [...text], [text.slice(0, 20), text.slice(20)]]) {
      const { output, found } = read(...chunks.map(String));
      expect(found).toEqual({ tty: "/dev/pts/3", pid: "42" });
      expect(output).toBe("/ # écran CP_PID=9\r\n");
    }
  });

  it("laissent passer l'erreur d'une image sans shell", () => {
    expect(read("CP_TTY=/dev/pts/3\r\n", 'OCI runtime exec failed: "sh": not found\r\n').output).toContain("not found");
    expect(read("script: introuvable\n").output).toBe("script: introuvable\n");
  });
});

describe("ouverture d'un terminal", () => {
  let app: FastifyInstance;
  let cookie: string;
  beforeAll(async () => {
    app = await createTestApp();
    await app.listen({ port: 0, host: "127.0.0.1" });
    const response = await new Browser(app).login();
    cookie = `sessionId=${encodeURIComponent(response.cookies.find((c) => c.name === "sessionId")!.value)}`;
  });
  afterAll(() => app.close());

  // Par un vrai port : le passage en WebSocket ne suit pas le chemin des tests ordinaires.
  async function open(headers: Record<string, string>): Promise<number> {
    const { port } = app.server.address() as AddressInfo;
    return new Promise((resolve, reject) => {
      const upgrade = { connection: "Upgrade", upgrade: "websocket", "sec-websocket-version": "13", "sec-websocket-key": randomBytes(16).toString("base64") };
      const call = request({ agent: false, port, host: "127.0.0.1", path: "/api/projects/x/services/web/terminal", headers: { host: "panel.example.com", ...upgrade, ...headers } });
      call.on("upgrade", (response, socket) => (socket.destroy(), resolve(response.statusCode!)));
      call.on("response", (response) => (response.resume(), resolve(response.statusCode!)));
      call.on("error", reject).end();
    });
  }

  it("demande une session", async () => {
    expect(await open({ origin: "https://panel.example.com" })).toBe(401);
  });

  // Un projet hébergé sur projet.example.com partage le « site » du panel : le
  // navigateur joint le cookie à ses requêtes malgré SameSite.
  it("refuse une page d'un autre domaine, même avec le cookie", async () => {
    for (const origin of ["https://projet.example.com", "https://panel.example.com.pirate.fr", "null", ""]) {
      expect(await open({ cookie, origin }), origin).toBe(403);
    }
    expect(await open({ cookie })).toBe(403);
    expect(await open({ cookie, origin: "https://panel.example.com" })).toBe(101);
  });
});
