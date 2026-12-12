import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import type { IncomingHttpHeaders } from "node:http";
import { eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import type { ProjectGit } from "@containerpanel/shared";
import { db } from "../db/client.js";
import { projects } from "../db/schema.js";
import { currentBranch } from "./git.js";
import { readGitSecrets } from "./gitAccess.js";
import { requestDeployment } from "./gitDeploy.js";
import { resolveProjectDir } from "./paths.js";

// Webhook Git : seule route du panel, avec la connexion, ouverte sans session.
// L'expéditeur prouve qu'il connaît le secret du projet, et ne peut rien choisir
// d'autre que le moment : on déploie toujours la branche déjà suivie.

export const webhookPath = (projectId: string) => `/api/webhooks/git/${projectId}`;

const deliveries = new Map<string, NonNullable<ProjectGit["webhook"]["lastDelivery"]>>();
export const lastDelivery = (projectId: string) => deliveries.get(projectId) ?? null;

const header = (headers: IncomingHttpHeaders, name: string): string | null => {
  const value = headers[name];
  return typeof value === "string" ? value : null;
};

// Condensés : longueurs toujours égales, comparaison à durée constante.
const sameSecret = (a: string, b: string) =>
  timingSafeEqual(createHash("sha256").update(a).digest(), createHash("sha256").update(b).digest());

// GitHub, Gitea et Forgejo signent le corps ; GitLab envoie le secret lui-même.
export function isAuthentic(headers: IncomingHttpHeaders, body: Buffer, secret: string): boolean {
  const signature = header(headers, "x-hub-signature-256") ?? header(headers, "x-gitea-signature") ?? header(headers, "x-forgejo-signature");
  if (signature) return sameSecret(signature.replace(/^sha256=/, ""), createHmac("sha256", secret).update(body).digest("hex"));
  const token = header(headers, "x-gitlab-token");
  return token !== null && sameSecret(token, secret);
}

// Branche poussée ; null pour tout autre évènement (test, tag, suppression…).
export function pushedBranch(headers: IncomingHttpHeaders, body: Buffer): string | null {
  const event = header(headers, "x-github-event") ?? header(headers, "x-gitea-event") ?? header(headers, "x-gitlab-event");
  if (event !== "push" && event !== "Push Hook") return null;
  const text = body.toString("utf-8");
  // Format proposé par défaut par GitHub : le JSON dans un champ de formulaire.
  const isForm = header(headers, "content-type")?.startsWith("application/x-www-form-urlencoded");
  const payload = JSON.parse(isForm ? (new URLSearchParams(text).get("payload") ?? "") : text) as { ref?: unknown; after?: unknown } | null;
  if (typeof payload?.ref !== "string" || /^0+$/.test(String(payload.after))) return null;
  return /^refs\/heads\/(.+)$/.exec(payload.ref)?.[1] ?? null;
}

export async function webhookRoutes(app: FastifyInstance) {
  // La signature porte sur le corps exact, avant toute interprétation.
  app.removeAllContentTypeParsers();
  app.addContentTypeParser("*", { parseAs: "buffer" }, (_request, body, done) => done(null, body));

  app.post("/api/webhooks/git/:id", { bodyLimit: 5 * 1024 * 1024 }, async (request, reply) => {
    const { id } = request.params as { id: string };
    const body = Buffer.isBuffer(request.body) ? request.body : Buffer.alloc(0);
    const project = db.select().from(projects).where(eq(projects.id, id)).get();
    const secret = project?.repoUrl ? readGitSecrets(project.id).webhookSecret : null;
    // Même réponse pour un projet inconnu, sans webhook ou un mauvais secret.
    if (!project || !secret || !isAuthentic(request.headers, body, secret)) {
      if (project && secret) deliveries.set(id, { at: new Date().toISOString(), outcome: "Refusé : secret incorrect." });
      return reply.code(401).send({ error: "Signature invalide." });
    }

    const answer = (code: number, outcome: string) => {
      deliveries.set(id, { at: new Date().toISOString(), outcome });
      return reply.code(code).send({ message: outcome });
    };
    let branch: string | null;
    try {
      branch = pushedBranch(request.headers, body);
    } catch {
      return answer(400, "Contenu illisible.");
    }
    if (branch === null) return answer(200, "Reçu. Seul un push sur une branche déclenche un déploiement.");
    const followed = await currentBranch(resolveProjectDir(project));
    if (branch !== followed) return answer(200, `Push sur « ${branch} » ignoré : le projet suit « ${followed ?? "aucune branche"} ».`);
    requestDeployment(project, "webhook", app.log);
    return answer(202, `Push sur « ${branch} » : déploiement demandé.`);
  });
}
