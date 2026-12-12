import { eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { type ProjectGit, repoAccessSchema } from "@containerpanel/shared";
import { requireAuth } from "../auth/guard.js";
import { db } from "../db/client.js";
import { projects } from "../db/schema.js";
import { checkRepo, currentBranch, currentCommit, setRemoteUrl } from "./git.js";
import { accessSummary, createGitKey, newWebhookSecret, readGitSecrets, resolveAccess, writeGitSecrets } from "./gitAccess.js";
import { listDeployments, readDeploymentLog, requestDeployment } from "./gitDeploy.js";
import { resolveProjectDir } from "./paths.js";
import { lastDelivery, webhookPath } from "./webhook.js";

// Accès au dépôt, webhook et déploiements d'un projet cloné depuis Git.
export async function gitRoutes(app: FastifyInstance) {
  app.addHook("preHandler", requireAuth);

  const findProject = (request: { params: unknown }) => {
    const project = db.select().from(projects).where(eq(projects.id, (request.params as { id: string }).id)).get();
    return project?.repoUrl ? { ...project, repoUrl: project.repoUrl } : null;
  };
  const NOT_FOUND = { error: "Projet introuvable, ou sans dépôt Git." };

  async function describeGit(project: NonNullable<ReturnType<typeof findProject>>): Promise<ProjectGit> {
    const dir = resolveProjectDir(project);
    const { access, webhookSecret } = readGitSecrets(project.id);
    const [branch, commit] = await Promise.all([currentBranch(dir), currentCommit(dir)]);
    return {
      repoUrl: project.repoUrl,
      branch,
      commit,
      access: accessSummary(access),
      webhook: { enabled: webhookSecret !== null, path: webhookPath(project.id), lastDelivery: lastDelivery(project.id) },
    };
  }

  app.post("/api/git/keys", async () => createGitKey());

  app.post("/api/git/check", async (request, reply) => {
    const parsed = repoAccessSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.issues[0]?.message ?? "Requête invalide." });
    try {
      return await checkRepo(parsed.data.repoUrl, resolveAccess(parsed.data));
    } catch (err) {
      return reply.code(400).send({ error: (err as Error).message });
    }
  });

  app.get("/api/projects/:id/git", async (request, reply) => {
    const project = findProject(request);
    return project ? describeGit(project) : reply.code(404).send(NOT_FOUND);
  });

  // Vérifié avant d'être enregistré : un accès qui ne marche pas ne remplace
  // jamais celui en place.
  app.put("/api/projects/:id/git/access", async (request, reply) => {
    const project = findProject(request);
    if (!project) return reply.code(404).send(NOT_FOUND);
    const parsed = repoAccessSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.issues[0]?.message ?? "Requête invalide." });
    const { repoUrl } = parsed.data;
    try {
      const access = resolveAccess(parsed.data);
      const check = await checkRepo(repoUrl, access);
      if (!check.ok) return reply.code(400).send({ error: check.error });
      await setRemoteUrl(resolveProjectDir(project), repoUrl);
      writeGitSecrets(project.id, { access });
    } catch (err) {
      return reply.code(400).send({ error: (err as Error).message });
    }
    db.update(projects).set({ repoUrl }).where(eq(projects.id, project.id)).run();
    return describeGit({ ...project, repoUrl });
  });

  // Active le webhook, ou change son secret. Seule réponse qui contient le secret.
  app.post("/api/projects/:id/git/webhook", async (request, reply) => {
    const project = findProject(request);
    if (!project) return reply.code(404).send(NOT_FOUND);
    const secret = newWebhookSecret();
    writeGitSecrets(project.id, { webhookSecret: secret });
    return reply.header("cache-control", "no-store").send({ secret, git: await describeGit(project) });
  });

  app.delete("/api/projects/:id/git/webhook", async (request, reply) => {
    const project = findProject(request);
    if (!project) return reply.code(404).send(NOT_FOUND);
    writeGitSecrets(project.id, { webhookSecret: null });
    return describeGit(project);
  });

  app.get("/api/projects/:id/deployments", async (request, reply) => {
    const project = findProject(request);
    return project ? listDeployments(project.id) : reply.code(404).send(NOT_FOUND);
  });

  app.post("/api/projects/:id/deployments", async (request, reply) => {
    const project = findProject(request);
    if (!project) return reply.code(404).send(NOT_FOUND);
    return reply.code(202).send(requestDeployment(project, "manual", app.log));
  });

  app.get("/api/projects/:id/deployments/:deploymentId/log", async (request, reply) => {
    const { id, deploymentId } = request.params as { id: string; deploymentId: string };
    const log = readDeploymentLog(id, deploymentId);
    return log === null ? reply.code(404).send({ error: "Déploiement introuvable." }) : { log };
  });
}
