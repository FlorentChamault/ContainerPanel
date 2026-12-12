import { expect, it } from "vitest";
import { sqlite } from "../src/db/client.js";
import { LATEST_SCHEMA_VERSION, currentSchemaVersion, migrate } from "../src/db/migrate.js";

const log = { info: () => {} };
const tables = () => (sqlite.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as { name: string }[]).map((t) => t.name);

it("reprend une base d'avant le versionnage sans perdre ses projets", () => {
  sqlite.exec("CREATE TABLE projects (id TEXT PRIMARY KEY, slug TEXT NOT NULL UNIQUE, name TEXT NOT NULL, repo_url TEXT, created_at INTEGER NOT NULL)");
  sqlite.exec("INSERT INTO projects VALUES ('1', 'ancien', 'Ancien', NULL, 0)");
  migrate(log);
  expect(currentSchemaVersion()).toBe(LATEST_SCHEMA_VERSION);
  expect(sqlite.prepare("SELECT slug, is_group, parent_id FROM projects").get()).toEqual({ slug: "ancien", is_group: 0, parent_id: null });
  expect(tables()).toEqual(expect.arrayContaining(["events", "backup_runs", "service_settings", "audit_log", "git_deployments", "settings", "scheduled_tasks", "task_runs"]));
});

it("ne rejoue rien au démarrage suivant", () => {
  migrate(log);
  expect(sqlite.prepare("SELECT count(*) n FROM projects").get()).toEqual({ n: 1 });
});

it("refuse une base plus récente que le code", () => {
  sqlite.pragma(`user_version = ${LATEST_SCHEMA_VERSION + 1}`);
  expect(() => migrate(log)).toThrow(/ne connaît que jusqu'à/);
});
