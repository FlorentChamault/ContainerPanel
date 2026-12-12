import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll } from "vitest";

// Exécuté avant l'import de config.ts, qui lit process.env une seule fois.
const root = mkdtempSync(join(tmpdir(), "cp-test-"));

Object.assign(process.env, {
  DATABASE_PATH: join(root, "test.sqlite"),
  PROJECTS_ROOT: join(root, "projects"),
  CADDYFILE_PATH: join(root, "Caddyfile"),
  // Port fermé : un test ne doit jamais parler au vrai Caddy.
  CADDY_ADMIN_URL: "http://127.0.0.1:1",
  SESSION_SECRET: "secret-de-session-pour-les-tests-uniquement",
  COOKIE_SECURE: "false",
  ADMIN_EMAIL: "admin@example.com",
  ADMIN_PASSWORD: "mot-de-passe-de-test",
  SMTP_HOST: "",
  UPDATE_CHECK: "false",
  // Comme pour Caddy : un test ne démarre jamais de vrai conteneur.
  DOCKER_HOST: `unix://${join(root, "absent.sock")}`,
});

afterAll(() => rmSync(root, { recursive: true, force: true }));
