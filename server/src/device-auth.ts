// What a call to countdown-server's screens' API goes with, for kiosk-server's own callers (soloist.ts, lights.ts) and
// for the helpers that run as root (the updater's image-update-io.ts, kiosk-tailscale-join.ts). Once the screen has a
// client on an API (oauth-client.ts), a call there goes with one of that client's Pocket ID access tokens where the
// device secret went; with no client it goes with the secret, as every call did before.
// While countdown-server still takes a paired screen's secret, the secret is also what a call falls back to rather than
// fail: when Pocket ID gives no token (it refused the client, or could not be reached), and when the API answers 401 to
// a token and then to a new one. So one call sends at most three requests and asks for at most two tokens, and nothing
// here tries again by itself. A fallback is told to the caller in a line that holds no token and no secret.
import { bearerTokenFromFile, OAUTH_CLIENT_FILE, TokenError } from './oauth-client.ts';
import type { GetBearerToken, TokenFailure } from './oauth-client.ts';

/** Makes the request with `bearer` as its `Authorization: Bearer`, anew at every call: it is called once per try. */
type SendWithBearer = (bearer: string) => Promise<Response>;

/**
 * Sends a request to `api` as the screen whose device secret there is `secret`. `api` is the API's origin, exactly as
 * the clients are kept by, and `send` must send to that API alone: it is handed that API's token. Resolves with the
 * answer to go by, which is a 401 only when the secret got one; rejects when `send` does, and then tries no more.
 */
export type SendAsDevice = (api: string, secret: string, send: SendWithBearer) => Promise<Response>;

/**
 * Why a call went with the secret although the screen has a client: Pocket ID `refused` the client or was
 * `unreachable` (oauth-client.ts's TokenError); the API answered 401 to a token and to the new one after it
 * (`unauthorized`); or asking for a token `failed` in a way oauth-client.ts does not make, which is a fault here on the
 * Pi.
 */
export type FallbackReason = TokenFailure | 'unauthorized' | 'failed';

interface DeviceAuthOptions {
  /** The screen's tokens (oauth-client.ts). Without it every call goes with the secret. */
  getBearerToken?: GetBearerToken | undefined;
  /**
   * Hears why a call goes with the secret although the screen has a client, in a line that is safe to log. Each line
   * once, and again only after the reason changed or a call went through with a token, so that a Pi whose client is
   * refused says so once and not at every call.
   */
  onFallback?: ((line: string, reason: FallbackReason) => void) | undefined;
}

/** Lets go of an answer whose body nobody reads, so its connection is free again. */
async function discard(response: Response): Promise<void> {
  try {
    await response.body?.cancel();
  } catch {
    // Gone either way.
  }
}

/** How a caller sends its requests to countdown-server: see the top of this file. */
export function deviceAuth({ getBearerToken, onFallback }: DeviceAuthOptions = {}): SendAsDevice {
  let told: string | null = null;
  const fallBack = (reason: FallbackReason, what: string): void => {
    const line = `${what} Asking with the device secret.`;
    if (line === told) return;
    told = line;
    onFallback?.(line, reason);
  };

  /** A token for `api`, or null for a call that goes with the secret: there is no client, or no token could be had. */
  const bearerFor = async (api: string, shouldRefresh: boolean): Promise<string | null> => {
    if (!getBearerToken) return null;
    try {
      const bearer = await (shouldRefresh ? getBearerToken(api, { forceRefresh: true }) : getBearerToken(api));
      return bearer === '' ? null : bearer;
    } catch (error) {
      if (error instanceof TokenError) fallBack(error.reason, error.message);
      // Not a failure oauth-client.ts makes: its message could hold anything, so it is not passed on.
      else fallBack('failed', `No token for ${api}: asking for one failed.`);
      return null;
    }
  };

  return async (api, secret, send) => {
    const bearer = await bearerFor(api, false);
    if (bearer === null) return send(secret);
    const answer = await send(bearer);
    if (answer.status !== 401) {
      told = null;
      return answer;
    }
    await discard(answer);
    // The API did not take the token, which may be one from before the client was replaced: a new one, once.
    const newBearer = await bearerFor(api, true);
    if (newBearer === null) return send(secret);
    const newAnswer = await send(newBearer);
    if (newAnswer.status !== 401) {
      told = null;
      return newAnswer;
    }
    await discard(newAnswer);
    fallBack('unauthorized', `${api} answered 401 to a token and to a new one.`);
    return send(secret);
  };
}

interface FromFileOptions {
  /** Where kiosk-server keeps the clients (OAUTH_CLIENT_FILE on the Pi). */
  clientFile?: string;
  /** What asks Pocket ID for the tokens: `fetch` as it is when a token is asked for, unless given. */
  request?: typeof fetch | undefined;
  log: (line: string) => void;
  warn: (line: string) => void;
}

/**
 * deviceAuth for the helpers that run as root, without kiosk-server and its store: each token is the client kept in
 * `clientFile` exchanged anew (oauth-client.ts's bearerTokenFromFile), which is all a helper that makes a call or two a
 * run needs, and is a new token for the try after a 401 as well. A Pocket ID that could not be reached goes to `log`,
 * since a Pi that is offline is nothing to report; every other fallback goes to `warn`.
 */
export function deviceAuthFromFile({
  clientFile = OAUTH_CLIENT_FILE,
  request,
  log,
  warn
}: FromFileOptions): SendAsDevice {
  return deviceAuth({
    getBearerToken: api => bearerTokenFromFile(api, clientFile, request),
    onFallback: (line, reason) => {
      (reason === 'unreachable' ? log : warn)(line);
    }
  });
}
