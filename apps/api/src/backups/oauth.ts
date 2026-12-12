import { randomBytes } from "node:crypto";
import { CLOUD_PROVIDERS, CLOUD_REDIRECT_PATH, type CloudProvider, type StartCloudDestinationInput } from "@containerpanel/shared";

// Connexion à Google Drive ou Dropbox (OAuth 2, « authorization code »). Le panel
// n'a pas d'application à lui : chaque utilisateur crée la sienne. L'identifiant
// partagé de rclone est bridé par Google, et celui de Dropbox ouvrirait tout le compte.

const ENDPOINTS: Record<CloudProvider, { authorize: string; token: string; params: Record<string, string> }> = {
  drive: {
    authorize: "https://accounts.google.com/o/oauth2/v2/auth",
    token: "https://oauth2.googleapis.com/token",
    // drive.file : seulement les fichiers créés par cette application. `consent` :
    // sans lui, Google ne redonne pas de refresh_token à une seconde connexion.
    params: { scope: "https://www.googleapis.com/auth/drive.file", access_type: "offline", prompt: "consent" },
  },
  dropbox: {
    authorize: "https://www.dropbox.com/oauth2/authorize",
    token: "https://api.dropboxapi.com/oauth2/token",
    params: { token_access_type: "offline" },
  },
};

type Target = { input: StartCloudDestinationInput } | { destinationId: string };
export type Pending = { provider: CloudProvider; clientId: string; clientSecret: string; redirectUri: string; target: Target };

export class OAuthError extends Error {}

// En mémoire : une connexion abandonnée ou un redémarrage, et il suffit de recommencer.
const LIFETIME_MS = 15 * 60_000;
const pending = new Map<string, Pending & { expiresAt: number }>();

export function startAuthorization(origin: string, request: Omit<Pending, "redirectUri">): string {
  for (const [state, { expiresAt }] of pending) if (expiresAt < Date.now()) pending.delete(state);
  const state = randomBytes(24).toString("base64url");
  const redirectUri = origin + CLOUD_REDIRECT_PATH;
  pending.set(state, { ...request, redirectUri, expiresAt: Date.now() + LIFETIME_MS });
  const { authorize, params } = ENDPOINTS[request.provider];
  return `${authorize}?${new URLSearchParams({ response_type: "code", client_id: request.clientId, redirect_uri: redirectUri, state, ...params })}`;
}

// `state` ne sert qu'une fois : il prouve que la demande est partie de ce panel.
export async function finishAuthorization(state: string, code: string): Promise<{ request: Pending; refreshToken: string }> {
  const request = pending.get(state);
  pending.delete(state);
  if (!request || request.expiresAt < Date.now()) throw new OAuthError("Cette connexion a expiré : recommencez l'ajout de la destination.");

  const { label } = CLOUD_PROVIDERS[request.provider];
  let response: Response;
  try {
    response = await fetch(ENDPOINTS[request.provider].token, {
      method: "POST",
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code,
        client_id: request.clientId,
        client_secret: request.clientSecret,
        redirect_uri: request.redirectUri,
      }),
      signal: AbortSignal.timeout(20_000),
    });
  } catch {
    throw new OAuthError(`${label} ne répond pas. Réessayez dans un instant.`);
  }
  const body = (await response.json().catch(() => ({}))) as { refresh_token?: string; error?: string; error_description?: string };
  if (!response.ok) throw new OAuthError(`${label} a refusé la connexion : ${[body.error, body.error_description].filter(Boolean).join(", ") || response.status}`.slice(0, 300));
  if (!body.refresh_token) throw new OAuthError(`${label} n'a pas donné d'accès durable : recommencez la connexion.`);
  return { request, refreshToken: body.refresh_token };
}
