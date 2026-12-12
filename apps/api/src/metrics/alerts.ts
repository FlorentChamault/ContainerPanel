import { randomUUID } from "node:crypto";
import nodemailer from "nodemailer";
import { config } from "../config.js";
import { db } from "../db/client.js";
import { events } from "../db/schema.js";

export function logEvent(level: "warning" | "critical" | "info", title: string, message: string): void {
  db.insert(events).values({ id: randomUUID(), level, title, message, createdAt: new Date() }).run();
}

let transporter: ReturnType<typeof nodemailer.createTransport> | null = null;

function getTransporter() {
  if (!config.smtpHost || !config.alertEmailTo) return null;
  if (!transporter) {
    transporter = nodemailer.createTransport({
      host: config.smtpHost,
      port: config.smtpPort,
      secure: config.smtpPort === 465,
      auth: config.smtpUser ? { user: config.smtpUser, pass: config.smtpPassword } : undefined,
    });
  }
  return transporter;
}

async function sendAlertEmail(subject: string, text: string, log: { warn: (obj: unknown, msg: string) => void }) {
  const t = getTransporter();
  if (!t) {
    log.warn({ subject, text }, "alerte déclenchée mais SMTP non configuré (SMTP_HOST/ALERT_EMAIL_TO) — email non envoyé");
    return;
  }
  try {
    await t.sendMail({
      from: config.smtpFrom || config.smtpUser,
      to: config.alertEmailTo,
      subject: `[ContainerPanel] ${subject}`,
      text,
    });
  } catch (err) {
    log.warn(err, "échec de l'envoi de l'email d'alerte");
  }
}

// Ne notifie qu'au moment où un état franchit un seuil (ok -> alerte, et
// alerte -> ok pour la résolution) — jamais à chaque tick tant que l'état
// ne change pas, pour éviter le spam.
const activeAlerts = new Set<string>();

export async function evaluateThreshold(
  key: string,
  label: string,
  value: number,
  threshold: number,
  log: { warn: (obj: unknown, msg: string) => void },
): Promise<void> {
  const isAlerting = value >= threshold;
  const wasAlerting = activeAlerts.has(key);

  if (isAlerting && !wasAlerting) {
    activeAlerts.add(key);
    const message = `${label} est à ${value.toFixed(1)}% (seuil : ${threshold}%).`;
    logEvent("warning", `${label} au-dessus du seuil`, message);
    await sendAlertEmail(`${label} au-dessus du seuil`, message, log);
  } else if (!isAlerting && wasAlerting) {
    activeAlerts.delete(key);
    const message = `${label} est repassé sous ${threshold}% (${value.toFixed(1)}%).`;
    logEvent("info", `${label} revenu à la normale`, message);
    await sendAlertEmail(`${label} revenu à la normale`, message, log);
  }
}

export async function notifyServiceDown(
  projectName: string,
  serviceName: string,
  log: { warn: (obj: unknown, msg: string) => void },
): Promise<void> {
  const key = `service-down:${projectName}:${serviceName}`;
  if (activeAlerts.has(key)) return;
  activeAlerts.add(key);
  const title = `Service arrêté : ${projectName}/${serviceName}`;
  const message = `Le service "${serviceName}" du projet "${projectName}" s'est arrêté de façon inattendue.`;
  logEvent("critical", title, message);
  await sendAlertEmail(title, message, log);
}

export function clearServiceDownAlert(projectName: string, serviceName: string): void {
  const key = `service-down:${projectName}:${serviceName}`;
  if (!activeAlerts.has(key)) return;
  activeAlerts.delete(key);
  logEvent("info", `Service revenu : ${projectName}/${serviceName}`, `Le service "${serviceName}" est de nouveau actif.`);
}

// Comme notifyServiceDown : une alerte au passage en unhealthy, un évènement au
// retour, rien entre les deux.
export async function notifyServiceHealth(
  projectName: string,
  serviceName: string,
  healthy: boolean,
  log: { warn: (obj: unknown, msg: string) => void },
): Promise<void> {
  const key = `service-unhealthy:${projectName}:${serviceName}`;
  if (healthy) {
    if (activeAlerts.delete(key)) {
      logEvent("info", `Service de nouveau sain : ${projectName}/${serviceName}`, `Le healthcheck de "${serviceName}" réussit de nouveau.`);
    }
    return;
  }
  if (activeAlerts.has(key)) return;
  activeAlerts.add(key);
  const title = `Service défaillant : ${projectName}/${serviceName}`;
  const message = `Le conteneur du service "${serviceName}" (projet "${projectName}") tourne, mais son healthcheck échoue.`;
  logEvent("critical", title, message);
  await sendAlertEmail(title, message, log);
}

export async function notifyBackupProblem(
  level: "warning" | "critical",
  title: string,
  message: string,
  log: { warn: (obj: unknown, msg: string) => void },
): Promise<void> {
  logEvent(level, title, message);
  await sendAlertEmail(title, message, log);
}
