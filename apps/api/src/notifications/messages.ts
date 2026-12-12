import type { CreateNotificationChannelInput, EventLevel } from "@containerpanel/shared";

export interface Notification {
  level: EventLevel;
  title: string;
  message: string;
  // Nom du serveur : plusieurs panels peuvent écrire au même endroit.
  host: string;
}

// Réglages propres à chaque service, sans les champs communs.
type WithoutCommon<T> = T extends unknown ? Omit<T, "name" | "minLevel"> : never;
export type ChannelTarget = WithoutCommon<CreateNotificationChannelInput>;

interface OutgoingRequest {
  url: string;
  headers?: Record<string, string>;
  body: unknown;
}

const ICONS: Record<EventLevel, string> = { critical: "🔴", warning: "🟠", info: "🟢" };
const DISCORD_COLORS: Record<EventLevel, number> = { critical: 0xe5484d, warning: 0xf5a524, info: 0x30a46c };
// 1 à 5 ; 5 sonne même en mode silencieux.
const NTFY_PRIORITIES: Record<EventLevel, number> = { critical: 5, warning: 4, info: 3 };

const cut = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

export function buildRequest(target: ChannelTarget, n: Notification): OutgoingRequest {
  const title = `${ICONS[n.level]} ${n.title}`;
  const footer = `ContainerPanel · ${n.host}`;
  switch (target.type) {
    case "discord":
      return {
        url: target.url,
        body: {
          embeds: [{ title: cut(title, 256), description: cut(n.message, 4000), color: DISCORD_COLORS[n.level], footer: { text: footer } }],
          // Un message d'erreur contenant « @everyone » ne doit réveiller personne.
          allowed_mentions: { parse: [] },
        },
      };
    case "slack": {
      const escape = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
      return { url: target.url, body: { text: `*${escape(title)}*\n${escape(cut(n.message, 3000))}\n_${escape(footer)}_` } };
    }
    case "telegram":
      return {
        url: `https://api.telegram.org/bot${target.botToken}/sendMessage`,
        // Texte brut : rien à échapper, donc rien qui puisse être refusé.
        body: { chat_id: target.chatId, text: `${title}\n\n${cut(n.message, 3500)}\n\n${footer}`, link_preview_options: { is_disabled: true } },
      };
    case "ntfy": {
      // Publication en JSON à la racine du serveur : les en-têtes HTTP de
      // l'autre méthode ne supportent pas les accents.
      const slash = target.url.lastIndexOf("/");
      return {
        url: target.url.slice(0, slash + 1),
        headers: target.token ? { Authorization: `Bearer ${target.token}` } : undefined,
        body: { topic: target.url.slice(slash + 1), title: cut(title, 250), message: `${cut(n.message, 3500)}\n\n${footer}`, priority: NTFY_PRIORITIES[n.level] },
      };
    }
  }
}

// Ce que l'interface affiche pour reconnaître un canal, sans ce qui permet d'y écrire.
export function describeTarget(target: ChannelTarget): string {
  switch (target.type) {
    case "discord":
      return `webhook ${/webhooks\/(\d+)/.exec(target.url)?.[1] ?? ""}`;
    case "slack":
      return "hooks.slack.com";
    case "telegram":
      return `conversation ${target.chatId}`;
    case "ntfy": {
      // Sur un serveur public, connaître le nom du sujet suffit pour le lire.
      const slash = target.url.lastIndexOf("/");
      return `${target.url.slice(0, slash + 1)}${target.url.slice(slash + 1, slash + 4)}…`;
    }
  }
}
