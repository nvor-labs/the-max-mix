// What every request to the kiosk's service needs: its origin, reading a JSON body, answering with JSON, and writing to a
// stream that may have ended.
import type { IncomingMessage, ServerResponse } from 'node:http';

export const SPEAKERS_PORT = 7341;

/** This service's own origin, which is the app's when the service serves it (kiosk_app_origin). */
export const LOCAL_ORIGIN = `http://127.0.0.1:${SPEAKERS_PORT}`;

export const MAX_BODY = 4096;

/** A request body this service will not read: 400 for one that is not JSON, 413 for one that is too large. */
export class BodyError extends Error {
  readonly status: 400 | 413;

  constructor(status: 400 | 413, message: string) {
    super(message);
    this.status = status;
  }
}

async function readBody(request: IncomingMessage, maxSize: number): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > maxSize) throw new BodyError(413, 'The request is too large');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

/**
 * The request's body as JSON, at most `maxSize` bytes; `whenEmpty` for an empty body, when given. Rejects with a
 * BodyError (400 or 413) for a body that is not JSON or is too large, which the request is then answered with.
 */
export async function parseJsonBody(
  request: IncomingMessage,
  maxSize = MAX_BODY,
  whenEmpty?: unknown
): Promise<unknown> {
  const text = await readBody(request, maxSize);
  if (text === '' && whenEmpty !== undefined) return whenEmpty;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new BodyError(400, 'The request is not JSON');
  }
}

export const sendJson = (response: ServerResponse, status: number, body: unknown): void => {
  response.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(body));
};

/** A comment line this often keeps the event stream from looking idle. */
export const KEEP_ALIVE_MS = 25_000;

/**
 * Writes to a stream that may have ended: a write after the end would throw outside any request (and so end the
 * service), while one after the app hung up does nothing.
 */
export function writeOpen(response: ServerResponse, chunk: string | Buffer): void {
  if (!response.writableEnded && !response.destroyed) response.write(chunk);
}

/**
 * Whether the request came from a page on the app's origin. A cross-origin request names its origin; when the app is the
 * copy this service serves itself (LOCAL_ORIGIN), its GETs are same-origin, and Chromium sends no Origin with those, only
 * Sec-Fetch-Site, which no page can set. A page on another name that was made to resolve to this machine (DNS rebinding)
 * is same-origin too, but its requests carry that name as their Host, so the Host has to be this service's address.
 */
export function isFromApp(request: IncomingMessage, origin: string): boolean {
  return request.headers.origin === undefined
    ? origin === LOCAL_ORIGIN &&
        request.headers['sec-fetch-site'] === 'same-origin' &&
        request.headers.host?.split(':', 1)[0] === new URL(LOCAL_ORIGIN).hostname
    : request.headers.origin === origin;
}

/** An error with the messages of its causes after it, so the journal says why and not only what failed. */
export function describeError(error: unknown): string {
  const messages: string[] = [];
  let current = error;
  while (current instanceof Error && messages.length < 5) {
    messages.push(current.message);
    current = current.cause;
  }
  if (typeof current === 'string') messages.push(current);
  return messages.join(': ');
}
