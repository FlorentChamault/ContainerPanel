import { describe, expect, it } from "vitest";
import { Throttle, clientKey } from "../src/auth/throttle.js";

describe("Throttle", () => {
  it("bloque au nombre d'échecs voulu, puis relâche", () => {
    let now = 0;
    const throttle = new Throttle(3, 60_000, () => now);
    expect([throttle.fail("a"), throttle.fail("a")]).toEqual([false, false]);
    expect(throttle.retryAfter("a")).toBe(0);
    expect(throttle.fail("a")).toBe(true);
    expect(throttle.retryAfter("a")).toBe(60);
    expect(throttle.retryAfter("b")).toBe(0);
    now = 60_000;
    expect(throttle.retryAfter("a")).toBe(0);
    expect(throttle.fail("a")).toBe(false);
  });

  it("repart de zéro après une réussite", () => {
    const throttle = new Throttle(2, 60_000);
    throttle.fail("a");
    throttle.reset("a");
    expect(throttle.fail("a")).toBe(false);
  });
});

describe("clientKey", () => {
  it.each([
    ["203.0.113.7", "203.0.113.7"],
    ["::ffff:203.0.113.7", "203.0.113.7"],
    ["2001:db8:1:2:aaaa:bbbb:cccc:dddd", "2001:db8:1:2::/64"],
    ["2001:db8:1:2::1", "2001:db8:1:2::/64"],
    ["2001:db8::1", "2001:db8:0:0::/64"],
    ["::1", "0:0:0:0::/64"],
  ])("%s → %s", (ip, key) => expect(clientKey(ip)).toBe(key));
});
