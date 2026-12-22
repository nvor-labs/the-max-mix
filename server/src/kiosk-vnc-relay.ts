// kiosk-vnc@.service, started by kiosk-vnc.socket for each VNC connection from the tailnet, with the connection as its
// standard input: passes it on to wayvnc, which listens on a socket only the kiosk user reaches, and back. wayvnc
// starts with the first connection (kiosk-wayvnc.service), so it may not be listening yet: this waits for it. It ends,
// and the connection with it, when either side closes.
import { connect, Socket } from 'node:net';
import type { Readable, Writable } from 'node:stream';
import { fileURLToPath } from 'node:url';

/** Where `kiosk-vnc --serve` has wayvnc listen (image/rootfs/usr/local/sbin/kiosk-vnc). */
const WAYVNC_SOCKET = '/run/kiosk-vnc/wayvnc.sock';
/** How long wayvnc has to start listening: it turns the screen on first. */
const WAYVNC_TIMEOUT_MS = 15_000;
const RETRY_MS = 100;
/** How long the last of what wayvnc sent has to reach the viewer before this ends anyway. */
const FLUSH_TIMEOUT_MS = 2000;

export type RelayEnd = 'wayvnc closed the connection' | 'the viewer closed the connection';

interface RelayOptions {
  /** Where the server listens. */
  socketPath?: string;
  /** How long the server has to be there. */
  timeoutMs?: number;
  /** How long to wait before trying the server again. */
  retryMs?: number;
}

/**
 * Passes what `input` sends to the server on `socketPath`, and what that sends to `output`, until either closes:
 * resolves with which one did. It tries the server again every `retryMs` while it is not there, and rejects when it
 * still is not after `timeoutMs`. `output` is ended either way.
 */
export function relay(
  input: Readable,
  output: Writable,
  { socketPath = WAYVNC_SOCKET, timeoutMs = WAYVNC_TIMEOUT_MS, retryMs = RETRY_MS }: RelayOptions = {}
): Promise<RelayEnd> {
  const deadline = Date.now() + timeoutMs;
  /** What the viewer sent before wayvnc was there: nothing as a rule, as a VNC server speaks first. */
  const early: Buffer[] = [];
  let server: Socket | undefined;
  let timer: NodeJS.Timeout | undefined;
  let isDone = false;
  const { promise, resolve, reject } = Promise.withResolvers<RelayEnd>();

  const finish = (end: RelayEnd | Error) => {
    if (isDone) return;
    isDone = true;
    clearTimeout(timer);
    server?.destroy();
    output.end();
    if (end instanceof Error) reject(end);
    else resolve(end);
  };
  const viewerLeft = () => {
    finish('the viewer closed the connection');
  };
  const keepEarly = (chunk: Buffer) => {
    early.push(chunk);
  };

  const onConnected = (connection: Socket) => {
    if (isDone) return;
    // An error is followed by the close, which ends the relay.
    connection.removeAllListeners('error');
    connection.once('error', () => connection.destroy());
    connection.once('close', () => {
      finish('wayvnc closed the connection');
    });
    input.off('data', keepEarly);
    for (const chunk of early) connection.write(chunk);
    input.pipe(connection);
    connection.pipe(output, { end: false });
  };
  // Not there yet (ENOENT), or a socket file that a wayvnc which ended left (ECONNREFUSED).
  const onRefused = (connection: Socket) => {
    connection.destroy();
    if (isDone) return;
    if (Date.now() >= deadline) finish(new Error(`wayvnc did not take a connection on ${socketPath}`));
    else timer = setTimeout(tryServer, retryMs);
  };
  function tryServer(): void {
    const connection = connect(socketPath);
    server = connection;
    connection.once('connect', () => {
      onConnected(connection);
    });
    connection.once('error', () => {
      onRefused(connection);
    });
  }

  // Reading is what shows that the viewer has gone, so it starts before wayvnc is there.
  input.on('data', keepEarly);
  input.once('end', viewerLeft);
  input.once('close', viewerLeft);
  input.once('error', viewerLeft);
  output.once('error', viewerLeft);
  tryServer();
  return promise;
}

async function main(): Promise<void> {
  // The connection is standard input, to read and to write (kiosk-vnc@.service: StandardInput=socket).
  const viewer = new Socket({ fd: 0, readable: true, writable: true });
  let code = 0;
  try {
    console.error(await relay(viewer, viewer, { socketPath: process.env['KIOSK_VNC_SOCKET'] ?? WAYVNC_SOCKET }));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    code = 1;
  }
  // relay ended the connection: leave once the last of what wayvnc sent has gone to the viewer, or will not go.
  const leave = () => process.exit(code);
  if (viewer.destroyed) leave();
  viewer.once('close', leave);
  setTimeout(leave, FLUSH_TIMEOUT_MS).unref();
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
