import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { mkdir, rename, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { and, eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import {
  DEFAULT_APP_PORT,
  createProjectSchema,
  createServiceSchema,
  installCatalogSchema,
  repoAccessSchema,
  saveFileSchema,
  updateProjectSchema,
  wordpressWizardSchema,
  type CatalogOptions,
} from "@containerpanel/shared";
import { requireAuth } from "../auth/guard.js";
import { db } from "../db/client.js";
import { projectBackupSettings, projects, serviceSettings } from "../db/schema.js";
import { readProjectCaddyfile, writeProjectCaddyfile } from "../proxy/projectCaddyfile.js";
import { saveProjectCaddyfile, syncCaddyImports } from "../proxy/sync.js";
import {
  addService,
  composeDownAll,
  composeFlushAll,
  composeRebuildAll,
  composeRestartAll,
  composeUpAll,
  listProjectImages,
  listProjectVolumes,
  listServices,
  readComposeFileRaw,
  readOverrideRaw,
  removeServiceDefinition,
  serviceContainerId,
  serviceLogs,
  pruneProjectImages,
  serviceRebuild,
  serviceRemove,
  serviceRestart,
  serviceStop,
  serviceUp,
  writeComposeFileRaw,
} from "./compose.js";
import { CatalogError, installCatalogService } from "./catalog.js";
import { isDeploying, trackOperation } from "./deploymentState.js";
import {
  assertAvailable,
  describeServices,
  discardTemporary,
  requestServiceRollover,
  requestStackRebuild,
  setZeroDowntime,
  stackRollover,
  usesRollover,
} from "./deployments.js";
import { containerStats } from "./docker.js";
import { maskEnv, unmaskEnv } from "./envFile.js";
import { FILE_CHANGED, editedFile, fileVersion } from "./fileVersion.js";
import { createProjectWorkspace, scaffoldServiceCode } from "./generator.js";
import { pullRepo } from "./git.js";
import { type GitAccess, deleteGitSecrets, readGitSecrets, resolveAccess, writeGitSecrets } from "./gitAccess.js";
import { deleteProjectDeployments } from "./gitDeploy.js";
import { excludeFromGit } from "./gitExclude.js";
import { createNetwork, networkInfo, removeNetwork, sharedNetworkName } from "./network.js";
import { resolveProjectDir } from "./paths.js";
import { allocatePort, checkPortConflicts } from "./ports.js";
import { buildServiceDefinition } from "./serviceTemplates.js";
import { uniqueSlug } from "./slug.js";
import { provisionWordPress } from "./templates/wordpress.js";
import { checkProjectFiles, composeError } from "./validate.js";

const DEPLOYING = "Un déploiement ou un remplacement est en cours dans ce projet.";

function hasChildren(projectId: string): boolean {
  return Boolean(db.select({ id: projects.id }).from(projects).where(eq(projects.parentId, projectId)).get());
}

function formatConflicts(conflicts: { port: number; reason: string }[]): string {
  return `Port(s) en conflit : ${conflicts.map((c) => `${c.port} (${c.reason})`).join(", ")}.`;
}

// Un seul niveau de regroupement : le parent choisi doit exister, ne pas
// avoir lui-même de parent, et le projet qu'on rattache ne doit pas déjà
// avoir des enfants (sinon on obtiendrait une chaîne à 2 niveaux).
function validateParent(parentId: string, forProjectId?: string): string | null {
  if (parentId === forProjectId) return "Un projet ne peut pas être son propre parent.";
  const parent = db.select().from(projects).where(eq(projects.id, parentId)).get();
  if (!parent) return "Projet parent introuvable.";
  if (parent.parentId) return "Ce projet est déjà un sous-projet — impossible de l'utiliser comme parent (un seul niveau autorisé).";
  if (forProjectId && hasChildren(forProjectId)) {
    return "Ce projet a déjà des sous-projets — impossible de lui assigner un parent (un seul niveau autorisé).";
  }
  return null;
}

// Le réseau partagé d'un service est celui de son projet s'il est lui-même
// un regroupement, sinon celui de son parent (s'il en a un). Retourne le nom
// du réseau uniquement s'il existe déjà (créé explicitement depuis la page
// du projet parent) — jamais créé implicitement à la création d'un service.
async function attachableNetwork(project: { slug: string; parentId: string | null; isGroup: boolean }): Promise<string | null> {
  const scopeSlug = project.isGroup
    ? project.slug
    : project.parentId
      ? db.select({ slug: projects.slug }).from(projects).where(eq(projects.id, project.parentId)).get()?.slug
      : null;
  if (!scopeSlug) return null;
  const name = sharedNetworkName(scopeSlug);
  return (await networkInfo(name)).exists ? name : null;
}

// La config Caddy n'est plus en DB mais dans le fichier du projet (voir
// proxy/projectCaddyfile.ts) — rajoutée aux réponses pour garder le contrat
// `Project` du package shared (utilisée par le front pour lister les domaines).
function withCaddyConfig<T extends { slug: string; parentId: string | null }>(project: T): T & { caddyConfig: string | null } {
  return { ...project, caddyConfig: readProjectCaddyfile(resolveProjectDir(project)) || null };
}

function readEnvFile(dir: string): string {
  const path = join(dir, ".env");
  return existsSync(path) ? readFileSync(path, "utf-8") : "";
}

// .env reçu de l'éditeur, où les valeurs non affichées sont encore masquées.
function unmaskDraft(dir: string, body: unknown): { content: string; onDisk: string } | { error: string; status: 400 | 409 } {
  const parsed = saveFileSchema.safeParse(body);
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Requête invalide.", status: 400 };
  const onDisk = readEnvFile(dir);
  if (fileVersion(onDisk) !== parsed.data.version) return { ...FILE_CHANGED, status: 409 };
  try {
    return { content: unmaskEnv(parsed.data.content, onDisk), onDisk };
  } catch (err) {
    return { error: (err as Error).message, status: 400 };
  }
}

export async function projectRoutes(app: FastifyInstance) {
  app.addHook("preHandler", requireAuth);

  app.get("/api/projects", async () => {
    return db.select().from(projects).all().map(withCaddyConfig);
  });

  app.get("/api/projects/:id", async (request, reply) => {
    const { id } = request.params as { id: string };
    const project = db.select().from(projects).where(eq(projects.id, id)).get();
    if (!project) return reply.code(404).send({ error: "Projet introuvable." });
    return withCaddyConfig(project);
  });

  // Crée uniquement l'espace de travail (dossier + éventuel git clone du
  // repo entier, qui peut déjà contenir son propre docker-compose.yml).
  // Aucun conteneur n'est démarré ici — voir les routes /services.
  app.post("/api/projects", async (request, reply) => {
    const parsed = createProjectSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: parsed.error.issues[0]?.message ?? "Requête invalide." });
    }
    const { name, repoUrl, parentId, isGroup } = parsed.data;
    request.auditTarget = name;
    let access: GitAccess = { type: "server" };
    if (repoUrl && parsed.data.access) {
      const repo = repoAccessSchema.safeParse({ repoUrl, access: parsed.data.access });
      if (!repo.success) return reply.code(400).send({ error: repo.error.issues[0]?.message ?? "Requête invalide." });
      try {
        access = resolveAccess(repo.data);
      } catch (err) {
        return reply.code(400).send({ error: (err as Error).message });
      }
    }

    let parentSlug: string | null = null;
    if (parentId) {
      const error = validateParent(parentId);
      if (error) return reply.code(400).send({ error });
      parentSlug = db.select({ slug: projects.slug }).from(projects).where(eq(projects.id, parentId)).get()!.slug;
    }

    const slug = uniqueSlug(name);
    const id = randomUUID();

    try {
      const dir = await createProjectWorkspace({ slug, parentSlug, repo: repoUrl ? { url: repoUrl, access } : undefined });
      writeProjectCaddyfile(dir, "");
      if (access.type !== "server") writeGitSecrets(id, { access });
    } catch (err) {
      return reply.code(500).send({ error: `Échec de la création du projet : ${(err as Error).message}` });
    }

    db.insert(projects)
      .values({ id, slug, name, repoUrl: repoUrl ?? null, parentId: parentId ?? null, isGroup: isGroup ?? false, createdAt: new Date() })
      .run();
    await syncCaddyImports().catch((err) => app.log.warn(err, "ajout de l'import Caddy du projet échoué"));
    return reply.code(201).send(withCaddyConfig(db.select().from(projects).where(eq(projects.id, id)).get()!));
  });

  // Provisionne un site WordPress complet (compose WordPress+MySQL dédié,
  // installation WP-CLI, route Caddy, credentials générés) — voir
  // templates/wordpress.ts pour le détail des étapes et le rollback.
  app.post("/api/projects/wordpress", async (request, reply) => {
    const parsed = wordpressWizardSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: parsed.error.issues[0]?.message ?? "Requête invalide." });
    }
    request.auditTarget = parsed.data.siteName;
    try {
      return reply.code(201).send(await provisionWordPress(parsed.data));
    } catch (err) {
      return reply.code(500).send({ error: `Échec du provisionnement WordPress : ${(err as Error).message}` });
    }
  });

  app.patch("/api/projects/:id", async (request, reply) => {
    const { id } = request.params as { id: string };
    const project = db.select().from(projects).where(eq(projects.id, id)).get();
    if (!project) return reply.code(404).send({ error: "Projet introuvable." });

    const parsed = updateProjectSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: parsed.error.issues[0]?.message ?? "Requête invalide." });
    }

    const { parentId, isGroup } = parsed.data;
    if (parentId) {
      const error = validateParent(parentId, id);
      if (error) return reply.code(400).send({ error });
    }

    // Le dossier physique du projet dépend de son parent (imbriqué ou pas) —
    // s'il change, on déplace le dossier sur disque avant de toucher la DB,
    // pour ne jamais laisser DB et filesystem incohérents.
    if (parentId !== undefined && parentId !== project.parentId) {
      if (isDeploying(project.id)) return reply.code(409).send({ error: DEPLOYING });
      const oldDir = resolveProjectDir(project);
      const newDir = resolveProjectDir({ slug: project.slug, parentId });
      if (existsSync(oldDir) && oldDir !== newDir) {
        try {
          await mkdir(dirname(newDir), { recursive: true });
          await rename(oldDir, newDir);
          excludeFromGit(dirname(newDir), `${project.slug}/`);
        } catch (err) {
          return reply.code(500).send({ error: `Échec du déplacement du dossier du projet : ${(err as Error).message}` });
        }
      }
    }

    const update: { parentId?: string | null; isGroup?: boolean } = {};
    if (parentId !== undefined) update.parentId = parentId;
    if (isGroup !== undefined) update.isGroup = isGroup;
    db.update(projects).set(update).where(eq(projects.id, id)).run();
    // Le dossier a pu changer de place : le chemin d'import dans le Caddyfile
    // principal doit suivre.
    if (parentId !== undefined && parentId !== project.parentId) {
      await syncCaddyImports().catch((err) => app.log.warn(err, "mise à jour des imports Caddy après déplacement échouée"));
    }
    return withCaddyConfig(db.select().from(projects).where(eq(projects.id, id)).get()!);
  });

  app.delete("/api/projects/:id", async (request, reply) => {
    const { id } = request.params as { id: string };
    const project = db.select().from(projects).where(eq(projects.id, id)).get();
    if (!project) return reply.code(404).send({ error: "Projet introuvable." });

    const dir = resolveProjectDir(project);
    const children = db.select().from(projects).where(eq(projects.parentId, id)).all();
    if ([project, ...children].some((p) => isDeploying(p.id))) return reply.code(409).send({ error: DEPLOYING });
    await discardTemporary(project, "stopping").catch((err) => app.log.warn(err, "retrait des conteneurs temporaires échoué"));

    // Détacher les enfants AVANT de supprimer le dossier : leurs fichiers
    // sont physiquement imbriqués dedans (data/projects/<parent>/<enfant>/),
    // il faut les en sortir en premier ou ils partiraient avec.
    for (const child of children) {
      const oldChildDir = resolveProjectDir(child);
      const newChildDir = resolveProjectDir({ slug: child.slug, parentId: null });
      if (existsSync(oldChildDir) && oldChildDir !== newChildDir) {
        await mkdir(dirname(newChildDir), { recursive: true });
        await rename(oldChildDir, newChildDir);
      }
    }
    db.update(projects).set({ parentId: null }).where(eq(projects.parentId, id)).run();

    await composeFlushAll(dir).catch((err) => app.log.warn(err, "compose down --rmi/--volumes failed, on continue le nettoyage"));
    if (project.isGroup) {
      await removeNetwork(sharedNetworkName(project.slug)).catch(() => {});
    }
    // Retirer la ligne d'import (et les chemins des enfants détachés ci-dessus)
    // AVANT de supprimer le dossier : un import vers un fichier absent ferait
    // échouer toute la config au prochain redémarrage de Caddy.
    db.delete(projects).where(eq(projects.id, id)).run();
    db.delete(serviceSettings).where(eq(serviceSettings.projectId, id)).run();
    db.delete(projectBackupSettings).where(eq(projectBackupSettings.projectId, id)).run();
    deleteProjectDeployments(id);
    deleteGitSecrets(id);
    await syncCaddyImports().catch((err) => app.log.warn(err, "retrait de l'import Caddy du projet échoué, on continue le nettoyage"));
    await rm(dir, { recursive: true, force: true });

    return reply.code(204).send();
  });

  // --- Cycle de vie du stack complet (tous les services d'un coup) ----

  app.post("/api/projects/:id/compose/up", async (request, reply) => {
    const { id } = request.params as { id: string };
    const project = db.select().from(projects).where(eq(projects.id, id)).get();
    if (!project) return reply.code(404).send({ error: "Projet introuvable." });
    const conflicts = await checkPortConflicts(project);
    if (conflicts.length > 0) return reply.code(409).send({ error: formatConflicts(conflicts) });
    try {
      assertAvailable(project);
      await trackOperation(project.id, async () => {
        await composeUpAll(resolveProjectDir(project));
        await discardTemporary(project, "started");
      });
    } catch (err) {
      return reply.code(500).send({ error: `Échec du démarrage : ${(err as Error).message}` });
    }
    return describeServices(project);
  });

  app.post("/api/projects/:id/compose/rebuild", async (request, reply) => {
    const { id } = request.params as { id: string };
    const project = db.select().from(projects).where(eq(projects.id, id)).get();
    if (!project) return reply.code(404).send({ error: "Projet introuvable." });
    const conflicts = await checkPortConflicts(project);
    if (conflicts.length > 0) return reply.code(409).send({ error: formatConflicts(conflicts) });
    try {
      assertAvailable(project);
      const plan = await stackRollover(project);
      if (plan.rollover.length > 0) {
        requestStackRebuild(project, plan, app.log);
        return reply.code(202).send(await describeServices(project));
      }
      await trackOperation(project.id, async () => {
        await composeRebuildAll(resolveProjectDir(project));
        await discardTemporary(project, "started");
      });
    } catch (err) {
      return reply.code(500).send({ error: `Échec du rebuild : ${(err as Error).message}` });
    }
    return describeServices(project);
  });

  app.post("/api/projects/:id/compose/restart", async (request, reply) => {
    const { id } = request.params as { id: string };
    const project = db.select().from(projects).where(eq(projects.id, id)).get();
    if (!project) return reply.code(404).send({ error: "Projet introuvable." });
    try {
      assertAvailable(project);
      await trackOperation(project.id, async () => {
        await composeRestartAll(resolveProjectDir(project));
        await discardTemporary(project, "started");
      });
    } catch (err) {
      return reply.code(500).send({ error: `Échec du redémarrage : ${(err as Error).message}` });
    }
    return describeServices(project);
  });

  app.post("/api/projects/:id/compose/down", async (request, reply) => {
    const { id } = request.params as { id: string };
    const project = db.select().from(projects).where(eq(projects.id, id)).get();
    if (!project) return reply.code(404).send({ error: "Projet introuvable." });
    try {
      assertAvailable(project);
      // Avant : un conteneur temporaire resterait attaché au réseau du projet.
      await trackOperation(project.id, async () => {
        await discardTemporary(project, "stopping");
        await composeDownAll(resolveProjectDir(project));
      });
    } catch (err) {
      return reply.code(500).send({ error: `Échec de l'arrêt : ${(err as Error).message}` });
    }
    return describeServices(project);
  });

  app.post("/api/projects/:id/compose/down-flush", async (request, reply) => {
    const { id } = request.params as { id: string };
    const project = db.select().from(projects).where(eq(projects.id, id)).get();
    if (!project) return reply.code(404).send({ error: "Projet introuvable." });
    try {
      assertAvailable(project);
      await trackOperation(project.id, async () => {
        await discardTemporary(project, "stopping");
        await composeFlushAll(resolveProjectDir(project));
      });
    } catch (err) {
      return reply.code(500).send({ error: `Échec du nettoyage : ${(err as Error).message}` });
    }
    return describeServices(project);
  });

  // --- Fichier .env du projet ------------------------------------------

  // Toujours masqué ; les vraies valeurs ne sortent que par /env/reveal, qui
  // laisse une trace dans le journal d'audit.
  app.get("/api/projects/:id/env", async (request, reply) => {
    const { id } = request.params as { id: string };
    const project = db.select().from(projects).where(eq(projects.id, id)).get();
    if (!project) return reply.code(404).send({ error: "Projet introuvable." });
    const onDisk = readEnvFile(resolveProjectDir(project));
    return editedFile(maskEnv(onDisk), onDisk);
  });

  // Prend le texte en cours d'édition et le renvoie avec ses vraies valeurs.
  app.post("/api/projects/:id/env/reveal", async (request, reply) => {
    const { id } = request.params as { id: string };
    const project = db.select().from(projects).where(eq(projects.id, id)).get();
    if (!project) return reply.code(404).send({ error: "Projet introuvable." });
    const draft = unmaskDraft(resolveProjectDir(project), request.body);
    if ("error" in draft) return reply.code(draft.status).send({ error: draft.error });
    return reply.header("cache-control", "no-store").send(editedFile(draft.content, draft.onDisk));
  });

  app.post("/api/projects/:id/env/check", async (request, reply) => {
    const { id } = request.params as { id: string };
    const project = db.select().from(projects).where(eq(projects.id, id)).get();
    if (!project) return reply.code(404).send({ error: "Projet introuvable." });
    const dir = resolveProjectDir(project);
    const draft = unmaskDraft(dir, request.body);
    if ("error" in draft) return reply.code(draft.status).send({ error: draft.error });
    return checkProjectFiles(dir, { env: draft.content });
  });

  app.put("/api/projects/:id/env", async (request, reply) => {
    const { id } = request.params as { id: string };
    const project = db.select().from(projects).where(eq(projects.id, id)).get();
    if (!project) return reply.code(404).send({ error: "Projet introuvable." });
    const dir = resolveProjectDir(project);
    const draft = unmaskDraft(dir, request.body);
    if ("error" in draft) return reply.code(draft.status).send({ error: draft.error });
    const { error } = await checkProjectFiles(dir, { env: draft.content });
    if (error) return reply.code(400).send({ error });

    try {
      writeFileSync(join(dir, ".env"), draft.content);
      excludeFromGit(dir, ".env");
    } catch (err) {
      return reply.code(500).send({ error: `Échec de l'écriture du .env : ${(err as Error).message}` });
    }
    return editedFile(maskEnv(draft.content), draft.content);
  });

  // --- docker-compose.yml brut (édition directe depuis Settings) -------

  app.get("/api/projects/:id/compose-file", async (request, reply) => {
    const { id } = request.params as { id: string };
    const project = db.select().from(projects).where(eq(projects.id, id)).get();
    if (!project) return reply.code(404).send({ error: "Projet introuvable." });
    const dir = resolveProjectDir(project);
    return { ...editedFile(readComposeFileRaw(dir)), override: readOverrideRaw(dir) || null };
  });

  app.post("/api/projects/:id/compose-file/check", async (request, reply) => {
    const { id } = request.params as { id: string };
    const project = db.select().from(projects).where(eq(projects.id, id)).get();
    if (!project) return reply.code(404).send({ error: "Projet introuvable." });
    const parsed = saveFileSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.issues[0]?.message ?? "Requête invalide." });
    return checkProjectFiles(resolveProjectDir(project), { compose: parsed.data.content });
  });

  app.put("/api/projects/:id/compose-file", async (request, reply) => {
    const { id } = request.params as { id: string };
    const project = db.select().from(projects).where(eq(projects.id, id)).get();
    if (!project) return reply.code(404).send({ error: "Projet introuvable." });

    const parsed = saveFileSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: parsed.error.issues[0]?.message ?? "Requête invalide." });
    }
    const dir = resolveProjectDir(project);
    const { content, version } = parsed.data;
    if (fileVersion(readComposeFileRaw(dir)) !== version) return reply.code(409).send(FILE_CHANGED);
    const { error } = await checkProjectFiles(dir, { compose: content });
    if (error) return reply.code(400).send({ error });

    try {
      await writeComposeFileRaw(dir, content);
    } catch (err) {
      return reply.code(400).send({ error: composeError((err as { stderr?: string }).stderr ?? (err as Error).message) });
    }
    return editedFile(content);
  });

  // --- Volumes déclarés (introspection, pas de gestion en DB) -----------

  app.get("/api/projects/:id/volumes", async (request, reply) => {
    const { id } = request.params as { id: string };
    const project = db.select().from(projects).where(eq(projects.id, id)).get();
    if (!project) return reply.code(404).send({ error: "Projet introuvable." });
    return listProjectVolumes(resolveProjectDir(project));
  });

  // --- Images utilisées par le projet -----------------------------------

  app.get("/api/projects/:id/images", async (request, reply) => {
    const { id } = request.params as { id: string };
    const project = db.select().from(projects).where(eq(projects.id, id)).get();
    if (!project) return reply.code(404).send({ error: "Projet introuvable." });
    return listProjectImages(resolveProjectDir(project));
  });

  app.post("/api/projects/:id/images/prune", async (request, reply) => {
    const { id } = request.params as { id: string };
    const project = db.select().from(projects).where(eq(projects.id, id)).get();
    if (!project) return reply.code(404).send({ error: "Projet introuvable." });
    try {
      const output = await pruneProjectImages(`cp-${project.slug}`);
      return { output };
    } catch (err) {
      return reply.code(500).send({ error: `Échec du nettoyage des images : ${(err as Error).message}` });
    }
  });

  // --- Config Caddy du projet (globale, pas par service) ---------------

  app.get("/api/projects/:id/caddy", async (request, reply) => {
    const { id } = request.params as { id: string };
    const project = db.select().from(projects).where(eq(projects.id, id)).get();
    if (!project) return reply.code(404).send({ error: "Projet introuvable." });
    return editedFile(readProjectCaddyfile(resolveProjectDir(project)));
  });

  app.put("/api/projects/:id/caddy", async (request, reply) => {
    const { id } = request.params as { id: string };
    const project = db.select().from(projects).where(eq(projects.id, id)).get();
    if (!project) return reply.code(404).send({ error: "Projet introuvable." });

    const parsed = saveFileSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: parsed.error.issues[0]?.message ?? "Requête invalide." });
    }

    const dir = resolveProjectDir(project);
    if (fileVersion(readProjectCaddyfile(dir)) !== parsed.data.version) return reply.code(409).send(FILE_CHANGED);
    try {
      await saveProjectCaddyfile(dir, parsed.data.content);
    } catch (err) {
      return reply.code(400).send({ error: (err as Error).message });
    }
    return editedFile(parsed.data.content);
  });

  // --- Réseau Docker partagé (projets de regroupement) ------------------

  app.get("/api/projects/:id/network", async (request, reply) => {
    const { id } = request.params as { id: string };
    const project = db.select().from(projects).where(eq(projects.id, id)).get();
    if (!project) return reply.code(404).send({ error: "Projet introuvable." });
    const name = sharedNetworkName(project.slug);
    return { name, ...(await networkInfo(name)) };
  });

  app.post("/api/projects/:id/network", async (request, reply) => {
    const { id } = request.params as { id: string };
    const project = db.select().from(projects).where(eq(projects.id, id)).get();
    if (!project) return reply.code(404).send({ error: "Projet introuvable." });
    const name = sharedNetworkName(project.slug);
    try {
      await createNetwork(name);
    } catch (err) {
      return reply.code(500).send({ error: `Échec de la création du réseau : ${(err as Error).message}` });
    }
    return { name, ...(await networkInfo(name)) };
  });

  app.delete("/api/projects/:id/network", async (request, reply) => {
    const { id } = request.params as { id: string };
    const project = db.select().from(projects).where(eq(projects.id, id)).get();
    if (!project) return reply.code(404).send({ error: "Projet introuvable." });
    const name = sharedNetworkName(project.slug);
    try {
      await removeNetwork(name);
    } catch (err) {
      return reply.code(500).send({ error: `Échec de la suppression du réseau (des conteneurs y sont peut-être encore connectés) : ${(err as Error).message}` });
    }
    return reply.code(204).send();
  });

  // --- Git (dépôt cloné à la racine du projet) --------------------------

  app.post("/api/projects/:id/git/pull", async (request, reply) => {
    const { id } = request.params as { id: string };
    const project = db.select().from(projects).where(eq(projects.id, id)).get();
    if (!project) return reply.code(404).send({ error: "Projet introuvable." });
    if (!project.repoUrl) {
      return reply.code(409).send({ error: "Ce projet n'a pas été créé depuis un dépôt Git." });
    }
    try {
      assertAvailable(project);
      const output = await trackOperation(project.id, () => pullRepo(resolveProjectDir(project), readGitSecrets(project.id).access));
      return { output };
    } catch (err) {
      return reply.code(409).send({ error: (err as Error).message });
    }
  });

  // --- Services -------------------------------------------------------

  app.get("/api/projects/:id/services", async (request, reply) => {
    const { id } = request.params as { id: string };
    const project = db.select().from(projects).where(eq(projects.id, id)).get();
    if (!project) return reply.code(404).send({ error: "Projet introuvable." });
    return describeServices(project);
  });

  app.post("/api/projects/:id/services", async (request, reply) => {
    const { id } = request.params as { id: string };
    const project = db.select().from(projects).where(eq(projects.id, id)).get();
    if (!project) return reply.code(404).send({ error: "Projet introuvable." });

    const parsed = createServiceSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: parsed.error.issues[0]?.message ?? "Requête invalide." });
    }
    const { name, type, version, repoUrl } = parsed.data;
    request.auditTarget = `${project.name} / ${name}`;
    const appPort = parsed.data.appPort ?? DEFAULT_APP_PORT[type];
    const path = parsed.data.path ?? `services/${name}`;
    const dir = resolveProjectDir(project);

    const existing = await listServices(dir);
    if (existing.some((s) => s.name === name)) {
      return reply.code(409).send({ error: `Un service "${name}" existe déjà dans ce projet.` });
    }

    const port = await allocatePort();
    const isNewPath = !existsSync(join(dir, path));

    try {
      const repo = repoUrl ? { url: repoUrl, access: readGitSecrets(project.id).access } : undefined;
      await scaffoldServiceCode({ projectRoot: dir, path, type, name, appPort, repo });
    } catch (err) {
      return reply.code(500).send({ error: `Échec de la récupération du code (${repoUrl ? "git clone" : "seed"}) : ${(err as Error).message}` });
    }

    if (isNewPath) excludeFromGit(dir, `${path}/`);

    const serviceDef = buildServiceDefinition({ projectSlug: project.slug, serviceName: name, type, path, port, version, appPort });

    // Rattache automatiquement au réseau partagé du groupe (projet lui-même
    // s'il est un regroupement, sinon son parent) — uniquement s'il existe
    // déjà (créé explicitement depuis la page du projet parent). En plus du
    // réseau du projet, sans lequel il ne joindrait pas les autres services.
    const network = await attachableNetwork(project);
    if (network) serviceDef.networks = ["default", network];
    try {
      await addService(project, dir, name, serviceDef, network ? { networks: { [network]: { external: true } } } : {});
    } catch (err) {
      return reply.code(409).send({ error: composeError((err as { stderr?: string }).stderr ?? (err as Error).message) });
    }

    return reply.code(201).send((await describeServices(project)).find((s) => s.name === name));
  });

  // --- Catalogue (base de données, cache, stockage) ---------------------

  app.get("/api/projects/:id/catalog", async (request, reply) => {
    const { id } = request.params as { id: string };
    const project = db.select().from(projects).where(eq(projects.id, id)).get();
    if (!project) return reply.code(404).send({ error: "Projet introuvable." });
    return { sharedNetwork: await attachableNetwork(project) } satisfies CatalogOptions;
  });

  app.post("/api/projects/:id/catalog", async (request, reply) => {
    const { id } = request.params as { id: string };
    const project = db.select().from(projects).where(eq(projects.id, id)).get();
    if (!project) return reply.code(404).send({ error: "Projet introuvable." });
    const parsed = installCatalogSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.issues[0]?.message ?? "Requête invalide." });
    request.auditTarget = `${project.name} / ${parsed.data.name}`;
    if (isDeploying(project.id)) return reply.code(409).send({ error: DEPLOYING });
    try {
      const network = await attachableNetwork(project);
      const result = await trackOperation(project.id, () => installCatalogService(project, parsed.data, network));
      // Contient les mots de passe générés.
      return reply.code(201).header("cache-control", "no-store").send(result);
    } catch (err) {
      return reply.code(err instanceof CatalogError ? 409 : 500).send({ error: (err as Error).message });
    }
  });

  app.post("/api/projects/:id/services/:name/start", async (request, reply) => {
    const { id, name } = request.params as { id: string; name: string };
    const project = db.select().from(projects).where(eq(projects.id, id)).get();
    if (!project) return reply.code(404).send({ error: "Projet introuvable." });
    const conflicts = await checkPortConflicts(project);
    if (conflicts.length > 0) return reply.code(409).send({ error: formatConflicts(conflicts) });
    try {
      assertAvailable(project);
      await trackOperation(project.id, async () => {
        await serviceUp(resolveProjectDir(project), name);
        await discardTemporary(project, "started", name);
      });
    } catch (err) {
      return reply.code(500).send({ error: `Échec du démarrage : ${(err as Error).message}` });
    }
    return (await describeServices(project)).find((s) => s.name === name);
  });

  app.post("/api/projects/:id/services/:name/rebuild", async (request, reply) => {
    const { id, name } = request.params as { id: string; name: string };
    const project = db.select().from(projects).where(eq(projects.id, id)).get();
    if (!project) return reply.code(404).send({ error: "Projet introuvable." });
    const conflicts = await checkPortConflicts(project);
    if (conflicts.length > 0) return reply.code(409).send({ error: formatConflicts(conflicts) });
    try {
      assertAvailable(project);
      if (await usesRollover(project, name)) {
        requestServiceRollover(project, name, "rebuild", app.log);
        return reply.code(202).send((await describeServices(project)).find((s) => s.name === name));
      }
      await trackOperation(project.id, async () => {
        await serviceRebuild(resolveProjectDir(project), name);
        await discardTemporary(project, "started", name);
      });
    } catch (err) {
      return reply.code(500).send({ error: `Échec du rebuild : ${(err as Error).message}` });
    }
    return (await describeServices(project)).find((s) => s.name === name);
  });

  app.post("/api/projects/:id/services/:name/stop", async (request, reply) => {
    const { id, name } = request.params as { id: string; name: string };
    const project = db.select().from(projects).where(eq(projects.id, id)).get();
    if (!project) return reply.code(404).send({ error: "Projet introuvable." });
    try {
      assertAvailable(project);
      await trackOperation(project.id, async () => {
        await discardTemporary(project, "stopping", name);
        await serviceStop(resolveProjectDir(project), name);
      });
    } catch (err) {
      return reply.code(500).send({ error: `Échec de l'arrêt : ${(err as Error).message}` });
    }
    return (await describeServices(project)).find((s) => s.name === name);
  });

  app.post("/api/projects/:id/services/:name/restart", async (request, reply) => {
    const { id, name } = request.params as { id: string; name: string };
    const project = db.select().from(projects).where(eq(projects.id, id)).get();
    if (!project) return reply.code(404).send({ error: "Projet introuvable." });
    try {
      assertAvailable(project);
      if (await usesRollover(project, name)) {
        requestServiceRollover(project, name, "restart", app.log);
        return reply.code(202).send((await describeServices(project)).find((s) => s.name === name));
      }
      await trackOperation(project.id, async () => {
        await serviceRestart(resolveProjectDir(project), name);
        await discardTemporary(project, "started", name);
      });
    } catch (err) {
      return reply.code(500).send({ error: `Échec du redémarrage : ${(err as Error).message}` });
    }
    return (await describeServices(project)).find((s) => s.name === name);
  });

  app.delete("/api/projects/:id/services/:name", async (request, reply) => {
    const { id, name } = request.params as { id: string; name: string };
    const project = db.select().from(projects).where(eq(projects.id, id)).get();
    if (!project) return reply.code(404).send({ error: "Projet introuvable." });
    const dir = resolveProjectDir(project);
    if (isDeploying(project.id)) return reply.code(409).send({ error: DEPLOYING });

    try {
      await discardTemporary(project, "stopping", name);
      await serviceRemove(dir, name);
    } catch (err) {
      app.log.warn(err, "docker compose rm failed, on continue le nettoyage");
    }

    removeServiceDefinition(project, dir, name);
    db.delete(serviceSettings).where(and(eq(serviceSettings.projectId, id), eq(serviceSettings.serviceName, name))).run();

    return reply.code(204).send();
  });

  app.put("/api/projects/:id/services/:name/zero-downtime", async (request, reply) => {
    const { id, name } = request.params as { id: string; name: string };
    const project = db.select().from(projects).where(eq(projects.id, id)).get();
    if (!project) return reply.code(404).send({ error: "Projet introuvable." });
    const parsed = z.object({ enabled: z.boolean() }).safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.issues[0]?.message ?? "Requête invalide." });
    try {
      await setZeroDowntime(project, name, parsed.data.enabled);
    } catch (err) {
      return reply.code(409).send({ error: (err as Error).message });
    }
    return (await describeServices(project)).find((s) => s.name === name);
  });

  app.get("/api/projects/:id/services/:name/logs", async (request, reply) => {
    const { id, name } = request.params as { id: string; name: string };
    const project = db.select().from(projects).where(eq(projects.id, id)).get();
    if (!project) return reply.code(404).send({ error: "Projet introuvable." });
    try {
      const logs = await serviceLogs(resolveProjectDir(project), name);
      return { logs };
    } catch (err) {
      return reply.code(500).send({ error: `Impossible de récupérer les logs (le service tourne-t-il ?) : ${(err as Error).message}` });
    }
  });

  app.get("/api/projects/:id/services/:name/stats", async (request, reply) => {
    const { id, name } = request.params as { id: string; name: string };
    const project = db.select().from(projects).where(eq(projects.id, id)).get();
    if (!project) return reply.code(404).send({ error: "Projet introuvable." });
    const dir = resolveProjectDir(project);
    try {
      const containerId = await serviceContainerId(dir, name);
      if (!containerId) return reply.code(409).send({ error: "Le service n'a pas de conteneur en cours." });
      return await containerStats(containerId);
    } catch (err) {
      return reply.code(500).send({ error: `Impossible de récupérer les stats : ${(err as Error).message}` });
    }
  });
}
