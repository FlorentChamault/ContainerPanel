import { describe, expect, it } from "vitest";
import {
  backupSettingsSchema,
  createBackupDestinationSchema,
  createNotificationChannelSchema,
  createServiceSchema,
  restoreRequestSchema,
  wordpressWizardSchema,
} from "../src/index.js";

const ok = (schema: { safeParse: (v: unknown) => { success: boolean } }, value: unknown) => schema.safeParse(value).success;

describe("services", () => {
  it("refuse un nom inutilisable comme clé de service Compose", () => {
    for (const name of ["", "Web", "mon service", "a/b", "../x", "é", "a".repeat(33)]) {
      expect(ok(createServiceSchema, { name, type: "node" }), name).toBe(false);
    }
    expect(ok(createServiceSchema, { name: "web-1", type: "node" })).toBe(true);
  });

  it("accepte un port envoyé en texte par le formulaire, dans les bornes", () => {
    expect(createServiceSchema.parse({ name: "web", type: "node", appPort: "8080" }).appPort).toBe(8080);
    expect(ok(createServiceSchema, { name: "web", type: "node", appPort: 70000 })).toBe(false);
  });
});

describe("domaines", () => {
  const site = (domain: string) => ({ siteName: "Site", domain, adminUser: "admin", adminPassword: "motdepasse", adminEmail: "a@example.com" });
  it("refuse ce qui casserait le fichier Caddy", () => {
    for (const domain of ["exemple", "https://a.fr", "a.fr {", "a.fr\nb.fr", "-a.fr", "A.fr"]) {
      expect(ok(wordpressWizardSchema, site(domain)), domain).toBe(false);
    }
    expect(ok(wordpressWizardSchema, site("blog.mon-site.fr"))).toBe(true);
  });
});

describe("sauvegardes", () => {
  const settings = {
    enabled: true, frequency: "daily", hour: 3, minute: 0, weekday: 0, includePanel: true,
    keepLast: 0, keepDaily: 0, keepWeekly: 0, keepMonthly: 0,
  };
  it("refuse une rétention qui effacerait tout", () => {
    expect(ok(backupSettingsSchema, settings)).toBe(false);
    expect(ok(backupSettingsSchema, { ...settings, keepLast: 1 })).toBe(true);
  });

  it("refuse un dossier relatif ou contenant une virgule (option --mount de Docker)", () => {
    const local = (path: string) => ({ type: "local", name: "x", path });
    expect(ok(createBackupDestinationSchema, local("sauvegardes"))).toBe(false);
    expect(ok(createBackupDestinationSchema, local("/mnt/a,readonly"))).toBe(false);
    expect(ok(createBackupDestinationSchema, local("/mnt/a"))).toBe(true);
  });

  it("n'accepte qu'un identifiant de snapshot hexadécimal", () => {
    const request = { destinationId: "d", files: true, databases: [], volumes: [], safetyBackup: true };
    expect(ok(restoreRequestSchema, { ...request, snapshotId: "--target=/" })).toBe(false);
    expect(ok(restoreRequestSchema, { ...request, snapshotId: "0123abcd" })).toBe(true);
    expect(ok(restoreRequestSchema, { ...request, snapshotId: "0123abcd", files: false })).toBe(false);
  });
});

describe("canaux de notification", () => {
  const common = { name: "Alertes", minLevel: "warning" };
  const token = `123456789:${"A".repeat(35)}`;
  it.each([
    [{ type: "discord", url: "https://discord.com/api/webhooks/123/abc-DEF_1" }, true],
    [{ type: "discord", url: "https://discord.com.evil.fr/api/webhooks/123/abc" }, false],
    [{ type: "slack", url: "https://hooks.slack.com/services/T0/B0/xyz" }, true],
    [{ type: "slack", url: "http://hooks.slack.com/services/T0/B0/xyz" }, false],
    [{ type: "telegram", botToken: token, chatId: "-1001234567890" }, true],
    [{ type: "telegram", botToken: token, chatId: "@mon_canal" }, true],
    [{ type: "telegram", botToken: `${token}/../x`, chatId: "1" }, false],
    [{ type: "telegram", botToken: token, chatId: "Florent" }, false],
    [{ type: "ntfy", url: "https://ntfy.sh/mon-sujet" }, true],
    [{ type: "ntfy", url: "http://192.168.1.10:8080/ntfy/alertes" }, true],
    [{ type: "ntfy", url: "https://ntfy.sh" }, false],
    [{ type: "ntfy", url: "https://ntfy.sh/sujet?auth=x" }, false],
  ])("%j → %s", (channel, expected) => {
    expect(ok(createNotificationChannelSchema, { ...common, ...channel })).toBe(expected);
  });
});
