import { spawn } from "node:child_process";
import { createReadStream, createWriteStream, readFileSync, statSync } from "node:fs";
import { statfs } from "node:fs/promises";
import { basename, join } from "node:path";
import { pipeline } from "node:stream/promises";
import type { DatabaseEngine } from "@containerpanel/shared";
import { dockerEnv } from "../projects/dockerEnv.js";

// Dumps et restaurations faits avec les outils du conteneur de la base
// (docker exec) : leur version correspond toujours à celle du serveur.

export interface DumpFile {
  service: string;
  engine: DatabaseEngine;
  // null = rôles PostgreSQL (pg_dumpall --globals-only).
  database: string | null;
  file: string;
  bytes: number;
  owner?: string;
  timescale?: boolean;
}

// Dernier segment du nom d'image, sans tag ni digest.
const POSTGRES_IMAGE = /^(postgres(ql)?|postgis|timescaledb(-.*)?|pgvector)$/;
const MYSQL_IMAGE = /^(mysql(-server)?|mariadb|percona(-server)?)$/;

// `certain` : reconnu par son image. Sinon seulement par les variables laissées
// par l'image de base (image maison FROM postgres) : ça peut être un simple
// client (conteneur de backup, de migration), à confirmer en l'interrogeant.
export function detectEngine(image: string, env: Map<string, string>): { engine: DatabaseEngine; certain: boolean } | null {
  const name = basename(image.split("@")[0]).split(":")[0];
  if (POSTGRES_IMAGE.test(name)) return { engine: "postgres", certain: true };
  if (MYSQL_IMAGE.test(name)) return { engine: "mysql", certain: true };
  if (env.has("PG_MAJOR")) return { engine: "postgres", certain: false };
  if (env.has("MYSQL_MAJOR") || env.has("MARIADB_VERSION")) return { engine: "mysql", certain: false };
  return null;
}

export function dataDirectories(engine: DatabaseEngine, env: Map<string, string>): string[] {
  return engine === "postgres"
    ? [env.get("PGDATA") ?? "/var/lib/postgresql/data", "/var/lib/postgresql/data", "/bitnami/postgresql"]
    : ["/var/lib/mysql", "/bitnami/mysql", "/bitnami/mariadb"];
}

// Variables possibles, avec leur variante _FILE (secrets Docker).
const READ_VAR = `
v() {
  for n in "$@"; do
    eval "x=\\\${$n:-}"; eval "f=\\\${\${n}_FILE:-}"
    if [ -z "$x" ] && [ -n "$f" ] && [ -r "$f" ]; then x=$(cat "$f"); fi
    if [ -n "$x" ]; then printf %s "$x"; return; fi
  done
}
`;

const PG_ENV = `${READ_VAR}
PGUSER=$(v POSTGRES_USER POSTGRESQL_USERNAME); export PGUSER="\${PGUSER:-postgres}"
PGPASSWORD=$(v POSTGRES_PASSWORD POSTGRESQL_POSTGRES_PASSWORD POSTGRESQL_PASSWORD); export PGPASSWORD
unset PGDATABASE PGHOST PGSERVICE
`;

// Compte root si son mot de passe est connu, sinon l'utilisateur applicatif
// (qui ne voit que ses propres bases).
const MYSQL_ENV = `${READ_VAR}
MYSQL_PWD=$(v MARIADB_ROOT_PASSWORD MYSQL_ROOT_PASSWORD); U=root
if [ -z "$MYSQL_PWD" ] && [ -n "$(v MARIADB_USER MYSQL_USER)" ]; then
  U=$(v MARIADB_USER MYSQL_USER); MYSQL_PWD=$(v MARIADB_PASSWORD MYSQL_PASSWORD)
fi
export MYSQL_PWD
t() { if command -v "$1" >/dev/null 2>&1; then echo "$1"; else echo "$2"; fi; }
CLIENT=$(t mariadb mysql); DUMP=$(t mariadb-dump mysqldump); ADMIN=$(t mariadb-admin mysqladmin)
`;

interface ExecOptions {
  // Fichier envoyé sur l'entrée standard / recevant la sortie standard.
  input?: string | Buffer;
  outputFile?: string;
  // Codes de sortie tolérés en plus de 0 ; stderr est alors renvoyé.
  tolerate?: number[];
}

async function execInContainer(
  container: string,
  script: string,
  args: string[] = [],
  { input, outputFile, tolerate = [] }: ExecOptions = {},
): Promise<{ stdout: string; stderr: string; code: number }> {
  const child = spawn("docker", ["exec", ...(input !== undefined ? ["-i"] : []), container, "sh", "-ec", script, "sh", ...args], {
    env: dockerEnv,
    stdio: [input !== undefined ? "pipe" : "ignore", "pipe", "pipe"],
  });
  const exit = new Promise<number>((resolve, reject) => {
    child.on("error", reject);
    child.on("close", (code) => resolve(code ?? -1));
  });

  let stdout = "";
  let stderr = "";
  child.stderr!.setEncoding("utf-8").on("data", (d: string) => (stderr = (stderr + d).slice(-8000)));
  const transfers: Promise<unknown>[] = [];
  if (outputFile) transfers.push(pipeline(child.stdout!, createWriteStream(outputFile, { mode: 0o600 })));
  else child.stdout!.setEncoding("utf-8").on("data", (d: string) => (stdout += d));
  if (typeof input === "string") {
    // EPIPE si la commande s'arrête avant d'avoir tout lu : son code de sortie
    // et stderr disent pourquoi, c'est cette erreur-là qu'on veut remonter.
    transfers.push(pipeline(createReadStream(input), child.stdin!).catch(() => {}));
  } else if (input) {
    child.stdin!.on("error", () => {});
    child.stdin!.end(input);
  }

  const [code] = await Promise.all([exit, ...transfers]);
  if (code !== 0 && !tolerate.includes(code)) {
    throw new Error(lastLines(stderr) || `code de sortie ${code}`);
  }
  return { stdout, stderr, code };
}

function lastLines(text: string): string {
  return text.trim().split("\n").slice(-3).join(" ").slice(0, 500);
}

// Par TCP et pas par la socket : pendant l'initialisation d'un volume neuf, les
// images démarrent un serveur temporaire accessible seulement par la socket, qui
// s'arrête au milieu de ce qu'on lui envoie.
export async function isReady(container: string, engine: DatabaseEngine): Promise<boolean> {
  const script =
    engine === "postgres"
      ? `${PG_ENV} pg_isready -q -h 127.0.0.1`
      : `${MYSQL_ENV} "$ADMIN" ping --silent -h 127.0.0.1 --protocol=tcp -u "$U"`;
  return execInContainer(container, script).then(
    () => true,
    () => false,
  );
}

export async function waitUntilReady(container: string, engine: DatabaseEngine, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (await isReady(container, engine)) return true;
    if (Date.now() > deadline) return false;
    await new Promise((r) => setTimeout(r, 1000));
  }
}

const FREE_SPACE_MARGIN = 1024 ** 3;

// Un dump non compressé peut approcher la taille de la base : mieux vaut échouer
// avant que remplir le disque du serveur.
async function ensureFreeSpace(dir: string, needed: number): Promise<void> {
  const fs = await statfs(dir);
  const free = fs.bavail * fs.bsize;
  if (free < needed + FREE_SPACE_MARGIN) {
    const gib = (n: number) => `${(n / 1024 ** 3).toFixed(1)} Gio`;
    throw new Error(`Espace disque insuffisant pour le dump : ${gib(free)} libres, base de ${gib(needed)} (marge de 1 Gio).`);
  }
}

export async function dumpService(params: {
  service: string;
  container: string;
  engine: DatabaseEngine;
  dir: string;
}): Promise<DumpFile[]> {
  return params.engine === "postgres" ? dumpPostgres(params) : dumpMysql(params);
}

type DumpParams = Parameters<typeof dumpService>[0];

async function dumpPostgres({ service, container, dir }: DumpParams): Promise<DumpFile[]> {
  const query = async <T>(database: string, sql: string): Promise<T> => {
    const script = `${PG_ENV} psql -XAtw -v ON_ERROR_STOP=1 -d "$1" -c "$2"`;
    return JSON.parse((await execInContainer(container, script, [pgConnString(database), sql])).stdout) as T;
  };
  const names = await query<string[]>(
    "template1",
    "SELECT json_agg(datname ORDER BY datname) FROM pg_database WHERE datallowconn AND NOT datistemplate",
  );
  const databases: { name: string; size: number; owner: string; timescale: boolean }[] = [];
  for (const name of names) {
    const info = await query<{ size: number; owner: string; timescale: boolean; relations: number }>(
      name,
      `SELECT json_build_object(
         'size', pg_database_size(current_database()),
         'owner', (SELECT pg_get_userbyid(datdba) FROM pg_database WHERE datname = current_database()),
         'timescale', EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'timescaledb'),
         'relations', (
           SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
           WHERE c.relkind IN ('r','p','v','m','S','f')
             AND n.nspname !~ '^(pg_|information_schema$|_timescaledb)'
             AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.objid = c.oid AND d.deptype = 'e')
         ))`,
    );
    // `postgres` est la base d'administration, presque toujours vide : on ne la
    // sauvegarde que si quelqu'un y a créé quelque chose.
    if (name === "postgres" && info.relations === 0) continue;
    databases.push({ name, ...info });
  }

  const dumps: DumpFile[] = [];
  const globals = `${service}.globals.sql`;
  await execInContainer(container, `${PG_ENV} pg_dumpall --globals-only -w`, [], { outputFile: join(dir, globals) });
  dumps.push({ service, engine: "postgres", database: null, file: globals, bytes: statSync(join(dir, globals)).size });

  for (const [i, db] of databases.entries()) {
    await ensureFreeSpace(dir, db.size);
    const file = `${service}.${i}.pgdump`;
    // -Z0 : restic compresse et déduplique lui-même, ce qu'un dump déjà
    // compressé empêche (chaque sauvegarde pèserait la taille entière).
    await execInContainer(container, `${PG_ENV} pg_dump -Fc -Z0 -w -d "$1"`, [pgConnString(db.name)], { outputFile: join(dir, file) });
    dumps.push({
      service,
      engine: "postgres",
      database: db.name,
      file,
      bytes: statSync(join(dir, file)).size,
      owner: db.owner,
      timescale: db.timescale,
    });
  }
  return dumps;
}

// Un nom de base contenant « = » serait pris pour une chaîne de connexion.
function pgConnString(database: string): string {
  return `dbname='${database.replace(/[\\']/g, "\\$&")}'`;
}

function quoteIdent(name: string): string {
  return `"${name.replace(/"/g, '""')}"`;
}

async function dumpMysql({ service, container, dir }: DumpParams): Promise<DumpFile[]> {
  const list = `${MYSQL_ENV} "$CLIENT" -u "$U" -NB -e "SELECT s.schema_name, COALESCE(SUM(t.data_length + t.index_length), 0) FROM information_schema.schemata s LEFT JOIN information_schema.tables t ON t.table_schema = s.schema_name WHERE s.schema_name NOT IN ('information_schema','performance_schema','mysql','sys') GROUP BY s.schema_name ORDER BY 1"`;
  const { stdout } = await execInContainer(container, list);
  const databases = stdout
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      const [name, size] = line.split("\t");
      return { name, size: Number(size) };
    });

  const dumps: DumpFile[] = [];
  for (const [i, db] of databases.entries()) {
    await ensureFreeSpace(dir, db.size);
    const file = `${service}.${i}.sql`;
    const script = `${MYSQL_ENV}
      set -- "$1"
      if "$DUMP" --help 2>/dev/null | grep -q set-gtid-purged; then set -- "$1" --set-gtid-purged=OFF; fi
      db=$1; shift
      exec "$DUMP" -u "$U" "$@" --single-transaction --quick --routines --triggers --events --hex-blob --no-tablespaces --add-drop-database --databases "$db"`;
    await execInContainer(container, script, [db.name], { outputFile: join(dir, file) });
    dumps.push({ service, engine: "mysql", database: db.name, file, bytes: statSync(join(dir, file)).size });
  }
  return dumps;
}

// Restaure toutes les bases d'un service. Chaque base est supprimée puis
// recréée depuis son dump. Renvoie les avertissements non bloquants.
export async function restoreService(params: {
  container: string;
  engine: DatabaseEngine;
  dumps: DumpFile[];
  dir: string;
}): Promise<string[]> {
  return params.engine === "postgres" ? restorePostgres(params) : restoreMysql(params);
}

type RestoreParams = Parameters<typeof restoreService>[0];

// Ne garde des « globals » que ce qui concerne les rôles absents du serveur :
// réappliquer les autres remettrait leur ancien mot de passe, qui ne correspond
// plus forcément au .env actuel.
export function missingRolesSql(globals: string, existing: Set<string>): string {
  const role = /^(?:CREATE|ALTER) ROLE ("(?:[^"]|"")+"|[^\s;]+)/;
  return globals
    .split("\n")
    .filter((line) => {
      const match = role.exec(line);
      if (!match) return line.startsWith("GRANT ");
      const name = match[1].startsWith('"') ? match[1].slice(1, -1).replace(/""/g, '"') : match[1];
      return !existing.has(name);
    })
    .join("\n");
}

async function restorePostgres({ container, dumps, dir }: RestoreParams): Promise<string[]> {
  const warnings: string[] = [];
  const psql = (database: string, sql: string) =>
    execInContainer(container, `${PG_ENV} psql -XAtqw -v ON_ERROR_STOP=1 -d "$1" -f -`, [pgConnString(database)], { input: Buffer.from(sql) });

  const globals = dumps.find((d) => d.database === null);
  if (globals) {
    const roles = new Set((await psql("template1", "SELECT rolname FROM pg_roles;")).stdout.split("\n").filter(Boolean));
    const sql = missingRolesSql(readFileSync(join(dir, globals.file), "utf-8"), roles);
    // Sans ON_ERROR_STOP : une appartenance déjà accordée n'est pas un problème.
    await execInContainer(container, `${PG_ENV} psql -Xqw -d template1 -f -`, [], { input: Buffer.from(sql) });
  }

  const version = Number((await psql("template1", "SHOW server_version_num;")).stdout.trim());
  for (const dump of dumps) {
    if (dump.database === null) continue;
    const ident = quoteIdent(dump.database);
    const literal = `'${dump.database.replace(/'/g, "''")}'`;
    if (version >= 130000) {
      await psql("template1", `DROP DATABASE IF EXISTS ${ident} WITH (FORCE);`);
    } else {
      await psql("template1", `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = ${literal};`);
      await psql("template1", `DROP DATABASE IF EXISTS ${ident};`);
    }

    let target = "template1";
    let create = "--create";
    if (dump.timescale) {
      // Procédure imposée par TimescaleDB : l'extension d'abord, puis le mode
      // « restauration » autour de pg_restore.
      await psql("template1", `CREATE DATABASE ${ident} TEMPLATE template0${dump.owner ? ` OWNER ${quoteIdent(dump.owner)}` : ""};`);
      await psql(dump.database, "CREATE EXTENSION IF NOT EXISTS timescaledb; SELECT timescaledb_pre_restore();");
      target = dump.database;
      create = "";
    }
    const { stderr, code } = await execInContainer(
      container,
      `${PG_ENV} pg_restore -w ${create} -d "$1"`,
      [pgConnString(target)],
      { input: join(dir, dump.file), tolerate: [1] },
    );
    if (dump.timescale) await psql(dump.database, "SELECT timescaledb_post_restore();");

    if (code !== 0) {
      // Code 1 : soit des erreurs ignorées (droits, réglage inconnu…), soit un
      // échec total. La base n'existe alors pas, ou est vide.
      const ignored = /errors ignored on restore: (\d+)/.exec(stderr);
      if (!ignored) throw new Error(`Restauration de la base « ${dump.database} » : ${lastLines(stderr)}`);
      const firstError = stderr.split("\n").find((l) => l.includes("error:") && !l.includes("errors ignored")) ?? "";
      warnings.push(`Base « ${dump.database} » : ${ignored[1]} erreur(s) ignorée(s) par pg_restore. ${firstError.slice(0, 300)}`.trim());
    }
  }
  return warnings;
}

async function restoreMysql({ container, dumps, dir }: RestoreParams): Promise<string[]> {
  for (const dump of dumps) {
    try {
      await execInContainer(container, `${MYSQL_ENV} exec "$CLIENT" -u "$U"`, [], { input: join(dir, dump.file) });
    } catch (err) {
      throw new Error(`Restauration de la base « ${dump.database} » : ${(err as Error).message}`);
    }
  }
  return [];
}
