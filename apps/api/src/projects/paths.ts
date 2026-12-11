import { existsSync, mkdirSync, renameSync } from "node:fs";
import { dirname } from "node:path";
import { eq } from "drizzle-orm";
import { db } from "../db/client.js";
import { projects } from "../db/schema.js";
import { projectDir } from "./generator.js";

// Résout le dossier réel d'un projet en tenant compte de son parent éventuel
// (data/projects/<parent-slug>/<slug>/ si sous-projet, sinon
// data/projects/<slug>/) — projectDir() seul ne connaît que le slug, pas la
// relation parent/enfant, qui vit en DB.
export function resolveProjectDir(project: { slug: string; parentId: string | null }): string {
  const parentSlug = project.parentId
    ? (db.select({ slug: projects.slug }).from(projects).where(eq(projects.id, project.parentId)).get()?.slug ?? null)
    : null;
  return projectDir(project.slug, parentSlug);
}

// Migration ponctuelle au démarrage : les sous-projets créés avant
// l'imbrication physique (parentId en DB mais dossier encore à plat sous
// data/projects/<slug>/) sont déplacés vers data/projects/<parent>/<slug>/.
// Idempotent — ne fait rien si déjà migré ou si rien à migrer.
export function migrateNestedLayout(log: { warn: (obj: unknown, msg: string) => void }): void {
  for (const project of db.select().from(projects).all()) {
    if (!project.parentId) continue;

    const flatDir = projectDir(project.slug);
    const nestedDir = resolveProjectDir(project);
    if (flatDir === nestedDir || !existsSync(flatDir) || existsSync(nestedDir)) continue;

    try {
      mkdirSync(dirname(nestedDir), { recursive: true });
      renameSync(flatDir, nestedDir);
      log.warn({ from: flatDir, to: nestedDir }, `sous-projet "${project.slug}" migré vers l'arborescence imbriquée`);
    } catch (err) {
      log.warn(err, `échec de la migration du sous-projet "${project.slug}" vers l'arborescence imbriquée`);
    }
  }
}
