// The requests to Claude, who guides the person through the setup (claude/guide.ts):
//   POST /claude/turn       {"server", "secret", "state", "said"?, "saidTo"?, "events"?, "check"?, "results"?,
//                           "start"?: true}   tells Claude how the setup stands, and what the person said (and to which
//                           of her words, when not the last), what happened, what is missing and what came of the tools
//                           she wanted, if anything; "start" begins a new conversation: 200 {"say", "chips", "tools"},
//                           what she says to them (or null), up to three answers to tap, and the tools the app is to
//                           run. 409 while countdown-server does not know the kiosk, 502 when Claude could not be
//                           reached
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { ToolResult } from '../../../shared/src/guide.ts';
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

/** Room for a list of stops and for how the setup stands. */
const MAX_TURN = 64 * 1024;

const isText = (value: unknown): value is string => typeof value === 'string';
const isTextOrNull = (value: unknown): value is string | null => value === null || isText(value);

const isListOf = <Item>(value: unknown, isItem: (item: unknown) => item is Item): value is Item[] =>
  Array.isArray(value) && value.every(item => isItem(item));

function isResult(value: unknown): value is ToolResult {
  if (typeof value !== 'object' || value === null) return false;
  const { id, text, isRefused } = value as Record<string, unknown>;
  return isText(id) && isText(text) && typeof isRefused === 'boolean';
}

/** The turn in a body, or null when it is not one. */
function parseTurn(body: unknown): Turn | null {
  if (typeof body !== 'object' || body === null) return null;
  const fields = body as Record<string, unknown>;
  const {
    server: api,
    secret,
    state,
    said = null,
    saidTo = null,
    events = [],
    check = null,
    results = [],
    start = false
  } = fields;
  if (
    typeof start !== 'boolean' ||
    !isText(state) ||
    !isTextOrNull(said) ||
    !isTextOrNull(saidTo) ||
    !isTextOrNull(check) ||
    !isListOf(events, isText) ||
    !isListOf(results, isResult)
  ) {
    return null;
  }
  const device = parseDevice(api, secret);
  return device && { device, start, state, said: said?.trim() || null, saidTo, events, check, results };
}

export async function postClaudeTurn(request: IncomingMessage, response: ServerResponse, deps: Deps): Promise<void> {
  const turn = parseTurn(await parseJsonBody(request, MAX_TURN));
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
