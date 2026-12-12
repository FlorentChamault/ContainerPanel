import type { StorageReport } from "@containerpanel/shared";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { migrate } from "../src/db/migrate.js";
import { dockerError } from "../src/projects/compose.js";
import { nextLevel } from "../src/storage/alerts.js";
import { CleanupError, automaticSelection, cleanAutomatically, cleanStorage, cleanupState } from "../src/storage/clean.js";
import { parseSize, storageReport } from "../src/storage/report.js";
import { lastDue } from "../src/storage/schedule.js";
import { saveStorageSettings, storageSettings } from "../src/storage/settings.js";

// Un Docker joué d'avance : aucune suppression réelle possible pendant les tests.
const id = (c: string) => `sha256:${c.repeat(64)}`;
const calls: string[][] = [];
// Pour regarder l'état au milieu d'une commande.
let during: ((args: string[]) => Promise<void>) | null = null;
const image = (c: string) => ({ ID: id(c), Size: "1GB", UniqueSize: "100MB" });
// Étiquettes : Docker n'en donne qu'une par image dans `system df`.
const TAGS: Record<string, string[]> = { [id("a")]: ["app:v1", "app:latest"], [id("b")]: [], [id("c")]: ["utilisee:1"] };

function docker(args: string[]): string {
  const command = args.join(" ");
  if (command.startsWith("system df -v")) {
    return JSON.stringify({
      Images: [image("a"), image("b"), image("c")],
      Containers: [{ ID: "d".repeat(64), Size: "5MB" }],
      Volumes: [
        { Name: "orphelin", Size: "2GB" },
        { Name: "monte", Size: "1GB" },
        { Name: "containerpanel_restic_cache", Size: "1GB" },
      ],
      BuildCache: [
        { Size: "3GB", InUse: "false", Shared: "false" },
        { Size: "1GB", InUse: "false", Shared: "true" },
        { Size: "1GB", InUse: "true", Shared: "false" },
      ],
    });
  }
  if (command.startsWith("system df")) return '{"Type":"Images","Size":"2.5GB"}\n{"Type":"Build Cache","Size":"5GB"}\n';
  if (command.startsWith("ps -aq")) return "c1\nc2\n";
  if (command.startsWith("inspect")) {
    const container = (name: string, imageId: string, running: boolean, volume?: string) =>
      JSON.stringify({
        id: (running ? "e" : "d").repeat(64),
        name: `/${name}`,
        imageId,
        image: name,
        running,
        createdAt: "2026-01-01T00:00:00Z",
        labels: null,
        mounts: volume ? [{ Type: "volume", Name: volume }] : [],
      });
    return `${container("actif", id("c"), true, "monte")}\n${container("ancien", id("c"), false)}\n`;
  }
  if (command.startsWith("image inspect --format {{json .RepoTags}}")) {
    return args.slice(4).map((i) => `${JSON.stringify(TAGS[i])}|"2026-01-01T00:00:00Z"|"0001-01-01T00:00:00Z"|${i}\n`).join("");
  }
  if (command.startsWith("volume ls")) return "orphelin\tboutique\nmonte\t\n";
  return "";
}

vi.mock("../src/projects/compose.js", async (original) => ({
  ...(await original<typeof import("../src/projects/compose.js")>()),
  execDocker: async (args: string[]) => {
    calls.push(args);
    await during?.(args);
    return { stdout: docker(args), stderr: "" };
  },
}));

const removals = () => calls.map((c) => c.join(" ")).filter((c) => /\b(rm|prune)\b/.test(c));
const nothing = { danglingImages: false, buildCacheDays: null, images: [], containers: [], volumes: [] };

beforeAll(() => migrate({ info: () => {} }));
beforeEach(() => {
  calls.splice(0);
  during = null;
});

it("garde la ligne utile d'un échec de docker", () => {
  const stderr = 'Unable to find image\n4bcb: Pulling fs layer\ndocker: failed to copy: Get "https://cdn.example.com/blob?Signature=abc": timeout\n\nRun \'docker run --help\'';
  expect(dockerError({ stderr })).toBe("docker: failed to copy: Get … timeout");
  expect(dockerError({ stderr: "Error response from daemon: conflict\n" })).toBe("Error response from daemon: conflict");
});

it("lit les tailles de Docker", () => {
  expect(parseSize("1.5GB")).toBe(1.5e9);
  expect(parseSize("12.3kB (virtual 4GB)")).toBe(12300);
  expect(parseSize("0B")).toBe(0);
  expect(parseSize("N/A")).toBe(0);
});

describe("état des lieux", () => {
  it("ne propose que ce dont rien ne se sert", async () => {
    const report = await storageReport();
    expect(report.images.filter((i) => i.usedBy === null).map((i) => i.names)).toEqual([["app:v1", "app:latest"], []]);
    expect(report.containers.map((c) => c.name)).toEqual(["ancien"]);
    expect(report.volumes).toEqual([{ name: "orphelin", anonymous: false, composeProject: "boutique", sizeBytes: 2e9 }]);
    expect(report.buildCacheReclaimable).toBe(3e9);
    expect(report.blocked).toBeNull();
  });
});

describe("nettoyage", () => {
  it("ne supprime que ce qui a été choisi, sans jamais forcer", async () => {
    const run = await cleanStorage({ ...nothing, images: [id("a")], volumes: ["orphelin"] });
    expect(removals()).toEqual(["image rm app:v1 app:latest", "volume rm orphelin"]);
    expect(run).toMatchObject({ trigger: "manual", removed: 2, errors: [] });
    expect((await storageReport()).lastCleanup).toEqual(run);
  });

  it("refuse tout si un élément sert encore", async () => {
    for (const input of [{ images: [id("a"), id("c")] }, { volumes: ["orphelin", "monte"] }, { containers: ["e".repeat(64)] }]) {
      await expect(cleanStorage({ ...nothing, ...input })).rejects.toThrow(CleanupError);
    }
    expect(removals()).toEqual([]);
  });

  it("limite le cache à l'âge demandé", async () => {
    await cleanStorage({ ...nothing, danglingImages: true, buildCacheDays: 14 });
    expect(removals()).toEqual([`image rm ${id("b")}`, "builder prune -a -f --filter until=336h"]);
  });
});

describe("avancement", () => {
  it("se suit pas à pas, et interdit un second nettoyage en parallèle", async () => {
    const steps: unknown[] = [];
    during = async (args) => {
      const checking = args.join(" ").startsWith("system df -v");
      // L'état demande lui-même à Docker où sont ses données.
      if (!checking && args[1] !== "rm") return;
      const { current } = await cleanupState();
      if (checking) return void expect(current).toMatchObject({ step: "Vérification de ce qui est utilisé", total: 0 });
      steps.push([current?.step, current?.done, current?.total]);
      await expect(cleanStorage({ ...nothing, danglingImages: true })).rejects.toThrow("Un nettoyage est déjà en cours.");
      expect(await cleanAutomatically("alert")).toBeNull();
    };
    const run = await cleanStorage({ ...nothing, images: [id("a")], volumes: ["orphelin"] });
    expect(steps).toEqual([
      ["Image app:v1", 0, 2],
      ["Volume orphelin", 1, 2],
    ]);
    expect(removals()).toHaveLength(2);
    expect(await cleanupState()).toEqual({ current: null, last: run, error: null });
  });

  it("explique un refus, puis se débloque", async () => {
    await expect(cleanStorage({ ...nothing, volumes: ["monte"] })).rejects.toThrow(CleanupError);
    expect(await cleanupState()).toMatchObject({ current: null, error: expect.stringMatching(/Toujours utilisé/) });
    await cleanStorage({ ...nothing, danglingImages: true });
    expect((await cleanupState()).error).toBeNull();
  });
});

describe("nettoyage automatique", () => {
  const settings = { warningPercent: 80, criticalPercent: 90, autoClean: true, keepDays: 14, unusedImages: true };
  const now = Date.parse("2026-12-12T00:00:00Z");
  const img = (c: string, createdAt: string, names: string[], usedBy: string | null = null) => ({ id: id(c), names, uniqueBytes: 1, totalBytes: 1, createdAt, usedBy });
  const report = {
    images: [
      img("a", "2026-01-01T00:00:00Z", ["vieille:1"]),
      img("b", "2026-12-10T00:00:00Z", ["recente:1"]),
      img("c", "2026-01-01T00:00:00Z", ["utilisee:1"], "projet"),
      img("d", "2026-01-01T00:00:00Z", []),
    ],
    containers: [{ id: "x" }],
    volumes: [{ name: "orphelin" }],
    blocked: null,
  } as unknown as StorageReport;

  it("ne touche jamais à un volume, un conteneur ou une image récente", () => {
    expect(automaticSelection(report, settings, now)).toEqual({ danglingImages: true, buildCacheDays: 14, images: [id("a")], containers: [], volumes: [] });
  });

  it("garde les images nommées si c'est le réglage, ou si un projet est illisible", () => {
    expect(automaticSelection(report, { ...settings, unusedImages: false }, now).images).toEqual([]);
    expect(automaticSelection({ ...report, blocked: "illisible" }, settings, now).images).toEqual([]);
  });

  it("passe chaque nuit à 4 h 30", () => {
    expect(lastDue(new Date(2026, 11, 12, 4, 29))).toEqual(new Date(2026, 11, 11, 4, 30));
    expect(lastDue(new Date(2026, 11, 12, 4, 30))).toEqual(new Date(2026, 11, 12, 4, 30));
  });
});

describe("alertes disque", () => {
  const limits = { warningPercent: 80, criticalPercent: 90 };
  it("monte dès le seuil, redescend avec une marge", () => {
    expect(nextLevel(0, 79.9, limits)).toBe(0);
    expect(nextLevel(0, 80, limits)).toBe(1);
    expect(nextLevel(0, 95, limits)).toBe(2);
    expect(nextLevel(1, 78.5, limits)).toBe(1);
    expect(nextLevel(1, 77.9, limits)).toBe(0);
    expect(nextLevel(2, 89, limits)).toBe(2);
    expect(nextLevel(2, 85, limits)).toBe(1);
  });

  it("garde les réglages enregistrés", () => {
    expect(storageSettings().autoClean).toBe(false);
    const settings = { warningPercent: 70, criticalPercent: 85, autoClean: true, keepDays: 7, unusedImages: true };
    saveStorageSettings(settings);
    expect(storageSettings()).toEqual(settings);
  });
});
