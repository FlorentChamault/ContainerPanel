import type { WebSocket } from "@fastify/websocket";
import { eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { terminalMessageSchema } from "@containerpanel/shared";
import { recordAudit } from "../audit/log.js";
import { requireAuth } from "../auth/guard.js";
import { requireSameOrigin } from "../auth/origin.js";
import { isSessionOpen } from "../auth/sessions.js";
import { db } from "../db/client.js";
import { projects } from "../db/schema.js";
import { composeFileExists, serviceContainerId } from "../projects/compose.js";
import { resolveProjectDir } from "../projects/paths.js";
import { openShell } from "./shell.js";

const MAX_TERMINALS = 10;
const IDLE_TIMEOUT_MS = 30 * 60_000;
const CHECK_INTERVAL_MS = 15_000;
const MAX_BUFFERED_BYTES = 1024 * 1024;

let openTerminals = 0;

const clamp = (value: unknown, fallback: number) => Math.min(Math.max(Math.trunc(Number(value)) || fallback, 2), 1000);

export async function terminalRoutes(app: FastifyInstance) {
  app.addHook("preHandler", requireAuth);
  // Une connexion WebSocket est un GET : le contrôle général ne la couvre pas.
  app.addHook("preHandler", requireSameOrigin);

  app.get("/api/projects/:id/services/:name/terminal", { websocket: true }, async (socket: WebSocket, request) => {
    const { id, name } = request.params as { id: string; name: string };
    const query = request.query as { cols?: string; rows?: string };
    const refuse = (reason: string) => socket.close(4000, reason);

    // Frappes arrivées pendant la recherche du conteneur.
    const early: string[] = [];
    let onMessage = (data: string): void => void early.push(data);
    socket.on("message", (data) => onMessage(String(data)));
    socket.on("error", () => socket.terminate());

    const project = db.select().from(projects).where(eq(projects.id, id)).get();
    if (!project) return refuse("Projet introuvable.");
    if (openTerminals >= MAX_TERMINALS) return refuse("Trop de terminaux ouverts.");
    openTerminals++;
    let release = () => {
      release = () => {};
      openTerminals--;
    };
    const dir = resolveProjectDir(project);
    const container = composeFileExists(dir) ? await serviceContainerId(dir, name).catch(() => null) : null;
    if (!container || socket.readyState !== socket.OPEN) {
      release();
      return refuse("Ce service n'a pas de conteneur en marche.");
    }

    const target = `${project.name} / ${name}`;
    recordAudit(request, { label: "Ouverture d'un terminal", target, ok: true, status: 101 });

    const shell = openShell(container, { cols: clamp(query.cols, 80), rows: clamp(query.rows, 24) }, {
      onOutput: (data) => {
        if (socket.readyState !== socket.OPEN) return;
        // Une commande bavarde ne doit pas remplir la mémoire du panel.
        if (socket.bufferedAmount > MAX_BUFFERED_BYTES) shell.pause();
        socket.send(data, () => shell.resume());
      },
      onExit: () => socket.close(1000, "Session terminée."),
    });

    let lastInput = Date.now();
    onMessage = (data) => {
      let message: unknown;
      try {
        message = JSON.parse(data);
      } catch {
        return;
      }
      const parsed = terminalMessageSchema.safeParse(message);
      if (!parsed.success) return;
      if (parsed.data.type === "resize") return shell.resize(parsed.data.cols, parsed.data.rows);
      lastInput = Date.now();
      shell.write(parsed.data.data);
    };
    for (const data of early) onMessage(data);

    let alive = true;
    socket.on("pong", () => (alive = true));
    const sessionId = request.session.sessionStoreId;
    const timer = setInterval(() => {
      if (!isSessionOpen(sessionId)) return socket.close(4001, "Vous avez été déconnecté du panel.");
      if (Date.now() - lastInput > IDLE_TIMEOUT_MS) return socket.close(4002, "Fermé après 30 minutes sans activité.");
      if (!alive) return socket.terminate();
      alive = false;
      socket.ping();
    }, CHECK_INTERVAL_MS);

    socket.on("close", () => {
      clearInterval(timer);
      shell.close();
      release();
    });
  });
}
