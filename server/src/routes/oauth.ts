// The requests about the screen's OAuth clients and their tokens (oauth-client.ts); only the copy of the app this
// service serves itself, never a hosted one, as with POST /registry (403):
//   POST /oauth/client      {"api", "deviceId", "clientId", "secret"}   keep the screen's client on that
//                           countdown-server API, in place of any before it, whose token is dropped: 204; 400 for an
//                           API it does not know, or a body that is not a client
//   GET  /oauth/token?api=<the API's origin>   a token for that API from its Pocket ID: the one in hand, or a new one
//                           once that has under a minute left. &refresh=1 asks Pocket ID whatever is in hand, for a
//                           caller whose token the API refused (401).
//                           200 {"accessToken", "expiresAt"}: expiresAt is when it runs out, in milliseconds since
//                           1970 by the Pi's clock as it answers;
//                           400 for an API it does not know; 404 with no client for that API, so the caller carries
//                           on with the secret; 502 {"error": "refused"} when Pocket ID would not have the client, so
//                           it has to be replaced; 503 {"error": "unreachable"} when Pocket ID gave no answer to go by
//                           (offline, a timeout, its own failure), so a later try may work
//   POST /oauth/reset       {"api"}   forget the client on that API and its token: 204, also when there was none; 400
//                           for an API it does not know
// The APIs it knows are the two countdown-servers' (oauth-client.ts's issuerOf). Every answer is Cache-Control:
// no-store, and none holds a secret.
import type { IncomingMessage, ServerResponse } from 'node:http';
import { isFromApp, LOCAL_ORIGIN, parseJsonBody } from '../http.ts';
import { knownApi, parseHandedClient, TokenError } from '../oauth-client.ts';
import type { OAuthClients, TokenFailure } from '../oauth-client.ts';

const CLIENT_PATH = '/oauth/client';
const TOKEN_PATH = '/oauth/token';
const RESET_PATH = '/oauth/reset';

const NO_STORE = { 'Cache-Control': 'no-store' };
/** The status for each way of having no token: Pocket ID said no, or said nothing to go by. */
const FAILURE_STATUS: Record<TokenFailure, number> = { refused: 502, unreachable: 503 };

/** What the requests need of the clients (oauth-client.ts's oauthClients). */
export type OAuthRoutesStore = Pick<OAuthClients, 'save' | 'remove' | 'token'>;

/** Whether the request is one of the three above, which handleOAuth answers. */
export function isOAuthRequest(method: string | undefined, url: string | undefined): boolean {
  if (url === undefined) return false;
  if (method === 'POST') return url === CLIENT_PATH || url === RESET_PATH;
  return method === 'GET' && (url === TOKEN_PATH || url.startsWith(`${TOKEN_PATH}?`));
}

function sendJson(response: ServerResponse, status: number, body: unknown): void {
  response.writeHead(status, { ...NO_STORE, 'Content-Type': 'application/json' }).end(JSON.stringify(body));
}

function sendStatus(response: ServerResponse, status: number): void {
  response.writeHead(status, NO_STORE).end();
}

/** GET /oauth/token: a token for the API the query names, with when it runs out on `wallClock`. */
async function getToken(
  url: string,
  response: ServerResponse,
  clients: OAuthRoutesStore,
  wallClock: () => number
): Promise<void> {
  const query = new URL(url, LOCAL_ORIGIN).searchParams;
  const apiOrigin = knownApi(query.get('api'));
  if (apiOrigin === null) {
    sendStatus(response, 400);
    return;
  }
  try {
    const issued = await clients.token(apiOrigin, { forceRefresh: query.get('refresh') === '1' });
    if (issued === null) {
      sendStatus(response, 404);
    } else {
      const expiresAt = Math.round(wallClock() + issued.expiresInMs);
      sendJson(response, 200, { accessToken: issued.accessToken, expiresAt });
    }
  } catch (error) {
    if (!(error instanceof TokenError)) throw error;
    // The store wrote why to the journal; the app is told only which of the two it was.
    sendJson(response, FAILURE_STATUS[error.reason], { error: error.reason });
  }
}

/**
 * Answers one of the three requests above (isOAuthRequest; 404 for any other). Each is refused unless it came from the
 * copy of the app this service serves (403): they take a secret and hand out tokens. A body that is not JSON or is too large rejects with a BodyError, which requests.ts answers with its
 * status (400, 413). `wallClock` is the clock the app's own runs on, Date.now, for a token's expiresAt.
 */
export async function handleOAuth(
  request: IncomingMessage,
  response: ServerResponse,
  origin: string,
  clients: OAuthRoutesStore,
  wallClock: () => number = Date.now
): Promise<void> {
  if (origin !== LOCAL_ORIGIN || !isFromApp(request, origin)) {
    sendStatus(response, 403);
    return;
  }
  if (!isOAuthRequest(request.method, request.url)) {
    sendStatus(response, 404);
    return;
  }
  if (request.method === 'GET') {
    await getToken(request.url ?? '', response, clients, wallClock);
    return;
  }
  const body = await parseJsonBody(request);
  if (request.url === CLIENT_PATH) {
    const handed = parseHandedClient(body);
    if (handed) await clients.save(handed.api, handed.client);
    sendStatus(response, handed ? 204 : 400);
    return;
  }
  const apiOrigin = knownApi((body as { api?: unknown } | null)?.api);
  if (apiOrigin !== null) await clients.remove(apiOrigin);
  sendStatus(response, apiOrigin === null ? 400 : 204);
}
