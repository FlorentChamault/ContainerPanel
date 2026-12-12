import type { EventLevel, NotificationChannelType } from "@containerpanel/shared";

export const CHANNEL_TYPES: Record<NotificationChannelType, string> = {
  discord: "Discord",
  slack: "Slack",
  telegram: "Telegram",
  ntfy: "ntfy",
};

// Niveau minimal envoyé.
export const LEVELS: Record<EventLevel, string> = {
  info: "Tout, y compris les retours à la normale",
  warning: "Avertissements et urgences",
  critical: "Urgences seulement",
};
