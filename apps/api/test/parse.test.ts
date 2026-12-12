import { expect, it } from "vitest";
import { parseCpuPercent, parseMemUsageBytes, parseNetIOBytes } from "../src/metrics/parse.js";

it("lit la sortie de docker stats", () => {
  expect(parseCpuPercent("12.34%")).toBe(12.34);
  expect(parseCpuPercent("--")).toBe(0);
  expect(parseMemUsageBytes("5.5MiB / 23.5GiB")).toBe(5.5 * 1024 ** 2);
  expect(parseNetIOBytes("796B / 1.36kB")).toEqual({ rx: 796, tx: 1360 });
});
