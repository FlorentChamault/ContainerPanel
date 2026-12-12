import { desc, eq, lt } from "drizzle-orm";
import type { FastifyInstance, FastifyRequest } from "fastify";
import type { AuditPage } from "@containerpanel/shared";
import { db } from "../db/client.js";
import { auditLog, projects } from "../db/schema.js";
import { AUDIT_IGNORED, AUDIT_LABELS } from "./actions.js";

const RETENTION_MS = 365 * 24 * 60 * 60 * 1000;
// Borne la base si quelqu'un s'acharne sur la page de connexion.
const MAX_ENTRIES = 50_000;
const PRUNE_INTERVAL_MS = 24 * 60 * 60 * 1000;
const PAGE_SIZE = 50;

declare module "fastify" {
  interface FastifyRequest {
    // Cible affichée dans le journal. Déduite de l'URL ; les routes de création,
    // où l'URL ne dit rien, la renseignent elles-mêmes. Jamais de secret ici.
    auditTarget: string | null;
    auditActor: string | null;
  }
}

interface Entry {
  label: string;
  target?: string | null;
  ok: boolean;
  status: number;
}

export function recordAudit(request: FastifyRequest, entry: Entry): void {
  const row = {
    at: new Date(),
    actor: request.session?.email ?? request.auditActor,
    ip: request.ip,
    label: entry.label,
    target: entry.target ?? null,
    ok: entry.ok,
    status: entry.status,
  };
  db.insert(auditLog).values(row).run();
  // Aussi dans journald, que le panel ne peut pas réécrire.
  request.log.info({ audit: row }, "audit");
}

function targetFromUrl(request: FastifyRequest): string | null {
  const { id, name } = (request.params ?? {}) as { id?: string; name?: string };
  const isProject = request.routeOptions.url?.startsWith("/api/projects/:id");
  const project = isProject && id ? db.select({ name: projects.name }).from(projects).where(eq(projects.id, id)).get()?.name : id;
  return [project, name].filter(Boolean).join(" / ").slice(0, 200) || null;
}

export function auditRequests(app: FastifyInstance): void {
  app.decorateRequest("auditTarget", null);
  app.decorateRequest("auditActor", null);

  const routeKey = (request: FastifyRequest) => `${request.method} ${request.routeOptions.url}`;
  const isAudited = (request: FastifyRequest) =>
    !["GET", "HEAD", "OPTIONS"].includes(request.method) &&
    request.routeOptions.url !== undefined &&
    !AUDIT_IGNORED.has(routeKey(request));

  // Avant la route : après, le projet peut être supprimé et la session fermée.
  app.addHook("preHandler", async (request) => {
    if (!isAudited(request) || !request.session.email) return;
    request.auditActor = request.session.email;
    request.auditTarget = targetFromUrl(request);
  });

  app.addHook("onResponse", async (request, reply) => {
    // Requête anonyme : déjà refusée (401), rien à attribuer.
    if (!request.auditActor) return;
    const key = routeKey(request);
    try {
      recordAudit(request, {
        label: AUDIT_LABELS[key] ?? key,
        target: request.auditTarget,
        ok: reply.statusCode < 400,
        status: reply.statusCode,
      });
    } catch (err) {
      request.log.error(err, "écriture du journal d'audit échouée");
    }
  });
}

export function listAudit(before: number | null): AuditPage {
  const rows = db
    .select()
    .from(auditLog)
    .where(before === null ? undefined : lt(auditLog.id, before))
    .orderBy(desc(auditLog.id))
    .limit(PAGE_SIZE + 1)
    .all();
  const entries = rows.slice(0, PAGE_SIZE).map((row) => ({ ...row, at: row.at.toISOString() }));
  return { entries, next: rows.length > PAGE_SIZE ? entries[entries.length - 1].id : null };
}

export function pruneAudit(now = Date.now()): void {
  db.delete(auditLog).where(lt(auditLog.at, new Date(now - RETENTION_MS))).run();
  const oldestKept = db.select({ id: auditLog.id }).from(auditLog).orderBy(desc(auditLog.id)).limit(1).offset(MAX_ENTRIES).get();
  if (oldestKept) db.delete(auditLog).where(lt(auditLog.id, oldestKept.id + 1)).run();
}

export function startAuditPrune(): void {
  pruneAudit();
  setInterval(pruneAudit, PRUNE_INTERVAL_MS).unref();
}
