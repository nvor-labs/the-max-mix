// The screen's OAuth client on each countdown-server API, and the access tokens it buys. Once someone owns the screen,
// countdown-server makes it a client in Pocket ID (countdown-api's createDeviceOAuthClient), whose secret is the
// screen's own. The app hands that client over (POST /oauth/client, routes/oauth.ts) and kiosk-server keeps it here,
// beside registry.json and by API: a Pi on beta keeps its production client, which the updater and the join of the
// tailnet use, beside its dev one. A client is exchanged at its API's Pocket ID for a token that lasts about an hour
// (client_credentials), which then goes where the secret went: with the app's calls (GET /oauth/token), with
// kiosk-server's own (soloist.ts, lights.ts), and with the root helpers', which read the file themselves.
// A secret goes to its API's own Pocket ID and to no other host. No secret, token or answer of Pocket ID's is logged.
import { mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { COUNTDOWN_APIS } from './app-files.ts';
import { writeAtomic } from './atomic-file.ts';
import { parseIdentity, REGISTRY_FILE } from './registry.ts';
import { monotonicNow } from './watchdog.ts';

/** The file of clients, beside registry.json (the kiosk user's state, for that user alone); root reads it. */
export const OAUTH_CLIENT_FILE = path.join(path.dirname(REGISTRY_FILE), 'oauth-client.json');

/** Each API's Pocket ID: where that API's client asks for its tokens, and the only host its secret is sent to. */
const ISSUERS: ReadonlyMap<string, string> = new Map([
  ['https://api.countdown.build', 'https://id.countdown.build'],
  ['https://api.countdown.run', 'https://id.countdown.run']
]);
const TOKEN_PATH = '/api/oidc/token';
const EXCHANGE_TIMEOUT_MS = 10_000;
/** A token in hand with less than this left is not handed out: a new one is asked for. */
const RENEW_EARLY_MS = 60_000;
/** Pocket ID's 4xx answers that a later try can get past, so they refuse nothing: a timeout, and too many requests. */
const PASSING_STATUSES: ReadonlySet<number> = new Set([408, 429]);
const MAX_TOKEN = 8192;
/** The characters of a bearer token (RFC 6750), which a JWT is made of: nothing that could end a header's line. */
const TOKEN = /^[\w.~+/-]+=*$/;

/**
 * Pocket ID's origin for `api`, or null for anything but a countdown-server API on the allowlist (app-files.ts's
 * COUNTDOWN_APIS) whose Pocket ID is known here.
 */
export function issuerOf(api: string): string | null {
  return COUNTDOWN_APIS.includes(api) ? (ISSUERS.get(api) ?? null) : null;
}

/** What a request names as its API, as the origin of one this module knows (issuerOf); null for anything else. */
export function knownApi(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  let origin: string;
  try {
    ({ origin } = new URL(value));
  } catch {
    return null;
  }
  return issuerOf(origin) === null ? null : origin;
}

/** The screen's client in Pocket ID for one API: its device there, the client's ID and its secret, the device's own. */
export interface OAuthClient {
  deviceId: string;
  clientId: string;
  secret: string;
}

/** The client in a body or a file, or null for anything else. */
export function parseOAuthClient(value: unknown): OAuthClient | null {
  const identity = parseIdentity(value);
  const clientId = (value as { clientId?: unknown } | null)?.clientId;
  return identity && typeof clientId === 'string' && /^[\w-]{1,128}$/.test(clientId)
    ? { deviceId: identity.deviceId, clientId, secret: identity.secret }
    : null;
}

/** What POST /oauth/client takes: an API this module knows and the screen's client on it; null for anything else. */
export function parseHandedClient(value: unknown): { api: string; client: OAuthClient } | null {
  const client = parseOAuthClient(value);
  const api = knownApi((value as { api?: unknown } | null)?.api);
  return client && api !== null ? { api, client } : null;
}

/** The clients in the file's text, by API: the whole ones of the APIs known here, and none from any other text. */
function parseClients(text: string): Map<string, OAuthClient> {
  const clients = new Map<string, OAuthClient>();
  let kept: unknown;
  try {
    kept = (JSON.parse(text) as { clients?: unknown } | null)?.clients;
  } catch {
    return clients;
  }
  if (typeof kept !== 'object' || kept === null) return clients;
  for (const api of COUNTDOWN_APIS) {
    const client = Object.hasOwn(kept, api) ? parseOAuthClient((kept as Record<string, unknown>)[api]) : null;
    if (client && issuerOf(api) !== null) clients.set(api, client);
  }
  return clients;
}

/** The clients kept in `file`; none when it is missing, unreadable or not the file this module writes. */
async function readClients(file: string): Promise<Map<string, OAuthClient>> {
  try {
    return parseClients(await readFile(file, 'utf8'));
  } catch {
    return new Map();
  }
}

/**
 * The client kept in `file` for `api`, or null: for the helpers that run as root, without kiosk-server (the updater and
 * the join of the tailnet). It never rejects.
 */
export async function readOAuthClient(api: string, file = OAUTH_CLIENT_FILE): Promise<OAuthClient | null> {
  return (await readClients(file)).get(api) ?? null;
}

/**
 * Why there is no token. `refused`: Pocket ID answered and would not have the client (its ID, its secret, or the API it
 * asked for), so asking again gets the same answer until the client is replaced. `unreachable`: there was no answer to
 * go by (offline, a timeout, a redirect, Pocket ID's own failure, an answer with no token), so a later try may work.
 */
export type TokenFailure = 'refused' | 'unreachable';

/**
 * No token could be had for a client. The message names the API and what happened, and holds nothing of the request or
 * of Pocket ID's answer but its status, so it is safe to log.
 */
export class TokenError extends Error {
  readonly reason: TokenFailure;

  constructor(reason: TokenFailure, message: string) {
    super(message);
    this.name = 'TokenError';
    this.reason = reason;
  }
}

/** A token as Pocket ID gave it. */
export interface AccessToken {
  accessToken: string;
  /**
   * How long it lasts, in seconds, from when Pocket ID made it; 0 when the answer does not say, and such a token is
   * good for the call that asked for it and is not kept.
   */
  expiresIn: number;
}

/** The token in Pocket ID's answer, or null when the answer is not a bearer token. */
function parseTokenAnswer(answer: unknown): AccessToken | null {
  if (typeof answer !== 'object' || answer === null) return null;
  const { access_token: accessToken, expires_in: expiresIn, token_type: type } = answer as Record<string, unknown>;
  if (typeof accessToken !== 'string' || accessToken.length > MAX_TOKEN || !TOKEN.test(accessToken)) return null;
  if (type !== undefined && (typeof type !== 'string' || type.toLowerCase() !== 'bearer')) return null;
  const isTimed = typeof expiresIn === 'number' && Number.isFinite(expiresIn) && expiresIn > 0;
  return { accessToken, expiresIn: isTimed ? expiresIn : 0 };
}

/**
 * Whether Pocket ID's status refuses the client itself (one it does not know, a secret that is not the client's, an API
 * the client may not use): any 4xx answer but the two a later try can get past. Its 5xx answers refuse nothing.
 */
const isRefusal = (status: number): boolean => status >= 400 && status < 500 && !PASSING_STATUSES.has(status);

/**
 * What kept a request from being answered, in a word that is safe to log: a timeout, or the system's code for the
 * failure (ENOTFOUND, ECONNREFUSED). Never the error's own message, which can quote an answer.
 */
function failureCode(error: unknown): string | null {
  if (typeof error !== 'object' || error === null) return null;
  const { name, cause } = error as { name?: unknown; cause?: unknown };
  if (name === 'TimeoutError') return 'timeout';
  const code = (cause as { code?: unknown } | null | undefined)?.code;
  return typeof code === 'string' && /^[A-Z][A-Z0-9_]{0,63}$/.test(code) ? code : null;
}

/** Lets go of an answer whose body nobody reads, so its connection is free again. */
async function discard(response: Response): Promise<void> {
  try {
    await response.body?.cancel();
  } catch {
    // Gone either way.
  }
}

/**
 * Exchanges `client` for a token for `api`, once: POST <the API's Pocket ID>/api/oidc/token with the client_credentials
 * grant, the client's ID and secret, and the API as `resource`, which becomes the token's audience. Nothing is cached:
 * the helpers that run as root call this (or bearerTokenFromFile), kiosk-server the store below. Rejects with a
 * TokenError.
 */
export async function fetchAccessToken(
  api: string,
  client: OAuthClient,
  request: typeof fetch = fetch
): Promise<AccessToken> {
  const issuer = issuerOf(api);
  // The caller's mistake, not Pocket ID's answer: a secret goes to no host that is not its API's own Pocket ID.
  if (issuer === null) throw new TypeError('Not a countdown-server API.');
  let response: Response;
  try {
    response = await request(`${issuer}${TOKEN_PATH}`, {
      method: 'POST',
      headers: { Accept: 'application/json', 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'client_credentials',
        client_id: client.clientId,
        client_secret: client.secret,
        resource: api
      }).toString(),
      // A redirect would carry the secret to wherever it points.
      redirect: 'error',
      signal: AbortSignal.timeout(EXCHANGE_TIMEOUT_MS)
    });
  } catch (error) {
    const code = failureCode(error);
    const why = code === null ? '' : ` (${code})`;
    throw new TokenError('unreachable', `No token for ${api}: Pocket ID could not be reached${why}.`);
  }
  if (!response.ok) {
    await discard(response);
    throw new TokenError(
      isRefusal(response.status) ? 'refused' : 'unreachable',
      `No token for ${api}: Pocket ID answered ${response.status}.`
    );
  }
  let answer: unknown;
  try {
    answer = await response.json();
  } catch {
    // Not JSON, or cut short. The error is dropped: its message quotes the answer.
    answer = null;
  }
  const token = parseTokenAnswer(answer);
  if (!token) throw new TokenError('unreachable', `No token for ${api}: Pocket ID's answer held no token.`);
  return token;
}

/**
 * A token for `api` from the client kept in `file`, exchanged once, for the helpers that run as root. Null with no
 * client there, so the caller carries on with the secret; rejects with a TokenError when there is a client and no token
 * could be had.
 */
export async function bearerTokenFromFile(
  api: string,
  file = OAUTH_CLIENT_FILE,
  request: typeof fetch = fetch
): Promise<string | null> {
  const client = await readOAuthClient(api, file);
  return client ? (await fetchAccessToken(api, client, request)).accessToken : null;
}

/** How to ask for a token. */
interface BearerOptions {
  /**
   * Ask Pocket ID for a new token whatever is in hand, which is then never handed out again: for a caller whose token
   * the API refused (401). An exchange already under way is waited for rather than doubled.
   */
  forceRefresh?: boolean;
}

/**
 * A token to send to `api` as `Authorization: Bearer`. Null when the screen has no client for that API, so the caller
 * carries on with the secret; rejects with a TokenError when it has one and no token could be had.
 */
export type GetBearerToken = (api: string, options?: BearerOptions) => Promise<string | null>;

/** A token and how long it still lasts. */
interface IssuedToken {
  accessToken: string;
  /**
   * Milliseconds until it runs out, counted on a clock that only moves forward; 0 for one whose lifetime Pocket ID
   * did not say, which is good for this call alone.
   */
  expiresInMs: number;
}

/** kiosk-server's clients and their tokens. */
export interface OAuthClients {
  /**
   * Keeps `client` as the screen's on `api`, in place of any before it, and drops that API's token. Rejects for an API
   * it does not know or a client that is not one, and when the file could not be written (nothing then changed).
   */
  save: (api: string, client: OAuthClient) => Promise<void>;
  /** Forgets the client on `api` and its token; nothing for an API that has none. */
  remove: (api: string) => Promise<void>;
  /** As getBearerToken, with how long the token still lasts (GET /oauth/token). */
  token: (api: string, options?: BearerOptions) => Promise<IssuedToken | null>;
  getBearerToken: GetBearerToken;
}

interface StoreOptions {
  /** Where the clients are kept (OAUTH_CLIENT_FILE on the Pi). */
  file: string;
  request?: typeof fetch;
  /** A monotonic clock (monotonicNow), which times the tokens. */
  now?: () => number;
  warn?: (line: string) => void;
}

/** A token in hand, and when it runs out on the monotonic clock. */
interface KeptToken {
  accessToken: string;
  expiresAt: number;
}

/** Where one API's tokens stand, for the client it has now: replacing or forgetting the client starts it afresh. */
interface TokenState {
  kept: KeptToken | null;
  /** The exchange under way, which everyone who asks meanwhile waits for. */
  pending: Promise<KeptToken> | null;
  /** The failure last written to the journal, so that a Pi that is offline says so once and not at every call. */
  failure: string | null;
}

/**
 * The clients kept in `file` and their tokens, for kiosk-server: one token per API, kept in memory until it has under a
 * minute left, and one exchange at a time per API, which everyone who asks meanwhile shares. The file is read once,
 * since this service alone writes it. A failed exchange is not remembered: the next call asks Pocket ID again.
 */
export function oauthClients({
  file,
  request = fetch,
  now = monotonicNow,
  warn = line => {
    console.warn(line);
  }
}: StoreOptions): OAuthClients {
  let reading: Promise<Map<string, OAuthClient>> | undefined;
  const clients = () => (reading ??= readClients(file));
  // One change of the file at a time: each writes the whole file from the clients as the last one left them.
  let writing: Promise<unknown> = Promise.resolve();
  const tokens = new Map<string, TokenState>();

  /** Keeps `client` on `api`, or forgets the one there for null: in the file first, then in memory. */
  const change = (api: string, client: OAuthClient | null): Promise<void> => {
    const earlier = writing;
    const step = (async () => {
      await earlier;
      const kept = await clients();
      if (client === null && !kept.has(api)) return;
      const next = new Map(kept);
      if (client === null) next.delete(api);
      else next.set(api, client);
      await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
      await writeAtomic(file, `${JSON.stringify({ clients: Object.fromEntries(next) })}\n`, { mode: 0o600 });
      if (client === null) kept.delete(api);
      else kept.set(api, client);
      // A token of the client before is not this one's, and an exchange for it under way is left to those who wait.
      tokens.delete(api);
    })();
    // A change that fails is the caller's to hear of; the next one goes ahead all the same, from what the file has.
    writing = Promise.allSettled([step]);
    return step;
  };

  const exchange = async (api: string, client: OAuthClient, state: TokenState): Promise<KeptToken> => {
    // Counted from before the request, so the token is never taken to last longer than it does.
    const askedAt = now();
    try {
      const { accessToken, expiresIn } = await fetchAccessToken(api, client, request);
      state.failure = null;
      state.kept = { accessToken, expiresAt: askedAt + expiresIn * 1000 };
      return state.kept;
    } catch (error) {
      if (error instanceof TokenError && error.message !== state.failure) {
        state.failure = error.message;
        warn(`oauth: ${error.message}`);
      }
      throw error;
    } finally {
      state.pending = null;
    }
  };

  const token = async (api: string, { forceRefresh = false }: BearerOptions = {}): Promise<IssuedToken | null> => {
    const client = (await clients()).get(api);
    if (!client) return null;
    let state = tokens.get(api);
    if (!state) {
      state = { kept: null, pending: null, failure: null };
      tokens.set(api, state);
    }
    if (forceRefresh) state.kept = null;
    let { kept } = state;
    if (kept === null || kept.expiresAt - now() <= RENEW_EARLY_MS) {
      state.pending ??= exchange(api, client, state);
      kept = await state.pending;
    }
    return { accessToken: kept.accessToken, expiresInMs: Math.max(0, kept.expiresAt - now()) };
  };

  return {
    save: async (api, client) => {
      const checked = parseOAuthClient(client);
      if (!checked || issuerOf(api) === null) throw new TypeError('Not a client of a countdown-server API.');
      await change(api, checked);
    },
    remove: api => change(api, null),
    token,
    getBearerToken: async (api, options) => (await token(api, options))?.accessToken ?? null
  };
}
