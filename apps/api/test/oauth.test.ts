import { afterEach, expect, it, vi } from "vitest";
import { finishAuthorization, startAuthorization } from "../src/backups/oauth.js";

const request = { provider: "drive" as const, clientId: "mon-id", clientSecret: "mon-secret", target: { destinationId: "d1" } };
const start = () => new URL(startAuthorization("https://panel.example.com", request));
const answer = (status: number, body: object) => {
  const mock = vi.fn(async (_url: string, _init: RequestInit) => new Response(JSON.stringify(body), { status }));
  vi.stubGlobal("fetch", mock);
  return mock;
};
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it("envoie chez Google avec un accès limité et durable, sans le secret", () => {
  const url = start();
  expect(url.origin).toBe("https://accounts.google.com");
  expect(Object.fromEntries(url.searchParams)).toMatchObject({
    client_id: "mon-id",
    redirect_uri: "https://panel.example.com/admin/backups",
    scope: "https://www.googleapis.com/auth/drive.file",
    access_type: "offline",
  });
  expect(url.href).not.toContain("mon-secret");
});

it("échange le code une seule fois", async () => {
  const fetch = answer(200, { refresh_token: "durable" });
  const state = start().searchParams.get("state")!;
  expect(await finishAuthorization(state, "code")).toMatchObject({ refreshToken: "durable", request: { target: { destinationId: "d1" } } });
  expect(String(fetch.mock.calls[0][1].body)).toContain("client_secret=mon-secret");
  await expect(finishAuthorization(state, "code")).rejects.toThrow(/expiré/);
  expect(fetch).toHaveBeenCalledTimes(1);
});

it("refuse un état inconnu ou trop vieux, sans appeler Google", async () => {
  const fetch = answer(200, { refresh_token: "durable" });
  await expect(finishAuthorization("invente", "code")).rejects.toThrow(/expiré/);
  vi.useFakeTimers();
  const state = start().searchParams.get("state")!;
  vi.advanceTimersByTime(16 * 60_000);
  await expect(finishAuthorization(state, "code")).rejects.toThrow(/expiré/);
  expect(fetch).not.toHaveBeenCalled();
});

it("explique un refus du fournisseur, sans montrer le secret", async () => {
  answer(400, { error: "invalid_client", error_description: "Unauthorized" });
  const failure = await finishAuthorization(start().searchParams.get("state")!, "code").catch((err: Error) => err.message);
  expect(failure).toBe("Google Drive a refusé la connexion : invalid_client, Unauthorized");
  answer(200, { access_token: "court" });
  await expect(finishAuthorization(start().searchParams.get("state")!, "code")).rejects.toThrow(/accès durable/);
});
