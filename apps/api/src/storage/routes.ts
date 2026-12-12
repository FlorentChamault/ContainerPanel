import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { type CleanStorageInput, cleanStorageSchema, storageSettingsSchema } from "@containerpanel/shared";
import { requireAuth } from "../auth/guard.js";
import { dockerError, execDocker } from "../projects/compose.js";
import { config } from "../config.js";
import { CleanupError, cleanStorage, cleanupBlocker, cleanupState } from "./clean.js";
import { storageReport } from "./report.js";
import { markScheduled } from "./schedule.js";
import { saveStorageSettings, storageSettings } from "./settings.js";

function describe({ danglingImages, buildCacheDays, images, containers, volumes }: CleanStorageInput): string {
  const count = (n: number, name: string) => (n > 0 ? `${n} ${name}${n > 1 ? "s" : ""}` : null);
  return [
    danglingImages && "anciens builds",
    buildCacheDays !== null && "cache de build",
    count(images.length, "image"),
    count(containers.length, "conteneur"),
    count(volumes.length, "volume"),
  ]
    .filter(Boolean)
    .join(", ");
}

export async function storageRoutes(app: FastifyInstance) {
  app.addHook("preHandler", requireAuth);
  app.setErrorHandler((err, _request, reply) => {
    if (err instanceof CleanupError) return reply.code(409).send({ error: err.message });
    if (err instanceof z.ZodError) return reply.code(400).send({ error: err.issues[0]?.message ?? "Requête invalide." });
    app.log.error(err);
    return reply.code(500).send({ error: `Docker n'a pas pu répondre : ${dockerError(err)}` });
  });

  app.get("/api/system/storage", () => storageReport());

  app.put("/api/system/storage/settings", async (request) => {
    const settings = storageSettingsSchema.parse(request.body);
    // L'activer ne lance rien tout de suite : première fois la nuit suivante.
    if (settings.autoClean && !storageSettings().autoClean) markScheduled();
    saveStorageSettings(settings);
    return settings;
  });

  app.post("/api/system/storage/clean", async (request, reply) => {
    const input = cleanStorageSchema.parse(request.body);
    request.auditTarget = describe(input);
    const blocker = cleanupBlocker();
    if (blocker) throw new CleanupError(blocker);
    // Peut durer plusieurs minutes : la page suit l'avancement avec le GET.
    cleanStorage(input).catch((err) => {
      if (!(err instanceof CleanupError)) app.log.error(err);
    });
    return reply.code(202).send(await cleanupState());
  });

  app.get("/api/system/storage/clean", () => cleanupState());

  // Pour décider avant de supprimer un volume orphelin : ses fichiers les plus
  // récents, lus dans un conteneur jetable (le panel n'a pas accès aux volumes).
  app.get("/api/system/storage/volumes/:name", async (request, reply) => {
    const { name } = request.params as { name: string };
    const report = await storageReport();
    if (!report.volumes.some((v) => v.name === name)) return reply.code(404).send({ error: "Ce volume n'est pas, ou plus, orphelin." });
    const { stdout } = await execDocker(
      ["run", "--rm", "--network", "none", "--mount", `type=volume,src=${name},dst=/volume,readonly`, "--entrypoint", "ls", config.resticImage, "-lAht", "/volume"],
      { timeout: 120_000 },
    );
    return { listing: stdout.split("\n").slice(0, 41).join("\n") };
  });
}
