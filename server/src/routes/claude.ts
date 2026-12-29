// The requests to Claude, who guides the person through the setup (claude/guide.ts):
//   POST /claude/turn       {"said"?, "start"?: true}   shows Claude what is on the screen now, with what the person said,
//                           if anything; "start" begins a new conversation: 200 {"say", "chips"}, what Claude says to them
//                           and up to three answers to tap. 503 when the Pi has no API key, 502 when Claude could not
//                           be reached
import type { IncomingMessage, ServerResponse } from 'node:http';
import { GuideError } from '../claude/guide.ts';
import type { Turn } from '../claude/guide.ts';
import type { Deps } from '../deps.ts';
import { MAX_BODY, parseJsonBody, sendJson } from '../http.ts';

/** The turn in a body, or null when it is not one. */
function parseTurn(body: unknown): Turn | null {
  if (typeof body !== 'object' || body === null) return null;
  const { said = '', start = false } = body as Record<string, unknown>;
  return typeof said === 'string' && typeof start === 'boolean' ? { start, said: said.trim() || null } : null;
}

export async function postClaudeTurn(request: IncomingMessage, response: ServerResponse, deps: Deps): Promise<void> {
  const turn = parseTurn(await parseJsonBody(request, MAX_BODY, {}));
  if (!turn) {
    response.writeHead(400).end();
    return;
  }
  try {
    sendJson(response, 200, await deps.claude.turn(turn));
  } catch (error) {
    if (!(error instanceof GuideError)) throw error;
    console.warn(`Claude: ${error.message}`);
    response.writeHead(error.reason === 'no-key' ? 503 : 502).end();
  }
}
