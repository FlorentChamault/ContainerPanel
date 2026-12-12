import { setTimeout as sleep } from "node:timers/promises";
import { type ChannelTarget, type Notification, buildRequest } from "./messages.js";

const TIMEOUT_MS = 10_000;
const RETRY_DELAYS_MS = [2_000, 15_000];
const MAX_RETRY_AFTER_MS = 60_000;

class DeliveryError extends Error {
  constructor(
    message: string,
    // null = inutile de réessayer (mauvaise adresse, jeton révoqué…).
    readonly retryAfterMs: number | null,
  ) {
    super(message);
  }
}

// Les messages d'erreur sont affichés et journalisés : jamais l'URL, qui contient
// le secret du webhook ou le jeton du bot.
async function attempt(target: ChannelTarget, notification: Notification): Promise<void> {
  const { url, headers, body } = buildRequest(target, notification);
  let response: Response;
  try {
    response = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...headers },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(TIMEOUT_MS),
      // Suivie, une redirection 301/302 transformerait le POST en GET et
      // passerait pour un envoi réussi.
      redirect: "manual",
    });
  } catch (err) {
    const { name, cause } = err as Error & { cause?: { code?: string } };
    throw new DeliveryError(name === "TimeoutError" ? "Pas de réponse en 10 secondes." : `Service injoignable (${cause?.code ?? "réseau"}).`, 0);
  }
  if (response.ok) {
    await response.body?.cancel();
    return;
  }
  if (response.status >= 300 && response.status < 400) throw new DeliveryError("L'adresse redirige ailleurs : utilisez l'adresse finale.", null);

  const text = (await response.text().catch(() => "")).slice(0, 2000);
  let reason = text;
  try {
    // Telegram : description ; Discord : message ; ntfy : error.
    const json = JSON.parse(text) as Record<string, unknown>;
    reason = String(json.description ?? json.message ?? json.error ?? "");
  } catch {
    // Slack répond en texte brut.
  }
  const retryable = response.status === 429 || response.status >= 500;
  const retryAfter = Number(response.headers.get("retry-after"));
  throw new DeliveryError(
    `Refusé (HTTP ${response.status})${reason && !reason.trimStart().startsWith("<") ? ` : ${reason.slice(0, 200)}` : "."}`,
    retryable ? (Number.isFinite(retryAfter) ? retryAfter * 1000 : 0) : null,
  );
}

export async function send(target: ChannelTarget, notification: Notification, { retry = true, delays = RETRY_DELAYS_MS } = {}): Promise<void> {
  for (let i = 0; ; i++) {
    try {
      return await attempt(target, notification);
    } catch (err) {
      const after = err instanceof DeliveryError ? err.retryAfterMs : null;
      if (!retry || after === null || i >= delays.length || after > MAX_RETRY_AFTER_MS) throw err;
      await sleep(Math.max(delays[i], after));
    }
  }
}
