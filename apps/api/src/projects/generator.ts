import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, extname, join } from "node:path";
import { fileURLToPath } from "node:url";
import Handlebars from "handlebars";
import type { ProjectType } from "@containerpanel/shared";
import { config } from "../config.js";
import { cloneRepo } from "./git.js";
import type { GitAccess } from "./gitAccess.js";
import { excludeFromGit } from "./gitExclude.js";

// apps/api/{src,dist}/projects/generator.{ts,js} -> repo root est 4 niveaux au-dessus.
const MODULE_DIR = dirname(fileURLToPath(import.meta.url));
const TEMPLATES_ROOT = join(MODULE_DIR, "../../../../templates");

// Un projet sans parent vit à la racine ; un sous-projet est physiquement
// imbriqué sous le dossier de son parent (data/projects/<parent>/<enfant>/)
// — pas juste un lien en DB, pour que l'arborescence sur disque reflète le
// regroupement (cf. resolveProjectDir dans paths.ts pour la résolution
// consciente de la DB).
export function projectDir(slug: string, parentSlug?: string | null): string {
  return parentSlug ? join(config.projectsRoot, parentSlug, slug) : join(config.projectsRoot, slug);
}

export async function createProjectWorkspace(params: {
  slug: string;
  parentSlug?: string | null;
  repo?: { url: string; access: GitAccess };
}): Promise<string> {
  const dir = projectDir(params.slug, params.parentSlug);
  // Le parent du dossier cible doit exister avant un git clone (git ne crée
  // pas les répertoires intermédiaires, contrairement à mkdir -p).
  mkdirSync(dirname(dir), { recursive: true });

  if (params.repo) {
    // git clone crée lui-même le dossier cible — il doit être absent ou vide.
    await cloneRepo(params.repo.url, dir, params.repo.access);
  } else {
    mkdirSync(dir, { recursive: true });
  }
  // Sous-projet d'un projet lui-même cloné depuis git.
  excludeFromGit(dirname(dir), `${params.slug}/`);
  return dir;
}

export async function scaffoldServiceCode(params: {
  projectRoot: string;
  path: string; // chemin relatif au dossier projet
  type: ProjectType;
  name: string;
  appPort?: number;
  repo?: { url: string; access: GitAccess };
}): Promise<void> {
  const codeDir = join(params.projectRoot, params.path);

  if (params.repo) {
    await cloneRepo(params.repo.url, codeDir, params.repo.access);
    return;
  }

  mkdirSync(codeDir, { recursive: true });
  const seedDir = join(TEMPLATES_ROOT, params.type, "app-seed");
  const vars = { name: params.name, appPort: params.appPort };
  for (const entry of readdirSync(seedDir)) {
    const srcPath = join(seedDir, entry);
    if (statSync(srcPath).isDirectory()) continue;

    if (extname(entry) === ".hbs") {
      const rendered = Handlebars.compile(readFileSync(srcPath, "utf-8"))(vars);
      writeFileSync(join(codeDir, basename(entry, ".hbs")), rendered);
    } else {
      writeFileSync(join(codeDir, entry), readFileSync(srcPath));
    }
  }
}
