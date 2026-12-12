import { describe, expect, it } from "vitest";
import type { BackupSettings } from "@containerpanel/shared";
import { lastDueBefore, nextDueAfter } from "../src/backups/schedule.js";

const settings = (change: Partial<BackupSettings>): BackupSettings => ({
  enabled: true, frequency: "daily", hour: 3, minute: 30, weekday: 0, includePanel: true,
  keepLast: 1, keepDaily: 0, keepWeekly: 0, keepMonthly: 0, ...change,
});
// Mercredi 11 mars 2026, 12 h, heure locale.
const NOON = new Date(2026, 2, 11, 12, 0);

describe("échéances des sauvegardes", () => {
  it.each([
    ["daily", {}, new Date(2026, 2, 11, 3, 30), new Date(2026, 2, 12, 3, 30)],
    ["weekly", { weekday: 0 }, new Date(2026, 2, 8, 3, 30), new Date(2026, 2, 15, 3, 30)],
    ["every6h", {}, new Date(2026, 2, 11, 9, 30), new Date(2026, 2, 11, 15, 30)],
    ["every12h", { hour: 20 }, new Date(2026, 2, 11, 8, 30), new Date(2026, 2, 11, 20, 30)],
  ] as const)("%s", (frequency, change, last, next) => {
    expect(lastDueBefore(NOON, settings({ frequency, ...change }))).toEqual(last);
    expect(nextDueAfter(NOON, settings({ frequency, ...change }))).toEqual(next);
  });

  it("l'instant exact compte comme passé, une seule fois", () => {
    const due = new Date(2026, 2, 11, 3, 30);
    expect(lastDueBefore(due, settings({}))).toEqual(due);
    expect(nextDueAfter(due, settings({}))).toEqual(new Date(2026, 2, 12, 3, 30));
  });
});
