import { statSync } from "node:fs";
import { type IncomingHttpHeaders, type Server, createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { config } from "../src/config.js";
import { addChannel, notificationOverview, notifyChannels, updateChannel } from "../src/notifications/channels.js";
import { type ChannelTarget, type Notification, buildRequest, describeTarget } from "../src/notifications/messages.js";
import { send } from "../src/notifications/send.js";

const notification: Notification = { level: "critical", title: "Service arrêté", message: "a < b & @everyone", host: "srv1" };
const TOKEN = `123:${"S".repeat(35)}`;

describe("messages", () => {
  it("Discord : ne mentionne personne", () => {
    const { body } = buildRequest({ type: "discord", url: "https://discord.com/api/webhooks/1/x" }, notification);
    expect(body).toMatchObject({ allowed_mentions: { parse: [] }, embeds: [{ description: "a < b & @everyone" }] });
  });

  it("Slack : échappe les caractères réservés", () => {
    const { body } = buildRequest({ type: "slack", url: "https://hooks.slack.com/services/x" }, notification);
    expect((body as { text: string }).text).toContain("a &lt; b &amp; @everyone");
  });

  it("ntfy : sépare le serveur du sujet", () => {
    const request = buildRequest({ type: "ntfy", url: "https://hote.fr/ntfy/alertes", token: "tk_1" }, notification);
    expect(request.url).toBe("https://hote.fr/ntfy/");
    expect(request.headers).toEqual({ Authorization: "Bearer tk_1" });
    expect(request.body).toMatchObject({ topic: "alertes", priority: 5 });
  });

  it("respecte les limites de longueur des services", () => {
    const long = { ...notification, title: "t".repeat(5000), message: "m".repeat(9000) };
    const text = (target: ChannelTarget) => buildRequest(target, long).body as { text: string; embeds: { title: string; description: string }[] };
    expect(text({ type: "discord", url: "x" }).embeds[0].title.length).toBeLessThanOrEqual(256);
    expect(text({ type: "discord", url: "x" }).embeds[0].description.length).toBeLessThanOrEqual(4096);
  });

  it("la description publique ne contient aucun secret", () => {
    expect(describeTarget({ type: "discord", url: "https://discord.com/api/webhooks/42/SECRET" })).toBe("webhook 42");
    expect(describeTarget({ type: "slack", url: "https://hooks.slack.com/services/T/B/SECRET" })).not.toContain("SECRET");
    expect(describeTarget({ type: "telegram", botToken: TOKEN, chatId: "-1" })).not.toContain("SSS");
    expect(describeTarget({ type: "ntfy", url: "https://ntfy.sh/monSECRET" })).toBe("https://ntfy.sh/mon…");
  });
});

describe("envoi", () => {
  let server: Server;
  let url: string;
  let replies: { status: number; body?: string; headers?: Record<string, string> }[];
  let received: { method: string; headers: IncomingHttpHeaders; body: Record<string, unknown> }[];

  beforeAll(async () => {
    server = createServer((req, res) => {
      let raw = "";
      req.on("data", (chunk) => (raw += chunk));
      req.on("end", () => {
        received.push({ method: req.method!, headers: req.headers, body: raw ? JSON.parse(raw) : {} });
        const reply = replies.shift() ?? { status: 200 };
        res.writeHead(reply.status, reply.headers).end(reply.body);
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/secret-topic`;
  });
  afterAll(() => server.close());
  beforeEach(() => {
    replies = [];
    received = [];
  });
  const target = () => ({ type: "ntfy", url }) as const;

  it("réessaie après une erreur passagère", async () => {
    replies = [{ status: 503 }, { status: 429, headers: { "retry-after": "0" } }];
    await send(target(), notification, { delays: [1, 1] });
    expect(received).toHaveLength(3);
    expect(received[0].body).toMatchObject({ topic: "secret-topic", title: "🔴 Service arrêté" });
  });

  it("n'insiste pas quand le service refuse, et dit pourquoi", async () => {
    replies = [{ status: 403, body: JSON.stringify({ error: "forbidden" }) }];
    await expect(send(target(), notification, { delays: [1, 1] })).rejects.toThrow("Refusé (HTTP 403) : forbidden");
    expect(received).toHaveLength(1);
  });

  it("ne prend pas une redirection pour une réussite", async () => {
    replies = [{ status: 301, headers: { location: "/ailleurs" } }];
    await expect(send(target(), notification, { retry: false })).rejects.toThrow(/redirige/);
    expect(received).toHaveLength(1);
  });

  it("un serveur injoignable ne fait pas fuiter l'adresse", async () => {
    const error = await send({ type: "ntfy", url: "http://127.0.0.1:1/secret-topic" }, notification, { retry: false }).catch((e: Error) => e);
    expect((error as Error).message).toMatch(/injoignable/);
    expect((error as Error).message).not.toContain("secret-topic");
  });

  it("n'enregistre un canal que si le message de test passe, dans un fichier privé", async () => {
    const input = { type: "ntfy", name: "Téléphone", minLevel: "warning", url } as const;
    replies = [{ status: 500 }];
    await expect(addChannel(input)).rejects.toThrow();
    expect(notificationOverview().channels).toEqual([]);

    await addChannel(input);
    const { channels } = notificationOverview();
    expect(channels).toMatchObject([{ name: "Téléphone", enabled: true, lastDelivery: { error: null } }]);
    expect(JSON.stringify(channels)).not.toContain("secret-topic");
    expect(statSync(join(config.secretsDir, "notifications.json")).mode & 0o777).toBe(0o600);
    expect(statSync(config.secretsDir).mode & 0o777).toBe(0o700);
  });

  it("filtre par niveau et respecte la pause", async () => {
    notifyChannels("info", "ignoré", "");
    notifyChannels("critical", "envoyé", "");
    await vi.waitFor(() => expect(received).toHaveLength(1));
    expect(received[0].body.title).toContain("envoyé");
    updateChannel(notificationOverview().channels[0].id, { enabled: false });
    notifyChannels("critical", "en pause", "");
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(received).toHaveLength(1);
  });
});
