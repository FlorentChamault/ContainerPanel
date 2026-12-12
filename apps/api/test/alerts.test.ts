import { beforeEach, expect, it, vi } from "vitest";
import { db } from "../src/db/client.js";
import { migrate } from "../src/db/migrate.js";
import { events } from "../src/db/schema.js";
import { evaluateThreshold } from "../src/metrics/alerts.js";

vi.mock("../src/notifications/channels.js", () => ({ notifyChannels: vi.fn() }));
migrate({ info: () => {} });
beforeEach(() => {
  db.delete(events).run();
});

async function feed(key: string, values: number[]): Promise<string[]> {
  for (const value of values) await evaluateThreshold(key, "Charge CPU", value, 90, { warn: () => {} });
  return db.select().from(events).all().map((e) => e.level);
}

it("ignore un pic passager", async () => {
  expect(await feed("pic", [10, 95, 99, 20, 95, 95, 95, 95, 10])).toEqual([]);
});

it("alerte une fois quand le dépassement dure, puis signale le retour", async () => {
  expect(await feed("long", Array(20).fill(95))).toEqual(["warning"]);
  // Un creux passager ne compte pas comme un retour à la normale.
  expect(await feed("long", [10, 95, 10, 10, 10, 10, 10, 10])).toEqual(["warning", "info"]);
});
