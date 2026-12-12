import type Database from "better-sqlite3";
import { sqlite } from "./client.js";

// Migrations versionnées : la version du schéma est stockée dans
// `PRAGMA user_version` (entier dans l'en-tête du fichier SQLite, 0 pour une
// base neuve ou antérieure à ce mécanisme). Chaque migration s'applique une
// seule fois, dans une transaction avec la mise à jour de user_version : une
// migration qui échoue ne laisse ni schéma à moitié modifié ni version avancée.
//
// Règles pour en ajouter une (le panel est mis à jour sur des serveurs qu'on ne
// contrôle pas) :
// - toujours ajouter à la fin avec le numéro suivant, ne jamais modifier une
//   migration déjà publiée ;
// - ne jamais détruire de données utilisateur (pas de DROP d'une table ou
//   d'une colonne qui contient encore de l'information) ;
// - SQL synchrone uniquement : les migrations de données qui touchent au disque
//   ou à Caddy vivent à part (voir proxy/migrate*.ts), idempotentes.

interface Migration {
  version: number;
  name: string;
  up: (db: Database.Database) => void;
}

function columnNames(db: Database.Database, table: string): string[] {
  return (db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((c) => c.name);
}

function addColumnIfMissing(db: Database.Database, table: string, column: string, definition: string): void {
  if (!columnNames(db, table).includes(column)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  }
}

const MIGRATIONS: Migration[] = [
  {
    version: 1,
    // Schéma de référence. Idempotent pour reprendre aussi les bases créées
    // avant le versionnage (user_version = 0 mais tables déjà présentes, avec
    // des colonnes ajoutées au fil de l'eau) : CREATE IF NOT EXISTS + ajout des
    // colonnes manquantes.
    name: "baseline",
    up(db) {
      const legacyProjects = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='projects'").get();
      if (legacyProjects) {
        const cols = columnNames(db, "projects");
        // Tout premier schéma de développement (un projet = un conteneur) :
        // l'ancien code supprimait la table. On refuse plutôt que de perdre des
        // données ; aucune installation publiée n'a ce schéma.
        if (cols.includes("type") || cols.includes("port")) {
          throw new Error(
            "Table projects au format préhistorique (colonnes type/port) : migration automatique impossible sans perte de données.",
          );
        }
      }

      db.exec(`
        CREATE TABLE IF NOT EXISTS projects (
          id TEXT PRIMARY KEY,
          slug TEXT NOT NULL UNIQUE,
          name TEXT NOT NULL,
          repo_url TEXT,
          created_at INTEGER NOT NULL,
          parent_id TEXT,
          is_group INTEGER NOT NULL DEFAULT 0
        )
      `);
      addColumnIfMissing(db, "projects", "parent_id", "TEXT");
      addColumnIfMissing(db, "projects", "is_group", "INTEGER NOT NULL DEFAULT 0");

      db.exec(`
        CREATE TABLE IF NOT EXISTS events (
          id TEXT PRIMARY KEY,
          level TEXT NOT NULL,
          title TEXT NOT NULL,
          message TEXT NOT NULL,
          created_at INTEGER NOT NULL
        )
      `);
      db.exec("CREATE INDEX IF NOT EXISTS events_created_at ON events(created_at)");

      db.exec(`
        CREATE TABLE IF NOT EXISTS system_metrics (
          id TEXT PRIMARY KEY,
          ts INTEGER NOT NULL,
          cpu_load1 REAL NOT NULL,
          mem_used INTEGER NOT NULL,
          mem_total INTEGER NOT NULL,
          disk_used INTEGER NOT NULL,
          disk_total INTEGER NOT NULL,
          net_rx_bps REAL NOT NULL,
          net_tx_bps REAL NOT NULL
        )
      `);
      db.exec("CREATE INDEX IF NOT EXISTS system_metrics_ts ON system_metrics(ts)");

      db.exec(`
        CREATE TABLE IF NOT EXISTS service_metrics (
          id TEXT PRIMARY KEY,
          project_id TEXT NOT NULL,
          service_name TEXT NOT NULL,
          ts INTEGER NOT NULL,
          cpu_percent REAL NOT NULL,
          mem_bytes INTEGER NOT NULL,
          net_rx_bps REAL NOT NULL DEFAULT 0,
          net_tx_bps REAL NOT NULL DEFAULT 0
        )
      `);
      db.exec("CREATE INDEX IF NOT EXISTS service_metrics_lookup ON service_metrics(project_id, service_name, ts)");
      addColumnIfMissing(db, "service_metrics", "net_rx_bps", "REAL NOT NULL DEFAULT 0");
      addColumnIfMissing(db, "service_metrics", "net_tx_bps", "REAL NOT NULL DEFAULT 0");

      // Les anciennes tables/colonnes (service_routes, projects.caddy_config)
      // ne sont plus créées : si elles existent, proxy/migrateServiceRoutes.ts
      // et proxy/migrateProjectCaddyFiles.ts convertissent leur contenu en
      // fichiers Caddy puis les suppriment.
    },
  },
  {
    version: 2,
    name: "sauvegardes",
    up(db) {
      db.exec(`
        CREATE TABLE backup_runs (
          id TEXT PRIMARY KEY,
          kind TEXT NOT NULL,
          trigger TEXT NOT NULL,
          project_slug TEXT,
          project_name TEXT NOT NULL,
          status TEXT NOT NULL,
          started_at INTEGER NOT NULL,
          finished_at INTEGER,
          bytes_total INTEGER,
          bytes_added INTEGER,
          message TEXT
        )
      `);
      db.exec("CREATE INDEX backup_runs_lookup ON backup_runs(project_slug, started_at)");
      db.exec(`
        CREATE TABLE project_backup_settings (
          project_id TEXT PRIMARY KEY,
          enabled INTEGER NOT NULL,
          excluded_volumes TEXT NOT NULL
        )
      `);
    },
  },
  {
    version: 3,
    name: "réglages par service",
    up(db) {
      db.exec(`
        CREATE TABLE service_settings (
          project_id TEXT NOT NULL,
          service_name TEXT NOT NULL,
          zero_downtime INTEGER NOT NULL DEFAULT 0,
          PRIMARY KEY (project_id, service_name)
        )
      `);
    },
  },
  {
    version: 4,
    name: "journal d'audit",
    up(db) {
      db.exec(`
        CREATE TABLE audit_log (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          at INTEGER NOT NULL,
          actor TEXT,
          ip TEXT NOT NULL,
          label TEXT NOT NULL,
          target TEXT,
          ok INTEGER NOT NULL,
          status INTEGER NOT NULL
        )
      `);
      db.exec("CREATE INDEX audit_log_at ON audit_log(at)");
    },
  },
  {
    version: 5,
    name: "déploiements depuis git",
    up(db) {
      db.exec(`
        CREATE TABLE git_deployments (
          id TEXT PRIMARY KEY,
          project_id TEXT NOT NULL,
          trigger TEXT NOT NULL,
          status TEXT NOT NULL,
          step TEXT NOT NULL DEFAULT '',
          branch TEXT,
          previous_commit TEXT,
          commit_sha TEXT,
          subject TEXT,
          author TEXT,
          message TEXT,
          created_at INTEGER NOT NULL,
          started_at INTEGER,
          finished_at INTEGER
        )
      `);
      db.exec("CREATE INDEX git_deployments_lookup ON git_deployments(project_id, created_at)");
    },
  },
  {
    version: 6,
    name: "réglages du panel et tâches planifiées",
    up(db) {
      db.exec("CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
      db.exec(`
        CREATE TABLE scheduled_tasks (
          id TEXT PRIMARY KEY,
          project_id TEXT NOT NULL,
          name TEXT NOT NULL,
          service TEXT NOT NULL,
          mode TEXT NOT NULL,
          command TEXT NOT NULL,
          user TEXT,
          schedule TEXT NOT NULL,
          timeout_minutes INTEGER NOT NULL,
          enabled INTEGER NOT NULL,
          created_at INTEGER NOT NULL
        )
      `);
      db.exec(`
        CREATE TABLE task_runs (
          id TEXT PRIMARY KEY,
          task_id TEXT NOT NULL,
          trigger TEXT NOT NULL,
          status TEXT NOT NULL,
          exit_code INTEGER,
          message TEXT,
          started_at INTEGER NOT NULL,
          finished_at INTEGER
        )
      `);
      db.exec("CREATE INDEX task_runs_lookup ON task_runs(task_id, started_at)");
    },
  },
];

export const LATEST_SCHEMA_VERSION = MIGRATIONS[MIGRATIONS.length - 1].version;

export function currentSchemaVersion(): number {
  return sqlite.pragma("user_version", { simple: true }) as number;
}

export function migrate(log: { info: (msg: string) => void }): void {
  const current = currentSchemaVersion();

  // Base écrite par une version plus récente du panel (ex. retour arrière du
  // code sans restaurer la sauvegarde de la base) : le vieux code ne connaît
  // pas ce schéma, mieux vaut ne pas démarrer que l'abîmer.
  if (current > LATEST_SCHEMA_VERSION) {
    throw new Error(
      `La base est au schéma v${current}, mais cette version du panel ne connaît que jusqu'à v${LATEST_SCHEMA_VERSION}. ` +
        "Restaurez la sauvegarde de la base faite avant la mise à jour (data/backups/) ou repassez à la version plus récente.",
    );
  }

  for (const migration of MIGRATIONS) {
    if (migration.version <= current) continue;
    sqlite.transaction(() => {
      migration.up(sqlite);
      sqlite.pragma(`user_version = ${migration.version}`);
    })();
    log.info(`migration du schéma v${migration.version} (${migration.name}) appliquée`);
  }
}
