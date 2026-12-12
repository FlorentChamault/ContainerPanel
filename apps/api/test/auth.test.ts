import { existsSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { AuditPage } from "@containerpanel/shared";
import { buildApp } from "../src/app.js";
import { totpCode } from "../src/auth/totp.js";
import { config } from "../src/config.js";
import { db } from "../src/db/client.js";
import { auditLog, events } from "../src/db/schema.js";
import { Browser, CREDENTIALS, createTestApp } from "./helpers.js";

const TWO_FACTOR_FILE = join(config.secretsDir, "two-factor.json");
let app: FastifyInstance;
let ips = 0;
let day = 0;
const newIp = () => `198.51.100.${++ips}`;
const eventTitles = () => db.select().from(events).all().map((e) => e.title);

beforeAll(async () => {
  app = await createTestApp();
});
beforeEach(() => {
  rmSync(TWO_FACTOR_FILE, { force: true });
  db.delete(events).run();
  db.delete(auditLog).run();
  // Un jour de plus à chaque test : les compteurs d'essais du précédent ont expiré.
  vi.useFakeTimers({ toFake: ["Date"], now: new Date(Date.UTC(2026, 5, ++day, 12)) });
});
afterEach(() => {
  vi.useRealTimers();
});

describe("connexion", () => {
  it("ouvre une session, la ferme, et ne crée rien pour un visiteur", async () => {
    const browser = new Browser(app, newIp());
    const anonymous = await browser.get("/api/auth/me");
    expect(anonymous.statusCode).toBe(401);
    expect(anonymous.headers["set-cookie"]).toBeUndefined();

    expect((await browser.login("faux")).statusCode).toBe(401);
    expect((await browser.login()).json()).toEqual({ email: CREDENTIALS.email, twoFactorRequired: false });
    expect((await browser.get("/api/auth/me")).statusCode).toBe(200);
    const stolen = browser.clone(newIp());
    await browser.post("/api/auth/logout");
    expect((await stolen.get("/api/auth/me")).statusCode).toBe(401);
  });

  it("change l'identifiant de session à la connexion", async () => {
    const browser = new Browser(app, newIp());
    await browser.login();
    const before = browser.clone(newIp());
    await browser.login();
    expect((await before.get("/api/auth/me")).statusCode).toBe(401);
    expect((await browser.get("/api/auth/me")).statusCode).toBe(200);
  });

  it("bloque une adresse après 5 échecs, même avec le bon mot de passe, sans gêner les autres", async () => {
    const attacker = new Browser(app, newIp());
    for (let i = 0; i < 5; i++) expect((await attacker.login("faux")).statusCode).toBe(401);
    const blocked = await attacker.login();
    expect(blocked.statusCode).toBe(429);
    expect(Number(blocked.headers["retry-after"])).toBeGreaterThan(0);
    expect(eventTitles()).toEqual(["Connexions bloquées après plusieurs échecs"]);
    expect((await new Browser(app, newIp()).login()).statusCode).toBe(200);

    vi.setSystemTime(Date.now() + 15 * 60 * 1000 + 1000);
    expect((await attacker.login()).statusCode).toBe(200);
  });

  it("ne croit pas une adresse ajoutée par le navigateur", async () => {
    const real = newIp();
    for (let i = 0; i < 5; i++) await new Browser(app, `10.0.0.${i}, ${real}`).login("faux");
    expect((await new Browser(app, `10.9.9.9, ${real}`).login()).statusCode).toBe(429);
  });

  it("pose un cookie Secure derrière Caddy en HTTPS", async () => {
    config.cookieSecure = true;
    const secure = await buildApp();
    config.cookieSecure = false;
    const response = await secure.inject({
      method: "POST",
      url: "/api/auth/login",
      payload: CREDENTIALS,
      headers: { "x-forwarded-for": newIp(), "x-forwarded-proto": "https" },
    });
    expect(response.cookies).toMatchObject([{ name: "sessionId", secure: true, httpOnly: true, sameSite: "Lax" }]);
  });

  it("session expirée au bout de 7 jours d'inactivité", async () => {
    const browser = new Browser(app, newIp());
    await browser.login();
    vi.setSystemTime(Date.now() + 8 * 24 * 3600 * 1000);
    expect((await browser.get("/api/auth/me")).statusCode).toBe(401);
  });
});

async function enable2fa(browser: Browser) {
  const { secret } = (await browser.post("/api/auth/2fa/setup", { password: CREDENTIALS.password })).json();
  const { recoveryCodes } = (await browser.post("/api/auth/2fa/enable", { code: totpCode(secret) })).json();
  vi.setSystemTime(Date.now() + 60_000);
  return { secret: secret as string, recoveryCodes: recoveryCodes as string[] };
}

describe("double authentification", () => {
  it("s'active avec un premier code valide et déconnecte les autres appareils", async () => {
    const browser = new Browser(app, newIp());
    const other = new Browser(app, newIp());
    await browser.login();
    await other.login();
    expect((await browser.post("/api/auth/2fa/setup", { password: "faux" })).statusCode).toBe(403);
    expect((await browser.post("/api/auth/2fa/enable", { code: "123456" })).statusCode).toBe(409);

    const { secret } = (await browser.post("/api/auth/2fa/setup", { password: CREDENTIALS.password })).json();
    const wrong = totpCode(secret, Date.now() + 3600_000);
    expect((await browser.post("/api/auth/2fa/enable", { code: wrong })).statusCode).toBe(400);
    expect(existsSync(TWO_FACTOR_FILE)).toBe(false);

    const enabled = (await browser.post("/api/auth/2fa/enable", { code: totpCode(secret) })).json();
    expect(new Set(enabled.recoveryCodes).size).toBe(10);
    expect((await browser.get("/api/auth/2fa")).json()).toMatchObject({ enabled: true, recoveryCodesLeft: 10 });
    expect((await other.get("/api/auth/me")).statusCode).toBe(401);
  });

  it("le mot de passe seul ne donne accès à rien", async () => {
    const browser = new Browser(app, newIp());
    await browser.login();
    const { secret } = await enable2fa(browser);

    const next = new Browser(app, newIp());
    expect((await next.login()).json()).toEqual({ email: null, twoFactorRequired: true });
    for (const url of ["/api/auth/me", "/api/projects", "/api/auth/2fa"]) expect((await next.get(url)).statusCode).toBe(401);
    expect((await next.post("/api/auth/2fa/disable", { password: CREDENTIALS.password, code: totpCode(secret) })).statusCode).toBe(401);

    const code = totpCode(secret);
    expect((await next.post("/api/auth/login/code", { code })).json().email).toBe(CREDENTIALS.email);
    expect((await next.get("/api/projects")).statusCode).toBe(200);

    // Même code, intercepté.
    const thief = new Browser(app, newIp());
    await thief.login();
    expect((await thief.post("/api/auth/login/code", { code })).statusCode).toBe(401);
  });

  it("un code de secours sert une seule fois et prévient", async () => {
    const browser = new Browser(app, newIp());
    await browser.login();
    const { recoveryCodes } = await enable2fa(browser);
    for (const expected of [200, 401]) {
      const next = new Browser(app, newIp());
      await next.login();
      expect((await next.post("/api/auth/login/code", { code: recoveryCodes[0].toLowerCase() })).statusCode).toBe(expected);
    }
    expect((await browser.get("/api/auth/2fa")).json().recoveryCodesLeft).toBe(9);
    expect(eventTitles()).toContain("Connexion avec un code de secours");
  });

  it("l'étape du code expire et refuse sans mot de passe préalable", async () => {
    const browser = new Browser(app, newIp());
    await browser.login();
    const { secret } = await enable2fa(browser);
    const next = new Browser(app, newIp());
    expect((await next.post("/api/auth/login/code", { code: totpCode(secret) })).statusCode).toBe(409);
    await next.login();
    vi.setSystemTime(Date.now() + 6 * 60_000);
    expect((await next.post("/api/auth/login/code", { code: totpCode(secret) })).statusCode).toBe(409);
  });

  it("20 codes faux depuis des adresses différentes bloquent l'étape du code", async () => {
    const browser = new Browser(app, newIp());
    await browser.login();
    const { secret } = await enable2fa(browser);
    for (let i = 0; i < 20; i++) {
      const attacker = new Browser(app, newIp());
      await attacker.login();
      expect((await attacker.post("/api/auth/login/code", { code: "000000" })).statusCode).toBe(401);
    }
    const next = new Browser(app, newIp());
    await next.login();
    expect((await next.post("/api/auth/login/code", { code: totpCode(secret) })).statusCode).toBe(429);
    expect(eventTitles()).toContain("Mot de passe administrateur probablement compromis");
    vi.setSystemTime(Date.now() + 16 * 60_000);
    await next.login();
    expect((await next.post("/api/auth/login/code", { code: totpCode(secret) })).statusCode).toBe(200);
  });

  it("se désactive avec mot de passe et code, ou en supprimant le fichier sur le serveur", async () => {
    const browser = new Browser(app, newIp());
    await browser.login();
    const { secret, recoveryCodes } = await enable2fa(browser);
    const disable = (password: string, code: string) => browser.post("/api/auth/2fa/disable", { password, code });
    expect((await disable("faux", totpCode(secret))).statusCode).toBe(403);
    expect((await disable(CREDENTIALS.password, "000000")).statusCode).toBe(403);
    expect((await disable(CREDENTIALS.password, recoveryCodes[0])).json().enabled).toBe(false);
    expect(eventTitles()).toContain("Double authentification désactivée");

    await enable2fa(browser);
    rmSync(TWO_FACTOR_FILE);
    expect((await new Browser(app, newIp()).login()).json().twoFactorRequired).toBe(false);
  });

  it("un réglage corrompu ne désactive pas la protection", async () => {
    const browser = new Browser(app, newIp());
    await browser.login();
    await enable2fa(browser);
    writeFileSync(TWO_FACTOR_FILE, "{");
    const next = new Browser(app, newIp());
    expect((await next.login()).statusCode).toBe(500);
    expect((await next.get("/api/auth/me")).statusCode).toBe(401);
  });
});

describe("journal d'audit", () => {
  const journal = async (browser: Browser) =>
    ((await browser.get("/api/system/audit")).json() as AuditPage).entries.map((e) => `${e.ok ? "ok" : "refus"} ${e.label} ${e.target ?? ""}`.trim());

  it("note connexions, échecs et actions avec l'adresse réelle, sans secret", async () => {
    const ip = newIp();
    const browser = new Browser(app, ip);
    await browser.login("mauvais-mot-de-passe");
    await browser.login();
    await browser.post("/api/projects", { name: "x" });
    await browser.delete("/api/projects/inconnu");
    expect(await journal(browser)).toEqual([
      "refus Suppression du projet",
      "refus Création de projet",
      "ok Connexion",
      "refus Connexion refusée",
    ]);
    const rows = db.select().from(auditLog).all();
    expect(new Set(rows.map((r) => r.ip))).toEqual(new Set([ip]));
    expect(rows.map((r) => r.actor)).toEqual([null, CREDENTIALS.email, CREDENTIALS.email, CREDENTIALS.email]);
    expect(JSON.stringify(rows)).not.toContain("mauvais-mot-de-passe");
  });

  it("note la déconnexion et ignore les requêtes anonymes", async () => {
    const browser = new Browser(app, newIp());
    await browser.delete("/api/projects/x");
    await browser.login();
    await browser.post("/api/auth/logout");
    expect(db.select().from(auditLog).all().map((r) => [r.label, r.actor])).toEqual([
      ["Connexion", CREDENTIALS.email],
      ["Déconnexion", CREDENTIALS.email],
    ]);
  });

  it("se lit page par page", async () => {
    const browser = new Browser(app, newIp());
    await browser.login();
    db.delete(auditLog).run();
    for (let i = 0; i < 120; i++) {
      db.insert(auditLog).values({ at: new Date(), actor: null, ip: "x", label: String(i), target: null, ok: true, status: 200 }).run();
    }
    const labels: string[] = [];
    let before: number | null = null;
    do {
      const page = (await browser.get(`/api/system/audit${before ? `?before=${before}` : ""}`)).json() as AuditPage;
      labels.push(...page.entries.map((e) => e.label));
      before = page.next;
    } while (before !== null);
    expect(labels).toEqual(Array.from({ length: 120 }, (_, i) => String(119 - i)));
  });
});
