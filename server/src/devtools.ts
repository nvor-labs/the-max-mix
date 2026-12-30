// Chromium's DevTools protocol, over the port a browser on the Pi opens on 127.0.0.1: the kiosk's own (kiosk-session)
// and the pop-up window's (popup.ts).
import { WebSocket } from 'ws';

const TIMEOUT_MS = 5000;

/** The page a browser shows. */
interface OpenPage {
  url: string;
  title: string;
  /** Where its commands go (connect). */
  address: string;
}

/**
 * The page the browser on this port shows, of those whose address `isWanted` when it is given, or null when it has none;
 * rejects when no browser answers.
 */
export async function openPage(
  devtools: string,
  isWanted: (url: string) => boolean = () => true
): Promise<OpenPage | null> {
  const response = await fetch(`${devtools}/json/list`, { signal: AbortSignal.timeout(TIMEOUT_MS) });
  const targets = (await response.json()) as {
    type: string;
    url: string;
    title: string;
    webSocketDebuggerUrl?: string;
  }[];
  // The one used last comes first.
  const page = targets.find(target => target.type === 'page' && isWanted(target.url));
  return page?.webSocketDebuggerUrl ? { url: page.url, title: page.title, address: page.webSocketDebuggerUrl } : null;
}

/** A page's address without its query and fragment, where a sign-in puts its codes. */
export const plainAddress = (url: string) => url.split(/[?#]/, 1)[0] ?? '';

/**
 * A connection to the browser itself on this port, for its own commands rather than a page's (Target.*, to open and
 * close a page in the background); null when it does not answer.
 */
export async function connectBrowser(devtools: string): Promise<Connection | null> {
  const response = await fetch(`${devtools}/json/version`, { signal: AbortSignal.timeout(TIMEOUT_MS) });
  const { webSocketDebuggerUrl } = (await response.json()) as { webSocketDebuggerUrl?: string };
  return webSocketDebuggerUrl ? connect(webSocketDebuggerUrl) : null;
}

/** A page to send commands to. */
export interface Connection {
  /** Resolves with the command's result; rejects when the page refuses it, takes too long or is gone. */
  send: (method: string, params?: object) => Promise<unknown>;
  close: () => void;
}

/** Connects to a page (OpenPage's address). */
export async function connect(address: string): Promise<Connection> {
  const socket = new WebSocket(address, { handshakeTimeout: TIMEOUT_MS });
  const waiting = new Map<number, { resolve: (result: unknown) => void; reject: (error: Error) => void }>();
  let lastId = 0;
  const failAll = (error: Error) => {
    for (const { reject } of waiting.values()) reject(error);
    waiting.clear();
  };
  await new Promise<void>((resolve, reject) => {
    socket.once('open', resolve);
    socket.once('error', reject);
  });
  socket.on('error', failAll);
  socket.on('close', () => {
    failAll(new Error('The page is gone'));
  });
  socket.on('message', (data: Buffer) => {
    const answer = JSON.parse(data.toString('utf8')) as {
      id?: number;
      result?: unknown;
      error?: { message?: string };
    };
    const command = answer.id === undefined ? undefined : waiting.get(answer.id);
    if (!command || answer.id === undefined) return;
    waiting.delete(answer.id);
    if (answer.error) command.reject(new Error(answer.error.message ?? 'refused'));
    else command.resolve(answer.result);
  });
  return {
    send: async (method, params = {}) => {
      lastId += 1;
      const id = lastId;
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        return await new Promise((resolve, reject) => {
          waiting.set(id, { resolve, reject });
          timer = setTimeout(() => {
            reject(new Error('took too long'));
          }, TIMEOUT_MS);
          socket.send(JSON.stringify({ id, method, params }));
        });
      } catch (error) {
        throw new Error(`${method}: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
      } finally {
        clearTimeout(timer);
        waiting.delete(id);
      }
    },
    close: () => {
      socket.terminate();
    }
  };
}
