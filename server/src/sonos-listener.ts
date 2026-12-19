// Where the speakers deliver their events (sonos-events.ts): a small HTTP listener on SONOS_LISTENER_PORT of the Pi's
// address on the home network, in place of the sonos-ts library's own one (sonos-library.ts turns that off). It moves
// when the Pi's address changes, takes only a speaker's NOTIFY of an event for a subscription the Pi holds, and hands
// that to the library, which reads it as its own listener would.
import { createServer } from 'node:http';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import { streamAddress } from './tablet-stream.ts';

/** The port when SONOS_LISTENER_PORT is not set, the library's own. */
export const DEFAULT_LISTENER_PORT = 6329;
/** The largest event taken. */
export const MAX_EVENT_BYTES = 64 * 1024;
/** How often the listener looks at the Pi's address, to listen on the new one when it changed. */
const ADDRESS_CHECK_MS = 5000;
/** How long a speaker may take to send one event. */
const REQUEST_MS = 10_000;

/** What reads the events of subscription `sid`, or null when the Pi holds no such subscription. */
export type Subscription = (sid: string) => ((body: string) => void) | null;

/** The speakers' events on `port` of the Pi's address on the home network, moving when that address changes. */
export class SonosEventServer {
  private readonly port: number;
  private readonly address: () => string | null;
  private readonly moved: (address: string) => void;
  private bound: string | null = null;
  private readonly timer: ReturnType<typeof setInterval>;
  readonly server: Server;

  /** `moved` is told each address the listener goes to listen on, where the speakers must now send their events. */
  constructor(
    port: number,
    subscription: Subscription,
    moved: (address: string) => void,
    address: () => string | null = streamAddress
  ) {
    this.port = port;
    this.address = address;
    this.moved = moved;
    this.server = createServer((request, response) => {
      receive(request, response, subscription);
    });
    this.server.requestTimeout = REQUEST_MS;
    this.server.headersTimeout = REQUEST_MS;
    this.server.on('error', error => {
      console.warn(`sonos: cannot listen on ${this.bound ?? 'no address'}, port ${port}: ${error.message}`);
      // The next check tries again.
      this.bound = null;
    });
    this.check();
    this.timer = setInterval(() => {
      this.check();
    }, ADDRESS_CHECK_MS);
    this.timer.unref();
  }

  /** Listens on the Pi's address now, unless it already does; stops listening while the Pi has none. */
  check(): void {
    const wanted = this.address();
    if (wanted === this.bound) return;
    if (this.server.listening) this.server.close();
    this.bound = wanted;
    if (!wanted) return;
    this.server.listen(this.port, wanted);
    this.moved(wanted);
  }

  close(): void {
    clearInterval(this.timer);
    this.bound = null;
    this.server.close();
  }
}

/** Takes one event from a speaker: NOTIFY on /sonos/…, for a subscription held, at most MAX_EVENT_BYTES. */
function receive(request: IncomingMessage, response: ServerResponse, subscription: Subscription): void {
  if (request.method !== 'NOTIFY' || !request.url?.startsWith('/sonos/')) {
    response.writeHead(404, { Connection: 'close' }).end();
    return;
  }
  const sid = request.headers['sid'];
  const read = typeof sid === 'string' ? subscription(sid) : null;
  if (!read) {
    // 412 tells the speaker to stop sending them.
    response.writeHead(412, { Connection: 'close' }).end();
    return;
  }
  const tooLarge = () => {
    console.warn(
      `sonos: an event from ${request.socket.remoteAddress ?? 'a speaker'} was over ${MAX_EVENT_BYTES} bytes`
    );
    response.writeHead(413, { Connection: 'close' }).end();
    request.destroy();
  };
  if (Number(request.headers['content-length'] ?? 0) > MAX_EVENT_BYTES) {
    tooLarge();
    return;
  }
  const chunks: Buffer[] = [];
  let length = 0;
  request.on('data', (chunk: Buffer) => {
    const before = length;
    length += chunk.length;
    if (length > MAX_EVENT_BYTES) {
      if (before <= MAX_EVENT_BYTES) tooLarge();
      return;
    }
    chunks.push(chunk);
  });
  request.on('end', () => {
    if (length > MAX_EVENT_BYTES) return;
    response.writeHead(200).end('OK');
    try {
      read(Buffer.concat(chunks).toString());
    } catch (error) {
      console.warn(`sonos: an event could not be read: ${error instanceof Error ? error.message : String(error)}`);
    }
  });
}
