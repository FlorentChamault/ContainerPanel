import { randomUUID } from "node:crypto";
import os from "node:os";
import { join } from "node:path";
import type {
  CreateNotificationChannelInput,
  EventLevel,
  NotificationChannel,
  NotificationOverview,
  UpdateNotificationChannelInput,
} from "@containerpanel/shared";
import { config } from "../config.js";
import { readSecretFile, writeSecretFile } from "../secretFile.js";
import { type Notification, describeTarget } from "./messages.js";
import { send } from "./send.js";

const FILE = join(config.secretsDir, "notifications.json");

type StoredChannel = CreateNotificationChannelInput & { id: string; enabled: boolean };

const SEVERITY: Record<EventLevel, number> = { info: 0, warning: 1, critical: 2 };

const lastDelivery = new Map<string, { at: string; error: string | null }>();

const readChannels = () => readSecretFile<StoredChannel[]>(FILE) ?? [];

export function notificationOverview(): NotificationOverview {
  return {
    channels: readChannels().map(
      (c): NotificationChannel => ({
        id: c.id,
        type: c.type,
        name: c.name,
        enabled: c.enabled,
        minLevel: c.minLevel,
        target: describeTarget(c),
        lastDelivery: lastDelivery.get(c.id) ?? null,
      }),
    ),
    emailTo: config.smtpHost && config.alertEmailTo ? config.alertEmailTo : null,
  };
}

async function deliver(channel: StoredChannel, notification: Notification, retry: boolean): Promise<void> {
  try {
    await send(channel, notification, { retry });
    lastDelivery.set(channel.id, { at: new Date().toISOString(), error: null });
  } catch (err) {
    lastDelivery.set(channel.id, { at: new Date().toISOString(), error: (err as Error).message });
    throw err;
  }
}

const testNotification = (name: string): Notification => ({
  level: "info",
  title: "Notifications actives",
  message: `Le canal « ${name} » est bien relié à ContainerPanel.`,
  host: os.hostname(),
});

// Envoie un message de test avant d'enregistrer : un canal mal réglé ne se
// verrait sinon que le jour de la panne.
export async function addChannel(input: CreateNotificationChannelInput): Promise<void> {
  const channel: StoredChannel = { ...input, id: randomUUID(), enabled: true };
  await deliver(channel, testNotification(channel.name), false);
  writeSecretFile(FILE, [...readChannels(), channel]);
}

function findChannel(id: string): StoredChannel | undefined {
  return readChannels().find((c) => c.id === id);
}

export async function testChannel(id: string): Promise<boolean> {
  const channel = findChannel(id);
  if (!channel) return false;
  await deliver(channel, testNotification(channel.name), false);
  return true;
}

export function updateChannel(id: string, change: UpdateNotificationChannelInput): string | null {
  const channels = readChannels();
  const channel = channels.find((c) => c.id === id);
  if (!channel) return null;
  if (change.enabled !== undefined) channel.enabled = change.enabled;
  if (change.minLevel !== undefined) channel.minLevel = change.minLevel;
  writeSecretFile(FILE, channels);
  return channel.name;
}

export function removeChannel(id: string): string | null {
  const channel = findChannel(id);
  if (!channel) return null;
  writeSecretFile(
    FILE,
    readChannels().filter((c) => c.id !== id),
  );
  lastDelivery.delete(id);
  return channel.name;
}

// En arrière-plan : prévenir ne doit jamais ralentir ni faire échouer ce qui a
// déclenché l'alerte. L'échec reste visible dans Admin Area > Notifications.
export function notifyChannels(level: EventLevel, title: string, message: string): void {
  let channels: StoredChannel[];
  try {
    channels = readChannels();
  } catch (err) {
    console.error("réglages des notifications illisibles :", (err as Error).message);
    return;
  }
  for (const channel of channels) {
    if (!channel.enabled || SEVERITY[level] < SEVERITY[channel.minLevel]) continue;
    deliver(channel, { level, title, message, host: os.hostname() }, true).catch((err: Error) =>
      console.error(`notification non envoyée sur « ${channel.name} » :`, err.message),
    );
  }
}
