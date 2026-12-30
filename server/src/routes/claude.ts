// The requests to Claude, who guides the person through the setup (claude/guide.ts):
//   POST /claude/turn       {"server", "secret", "said"?, "start"?: true}   shows Claude what is on the screen now, with what the person said,
//                           if anything; "start" begins a new conversation: 200 {"say", "chips"}, what Claude says to them
//                           and up to three answers to tap. 409 while countdown-server does not know the kiosk, 502 when Claude could not
//                           be reached
import type { IncomingMessage, ServerResponse } from 'node:http';
import { GuideError } from '../claude/guide.ts';
import type { Turn } from '../claude/guide.ts';
import type { Deps } from '../deps.ts';
import { parseJsonBody, sendJson } from '../http.ts';
import { knownApi } from '../oauth-client.ts';

/** Where the kiosk is registered. The secret is sent there, so only a countdown-server's API is one. */
export function parseDevice(api: unknown, secret: unknown): Turn['device'] | null {
  const server = knownApi(api);
  return server !== null && typeof secret === 'string' && /^[0-9a-f]{64}$/.test(secret) ? { server, secret } : null;
}

/** The turn in a body, or null when it is not one. */
function parseTurn(body: unknown): Turn | null {
  if (typeof body !== 'object' || body === null) return null;
  const { server: api, secret, said = '', start = false } = body as Record<string, unknown>;
  if (typeof said !== 'string' || typeof start !== 'boolean') return null;
  const device = parseDevice(api, secret);
  return device && { device, start, said: said.trim() || null };
}

export async function postClaudeTurn(request: IncomingMessage, response: ServerResponse, deps: Deps): Promise<void> {
  const turn = parseTurn(await parseJsonBody(request));
  if (!turn) {
    response.writeHead(400).end();
    return;
  }
  try {
    sendJson(response, 200, await deps.claude.turn(turn));
  } catch (error) {
    if (!(error instanceof GuideError)) throw error;
    console.warn(`Claude: ${error.message}`);
    response.writeHead(error.reason === 'unregistered' ? 409 : 502).end();
  }
}
