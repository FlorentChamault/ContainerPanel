import { createHash, timingSafeEqual } from "node:crypto";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import type { LoginResult, TwoFactorSetup } from "@containerpanel/shared";
import { recordAudit } from "../audit/log.js";
import { config } from "../config.js";
import { alertByEmail, logEvent } from "../metrics/alerts.js";
import { requireAuth } from "./guard.js";
import { closeOtherSessions, openSession } from "./sessions.js";
import { Throttle, clientKey } from "./throttle.js";
import { newSecret, otpauthUri } from "./totp.js";
import { disableTwoFactor, enableTwoFactor, isTwoFactorEnabled, renewRecoveryCodes, twoFactorStatus, consumeSecondFactor } from "./twoFactor.js";

const loginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1),
});
const codeSchema = z.object({ code: z.string().trim().min(6).max(64) });
const passwordSchema = z.object({ password: z.string().min(1) });

const MINUTE = 60 * 1000;
const PENDING_LOGIN_MS = 5 * MINUTE;

// Par client : mots de passe et codes confondus.
const perClient = new Throttle(5, 15 * MINUTE);
// Tous clients confondus, pour le code seulement : y arriver suppose de connaître
// le mot de passe, donc un inconnu ne peut pas s'en servir pour bloquer l'admin.
const allCodes = new Throttle(20, 15 * MINUTE);
const ALL = "all";

// Compare des empreintes : durée identique quelle que soit la longueur saisie.
function safeEqual(a: string, b: string): boolean {
  const digest = (text: string) => createHash("sha256").update(text).digest();
  return timingSafeEqual(digest(a), digest(b));
}

function refuseIfLocked(request: FastifyRequest, reply: FastifyReply, throttles: [Throttle, string][]): boolean {
  const wait = Math.max(...throttles.map(([throttle, key]) => throttle.retryAfter(key)));
  if (wait === 0) return false;
  reply
    .code(429)
    .header("Retry-After", String(wait))
    .send({ error: `Trop d'essais. Réessayez dans ${Math.ceil(wait / 60)} min.` });
  return true;
}

function warn(request: FastifyRequest, title: string, message: string): void {
  logEvent("warning", title, message);
  void alertByEmail(title, message, request.log);
}

function failed(request: FastifyRequest, what: "mot de passe" | "code"): void {
  const locked = perClient.fail(clientKey(request.ip));
  if (locked) {
    warn(
      request,
      "Connexions bloquées après plusieurs échecs",
      `L'adresse ${request.ip} a fait 5 essais refusés (dernier : ${what}). Elle est bloquée 15 minutes.`,
    );
  }
}

function failedCode(request: FastifyRequest): void {
  failed(request, "code");
  if (allCodes.fail(ALL)) {
    warn(
      request,
      "Mot de passe administrateur probablement compromis",
      "20 codes de double authentification refusés en 15 minutes, après un mot de passe correct. Changez ADMIN_PASSWORD dans le .env du panel, puis redémarrez-le.",
    );
  }
}

// Redemandé avant de toucher à la double authentification : un cookie volé ne
// doit pas suffire à la désactiver.
function confirmPassword(request: FastifyRequest, reply: FastifyReply, password: string): boolean {
  if (refuseIfLocked(request, reply, [[perClient, clientKey(request.ip)]])) return false;
  if (safeEqual(password, config.adminPassword)) return true;
  failed(request, "mot de passe");
  reply.code(403).send({ error: "Mot de passe incorrect." });
  return false;
}

export async function authRoutes(app: FastifyInstance) {
  app.post("/api/auth/login", async (request, reply) => {
    const parsed = loginSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: "Email et mot de passe requis." });
    }
    if (refuseIfLocked(request, reply, [[perClient, clientKey(request.ip)]])) return reply;

    const { email, password } = parsed.data;
    // Pas de court-circuit : la durée ne dit pas lequel des deux est faux.
    const validEmail = safeEqual(email, config.adminEmail);
    const validPassword = safeEqual(password, config.adminPassword);
    if (!validEmail || !validPassword) {
      failed(request, "mot de passe");
      recordAudit(request, { label: "Connexion refusée", ok: false, status: 401 });
      return reply.code(401).send({ error: "Identifiants invalides." });
    }

    if (isTwoFactorEnabled()) {
      await openSession(request, { pendingLogin: { email, at: Date.now() } });
      return { email: null, twoFactorRequired: true } satisfies LoginResult;
    }
    perClient.reset(clientKey(request.ip));
    await openSession(request, { email });
    recordAudit(request, { label: "Connexion", ok: true, status: 200 });
    return { email, twoFactorRequired: false } satisfies LoginResult;
  });

  app.post("/api/auth/login/code", async (request, reply) => {
    const parsed = codeSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: "Code requis." });
    const pending = request.session.get("pendingLogin");
    if (!pending || Date.now() - pending.at > PENDING_LOGIN_MS) {
      return reply.code(409).send({ error: "Connexion expirée : saisissez de nouveau votre mot de passe." });
    }
    if (refuseIfLocked(request, reply, [[perClient, clientKey(request.ip)], [allCodes, ALL]])) return reply;

    const factor = consumeSecondFactor(parsed.data.code);
    if (!factor) {
      failedCode(request);
      recordAudit(request, { label: "Connexion refusée", target: "code de double authentification", ok: false, status: 401 });
      return reply.code(401).send({ error: "Code incorrect ou déjà utilisé." });
    }
    perClient.reset(clientKey(request.ip));
    allCodes.reset(ALL);
    await openSession(request, { email: pending.email });
    recordAudit(request, { label: "Connexion", target: factor === "recovery" ? "avec un code de secours" : null, ok: true, status: 200 });
    if (factor === "recovery") {
      const { recoveryCodesLeft } = twoFactorStatus();
      warn(request, "Connexion avec un code de secours", `Depuis ${request.ip}. Codes de secours restants : ${recoveryCodesLeft}.`);
    }
    return { email: pending.email, twoFactorRequired: false } satisfies LoginResult;
  });

  app.post("/api/auth/logout", async (request, reply) => {
    await request.session.destroy();
    return reply.code(204).send();
  });

  app.get("/api/auth/me", async (request, reply) => {
    const email = request.session.get("email");
    if (!email) {
      return reply.code(401).send({ error: "Non authentifié." });
    }
    return { email };
  });

  // --- Réglages de la double authentification --------------------------

  app.get("/api/auth/2fa", { preHandler: requireAuth }, async () => twoFactorStatus());

  app.post("/api/auth/2fa/setup", { preHandler: requireAuth }, async (request, reply) => {
    const parsed = passwordSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: "Mot de passe requis." });
    if (!confirmPassword(request, reply, parsed.data.password)) return reply;
    if (isTwoFactorEnabled()) return reply.code(409).send({ error: "La double authentification est déjà activée." });
    const secret = newSecret();
    request.session.set("twoFactorSetup", secret);
    return { secret, uri: otpauthUri(secret, config.adminEmail, "ContainerPanel") } satisfies TwoFactorSetup;
  });

  app.post("/api/auth/2fa/enable", { preHandler: requireAuth }, async (request, reply) => {
    const parsed = codeSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: "Code requis." });
    const secret = request.session.get("twoFactorSetup");
    if (!secret || isTwoFactorEnabled()) {
      return reply.code(409).send({ error: "Activation expirée ou déjà faite : recommencez depuis le début." });
    }
    const recoveryCodes = enableTwoFactor(secret, parsed.data.code.replace(/\s/g, ""));
    if (!recoveryCodes) return reply.code(400).send({ error: "Code incorrect. Vérifiez l'heure de votre téléphone." });
    await openSession(request, { email: request.session.get("email") });
    closeOtherSessions(request);
    logEvent("info", "Double authentification activée", `Depuis ${request.ip}.`);
    return { recoveryCodes };
  });

  app.post("/api/auth/2fa/recovery-codes", { preHandler: requireAuth }, async (request, reply) => {
    const parsed = passwordSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: "Mot de passe requis." });
    if (!confirmPassword(request, reply, parsed.data.password)) return reply;
    if (!isTwoFactorEnabled()) return reply.code(409).send({ error: "La double authentification n'est pas activée." });
    return { recoveryCodes: renewRecoveryCodes() };
  });

  app.post("/api/auth/2fa/disable", { preHandler: requireAuth }, async (request, reply) => {
    const parsed = passwordSchema.extend(codeSchema.shape).safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: "Mot de passe et code requis." });
    if (!confirmPassword(request, reply, parsed.data.password)) return reply;
    if (refuseIfLocked(request, reply, [[allCodes, ALL]])) return reply;
    if (!consumeSecondFactor(parsed.data.code)) {
      failedCode(request);
      return reply.code(403).send({ error: "Code incorrect ou déjà utilisé." });
    }
    disableTwoFactor();
    closeOtherSessions(request);
    warn(request, "Double authentification désactivée", `Depuis ${request.ip}. Si ce n'est pas vous, changez ADMIN_PASSWORD immédiatement.`);
    return twoFactorStatus();
  });
}
