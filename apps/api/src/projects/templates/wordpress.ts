import { randomBytes, randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { dockerEnv } from "../dockerEnv.js";
import { rm } from "node:fs/promises";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { eq } from "drizzle-orm";
import { db } from "../../db/client.js";
import { projects } from "../../db/schema.js";
import { saveProjectCaddyfile, syncCaddyImports } from "../../proxy/sync.js";
import { composeFlushAll, composeUpAll, listProjectVolumes, writeComposeDoc, type ComposeDoc } from "../compose.js";
import { createProjectWorkspace } from "../generator.js";
import { allocatePort } from "../ports.js";
import { uniqueSlug } from "../slug.js";

const execFileAsync = promisify(execFile);

export interface WordPressWizardInput {
  siteName: string;
  domain: string;
  adminUser: string;
  adminPassword: string;
  adminEmail: string;
}

export interface WordPressWizardResult {
  projectId: string;
  siteUrl: string;
  adminUser: string;
  adminPassword: string;
  adminEmail: string;
  dbName: string;
  dbUser: string;
  dbPassword: string;
  dbRootPassword: string;
  dbHost: string;
}

function secret(): string {
  return randomBytes(18).toString("base64url");
}

async function waitFor<T>(fn: () => Promise<T>, attempts: number, delayMs: number): Promise<T> {
  let lastErr: unknown;
  for (let i = 0; i < attempts; i++) {
    try {
      return await fn();
    } catch (err) {
      lastErr = err;
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }
  throw lastErr;
}

// Provisionne un site WordPress complet et prêt à l'emploi : espace projet +
// docker-compose (WordPress + MySQL dédié, isolation par site comme le reste
// du panel) + credentials générés + config Caddy pour le domaine fourni +
// installation automatisée via WP-CLI (conteneur éphémère, pas un service
// persistant — évite de polluer la liste des services du projet). Best-effort
// rollback (conteneurs, dossier, ligne DB, route Caddy) si une étape échoue,
// pour ne jamais laisser un projet à moitié provisionné dans la liste.
export async function provisionWordPress(input: WordPressWizardInput): Promise<WordPressWizardResult> {
  const slug = uniqueSlug(input.siteName);
  const id = randomUUID();
  const composeProjectName = `cp-${slug}`;

  const dir = await createProjectWorkspace({ slug });
  const port = await allocatePort();

  const dbRootPassword = secret();
  const dbPassword = secret();
  const dbName = "wordpress";
  const dbUser = "wordpress";
  const dbHost = "db:3306";

  async function rollback(reason: Error): Promise<never> {
    await composeFlushAll(dir).catch(() => {});
    // Retire la ligne en DB (si déjà insérée) puis l'import correspondant du
    // Caddyfile principal, avant de supprimer le dossier qui contient le
    // fichier importé.
    db.delete(projects).where(eq(projects.id, id)).run();
    await syncCaddyImports().catch(() => {});
    await rm(dir, { recursive: true, force: true }).catch(() => {});
    throw reason;
  }

  writeFileSync(
    join(dir, ".env"),
    [
      `MYSQL_ROOT_PASSWORD=${dbRootPassword}`,
      `MYSQL_DATABASE=${dbName}`,
      `MYSQL_USER=${dbUser}`,
      `MYSQL_PASSWORD=${dbPassword}`,
      `WORDPRESS_DB_HOST=${dbHost}`,
      `WORDPRESS_DB_NAME=${dbName}`,
      `WORDPRESS_DB_USER=${dbUser}`,
      `WORDPRESS_DB_PASSWORD=${dbPassword}`,
      "",
    ].join("\n"),
  );

  const doc: ComposeDoc = {
    services: {
      db: {
        image: "mysql:8.0",
        container_name: `${composeProjectName}-db`,
        restart: "unless-stopped",
        environment: [
          "MYSQL_ROOT_PASSWORD=${MYSQL_ROOT_PASSWORD}",
          "MYSQL_DATABASE=${MYSQL_DATABASE}",
          "MYSQL_USER=${MYSQL_USER}",
          "MYSQL_PASSWORD=${MYSQL_PASSWORD}",
        ],
        volumes: ["db_data:/var/lib/mysql"],
      },
      wordpress: {
        image: "wordpress:php8.3-apache",
        container_name: `${composeProjectName}-wordpress`,
        restart: "unless-stopped",
        depends_on: ["db"],
        environment: [
          "WORDPRESS_DB_HOST=${WORDPRESS_DB_HOST}",
          "WORDPRESS_DB_NAME=${WORDPRESS_DB_NAME}",
          "WORDPRESS_DB_USER=${WORDPRESS_DB_USER}",
          "WORDPRESS_DB_PASSWORD=${WORDPRESS_DB_PASSWORD}",
        ],
        ports: [`127.0.0.1:${port}:80`],
        volumes: ["wp_content:/var/www/html"],
      },
    },
    volumes: { db_data: {}, wp_content: {} },
  };
  writeComposeDoc(dir, doc, composeProjectName);

  try {
    await composeUpAll(dir);
  } catch (err) {
    return rollback(new Error(`Échec du démarrage des conteneurs : ${(err as Error).message}`));
  }

  let network: string;
  try {
    const { stdout } = await execFileAsync(
      "docker",
      ["network", "ls", "--filter", `label=com.docker.compose.project=${composeProjectName}`, "--format", "{{.Name}}"],
      { env: dockerEnv },
    );
    network = stdout.trim().split("\n")[0];
    if (!network) throw new Error("réseau du projet introuvable");
  } catch (err) {
    return rollback(new Error(`Échec de la résolution du réseau Docker : ${(err as Error).message}`));
  }

  let wpContentVolume: string;
  try {
    const volumes = await listProjectVolumes(dir);
    const vol = volumes.find((v) => v.key === "wp_content");
    if (!vol) throw new Error("volume wp_content introuvable");
    wpContentVolume = vol.name;
  } catch (err) {
    return rollback(new Error(`Échec de la résolution du volume : ${(err as Error).message}`));
  }

  try {
    await waitFor(
      () =>
        execFileAsync(
          "docker",
          [
            "run",
            "--rm",
            "--network",
            network,
            "-v",
            `${wpContentVolume}:/var/www/html`,
            "-e",
            `WORDPRESS_DB_HOST=${dbHost}`,
            "-e",
            `WORDPRESS_DB_NAME=${dbName}`,
            "-e",
            `WORDPRESS_DB_USER=${dbUser}`,
            "-e",
            `WORDPRESS_DB_PASSWORD=${dbPassword}`,
            "wordpress:cli",
            "wp",
            "core",
            "install",
            `--url=https://${input.domain}`,
            `--title=${input.siteName}`,
            `--admin_user=${input.adminUser}`,
            `--admin_password=${input.adminPassword}`,
            `--admin_email=${input.adminEmail}`,
            "--skip-email",
          ],
          { env: dockerEnv },
        ),
      15,
      4000,
    );
  } catch (err) {
    return rollback(new Error(`Échec de l'installation WordPress (WP-CLI) : ${(err as Error).message}`));
  }

  // Le projet doit exister en DB avant d'écrire sa config Caddy : c'est la
  // DB qui détermine les lignes d'import du Caddyfile principal.
  db.insert(projects)
    .values({
      id,
      slug,
      name: input.siteName,
      repoUrl: null,
      parentId: null,
      isGroup: false,
      createdAt: new Date(),
    })
    .run();

  const caddyConfig = `${input.domain} {\n\treverse_proxy 127.0.0.1:${port}\n}\n`;
  try {
    await saveProjectCaddyfile(dir, caddyConfig);
  } catch (err) {
    return rollback(new Error(`Échec de la config Caddy : ${(err as Error).message}`));
  }

  return {
    projectId: id,
    siteUrl: `https://${input.domain}`,
    adminUser: input.adminUser,
    adminPassword: input.adminPassword,
    adminEmail: input.adminEmail,
    dbName,
    dbUser,
    dbPassword,
    dbRootPassword,
    dbHost,
  };
}
