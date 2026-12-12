import { execFileSync } from "node:child_process";
import { createHmac } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { config } from "../src/config.js";
import { db, sqlite } from "../src/db/client.js";
import { gitDeployments, projects } from "../src/db/schema.js";
import { commandEnv } from "../src/projects/dockerEnv.js";
import { gitInvocation } from "../src/projects/gitAccess.js";
import { resolveProjectDir } from "../src/projects/paths.js";
import { Browser, createTestApp } from "./helpers.js";

const root = mkdtempSync(join(tmpdir(), "cp-git-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));
const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.com", "-c", "init.defaultBranch=main", ...args], { cwd, stdio: "pipe" }).toString().trim();

const origin = join(root, "origin");
function commit(file: string, content: string, message: string): string {
  writeFileSync(join(origin, file), content);
  git(origin, "add", ".");
  git(origin, "commit", "-qm", message);
  return git(origin, "rev-parse", "HEAD");
}

let app: FastifyInstance;
let browser: Browser;
let id: string;
let dir: string;
beforeAll(async () => {
  mkdirSync(origin);
  git(origin, "init", "-q");
  commit("README.md", "un", "Premier commit");
  app = await createTestApp();
  browser = new Browser(app);
  await browser.login();
  // file:// : un chemin nu ignorerait --depth, contrairement à un vrai dépôt.
  const created = await browser.post("/api/projects", { name: "Depuis git", repoUrl: `file://${origin}` });
  expect(created.statusCode, created.body).toBe(201);
  id = created.json().id;
  dir = resolveProjectDir(created.json());
});

async function settled() {
  await vi.waitFor(
    () => expect(db.select().from(gitDeployments).all().filter((d) => d.status === "queued" || d.status === "running")).toEqual([]),
    { timeout: 15_000, interval: 50 },
  );
  return (await browser.get(`/api/projects/${id}/deployments`)).json();
}

describe("environnement des commandes", () => {
  // Compose fait passer l'environnement avant le .env du projet : un projet qui
  // utilise ${ADMIN_PASSWORD} recevait celui du panel.
  it("ne transmet aucun réglage du panel", () => {
    const env = commandEnv({ PATH: "/bin", HOME: "/h", ADMIN_PASSWORD: "x", SESSION_SECRET: "x", DATABASE_PATH: "x", SMTP_HOST: "x", API_PORT: "1", https_proxy: "p" });
    expect(env).toEqual({ PATH: "/bin", HOME: "/h", https_proxy: "p" });
    const { env: gitEnv } = gitInvocation({ type: "server" });
    expect(gitEnv.ADMIN_PASSWORD).toBeUndefined();
    expect(gitEnv.SESSION_SECRET).toBeUndefined();
  });
});

describe("accès au dépôt", () => {
  const token = "glpat-tres-secret";
  it("ne met le jeton ni en ligne de commande, ni dans la réponse, ni dans la base", async () => {
    const { args, env } = gitInvocation({ type: "token", origin: "https://git.example.com", username: "oauth2", token });
    expect(args.join(" ")).not.toContain(token);
    expect(env.CP_GIT_TOKEN).toBe(token);
    const fill = (host: string) =>
      execFileSync("git", [...args, "credential", "fill"], { env, input: `protocol=https\nhost=${host}\n\n`, stdio: "pipe" }).toString();
    expect(fill("git.example.com")).toContain(`password=${token}`);
    // Un autre serveur (redirection, sous-module…) ne le reçoit pas.
    expect(() => fill("autre.example.com")).toThrow();
  });

  it("refuse un identifiant dans l'adresse et les accès incompatibles", async () => {
    const check = (repoUrl: string, access: object) => browser.post("/api/git/check", { repoUrl, access });
    expect((await check("https://moi:secret@git.example.com/a.git", { type: "server" })).json().error).toContain("Jeton d'accès");
    expect((await check("git@git.example.com:a.git", { type: "token", token })).json().error).toContain("https://");
    expect((await check("https://git.example.com/a.git", { type: "deploy-key", keyId: "3f0e8a9e-2b51-4f0a-9d64-0a4f1b6f2c11" })).json().error).toContain("SSH");
    expect((await check("--upload-pack=touch /tmp/x", { type: "server" })).statusCode).toBe(400);
  });

  it("garde l'accès en place si le nouveau ne marche pas", async () => {
    const response = await browser.put(`/api/projects/${id}/git/access`, { repoUrl: `file://${root}/absent`, access: { type: "server" } });
    expect(response.statusCode).toBe(400);
    expect((await browser.get(`/api/projects/${id}/git`)).json().repoUrl).toBe(`file://${origin}`);
    expect(git(dir, "remote", "get-url", "origin")).toBe(`file://${origin}`);
  });

  it("crée une clé par projet, lisible du seul panel", async () => {
    const [a, b] = [(await browser.post("/api/git/keys")).json(), (await browser.post("/api/git/keys")).json()];
    expect(a.publicKey).toMatch(/^ssh-ed25519 /);
    expect(a.publicKey).not.toBe(b.publicKey);
    expect(statSync(join(config.sshDir, "projects", a.id)).mode & 0o777).toBe(0o600);
    const saved = await browser.put(`/api/projects/${id}/git/access`, { repoUrl: `file://${origin}`, access: { type: "deploy-key", keyId: a.id } });
    expect(saved.json().access).toEqual({ type: "deploy-key", publicKey: a.publicKey, username: null });
    expect(gitInvocation({ type: "deploy-key", keyId: a.id }).env.GIT_SSH_COMMAND).toContain(a.id);
  });
});

describe("webhook", () => {
  let secret: string;
  const url = () => `/api/webhooks/git/${id}`;
  const push = (branch = "main", after = "a".repeat(40)) => JSON.stringify({ ref: `refs/heads/${branch}`, after });
  // Sans session : c'est la forge qui appelle.
  const send = (body: string, headers: Record<string, string>) =>
    app.inject({ method: "POST", url: url(), payload: body, headers: { "content-type": "application/json", ...headers } });
  const github = (body: string, event = "push", key = secret) =>
    send(body, { "x-github-event": event, "x-hub-signature-256": `sha256=${createHmac("sha256", key).update(body).digest("hex")}` });

  it("est fermé tant qu'il n'est pas activé", async () => {
    expect((await github(push(), "push", "")).statusCode).toBe(401);
    secret = (await browser.post(`/api/projects/${id}/git/webhook`)).json().secret;
    expect(secret).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify((await browser.get(`/api/projects/${id}/git`)).json())).not.toContain(secret);
  });

  it("refuse toute requête non signée par le bon secret", async () => {
    const body = push();
    expect((await send(body, { "x-github-event": "push" })).statusCode).toBe(401);
    expect((await send(body, { "x-github-event": "push", "x-hub-signature-256": "sha256=" })).statusCode).toBe(401);
    expect((await github(body, "push", "mauvais")).statusCode).toBe(401);
    expect((await send(body, { "x-gitlab-event": "Push Hook", "x-gitlab-token": "mauvais" })).statusCode).toBe(401);
    // Signature valable pour un autre contenu.
    const signature = `sha256=${createHmac("sha256", secret).update(push("autre")).digest("hex")}`;
    expect((await send(body, { "x-github-event": "push", "x-hub-signature-256": signature })).statusCode).toBe(401);
    expect((await browser.get(`/api/projects/${id}/deployments`)).json()).toEqual([]);
  });

  it("ignore ce qui n'est pas un push sur la branche suivie", async () => {
    for (const response of [
      await github("{}", "ping"),
      await github(push("autre")),
      await github(push("main", "0".repeat(40))),
      await github(JSON.stringify({ ref: "refs/tags/v1", after: "a".repeat(40) })),
    ]) {
      expect(response.statusCode).toBe(200);
    }
    expect((await github("pas du json")).statusCode).toBe(400);
    expect((await browser.get(`/api/projects/${id}/deployments`)).json()).toEqual([]);
  });

  it("déploie sur un push de GitHub, GitLab ou Gitea", async () => {
    const sha = commit("README.md", "deux", "Deuxième commit");
    const form = `payload=${encodeURIComponent(push())}`;
    const sign = (body: string) => createHmac("sha256", secret).update(body).digest("hex");
    for (const response of [
      await github(push()),
      await send(push(), { "x-gitlab-event": "Push Hook", "x-gitlab-token": secret }),
      await send(push(), { "x-gitea-event": "push", "x-gitea-signature": sign(push()) }),
      await send(form, { "content-type": "application/x-www-form-urlencoded", "x-github-event": "push", "x-hub-signature-256": `sha256=${sign(form)}` }),
    ]) {
      expect(response.statusCode, response.body).toBe(202);
    }
    const history = await settled();
    // Le premier part ; les suivants, arrivés pendant ce temps, n'en font qu'un.
    expect(history).toHaveLength(2);
    expect(history[1]).toMatchObject({ trigger: "webhook", branch: "main", commit: sha, subject: "Deuxième commit", author: "Test", status: "failed" });
    expect(history[1].message).toContain("docker-compose.yml");
    expect(readFileSync(join(dir, "README.md"), "utf-8")).toBe("deux");
    const { log } = (await browser.get(`/api/projects/${id}/deployments/${history[1].id}/log`)).json();
    expect(log).toContain("==> Récupération du code");
  });

  it("refuse d'écraser une modification faite sur le serveur, et dit laquelle", async () => {
    commit("README.md", "trois", "Troisième commit");
    writeFileSync(join(dir, "README.md"), "retouche");
    await github(push());
    const [last] = await settled();
    expect(last.status).toBe("failed");
    expect(last.message).toContain("README.md");
    expect(readFileSync(join(dir, "README.md"), "utf-8")).toBe("retouche");
    git(dir, "checkout", "README.md");
  });

  it("change de secret, puis se ferme", async () => {
    const previous = secret;
    secret = (await browser.post(`/api/projects/${id}/git/webhook`)).json().secret;
    expect((await github("{}", "ping", previous)).statusCode).toBe(401);
    expect((await github("{}", "ping")).statusCode).toBe(200);
    await browser.delete(`/api/projects/${id}/git/webhook`);
    expect((await github("{}", "ping")).statusCode).toBe(401);
  });
});

it("garde les secrets dans des fichiers 0600, hors de la base", () => {
  const folder = join(config.secretsDir, "git");
  for (const file of readdirSync(folder)) expect(statSync(join(folder, file)).mode & 0o777).toBe(0o600);
  expect(existsSync(join(folder, `${id}.json`))).toBe(true);
  const columns = (sqlite.prepare("PRAGMA table_info(projects)").all() as { name: string }[]).map((c) => c.name);
  expect(columns.filter((c) => /token|secret|key/.test(c))).toEqual([]);
});

it("ne laisse rien derrière un projet supprimé", async () => {
  const [{ id: deploymentId }] = (await browser.get(`/api/projects/${id}/deployments`)).json();
  expect(existsSync(join(config.deploymentLogsDir, `${deploymentId}.log`))).toBe(true);
  expect((await browser.delete(`/api/projects/${id}`)).statusCode).toBe(204);
  expect(existsSync(join(config.deploymentLogsDir, `${deploymentId}.log`))).toBe(false);
  expect(existsSync(join(config.secretsDir, "git", `${id}.json`))).toBe(false);
  expect(db.select().from(gitDeployments).all()).toEqual([]);
  expect(db.select().from(projects).all()).toEqual([]);
});
