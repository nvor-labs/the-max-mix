// @vitest-environment node
/* eslint-disable unicorn/prefer-event-target -- A child process is an EventEmitter, so the stand-in is one. */
import type { ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { existsSync } from 'node:fs';
import { createServer } from 'node:http';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { runInNewContext } from 'node:vm';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WebSocketServer } from 'ws';
import { SOLOIST_KEY_PAGE } from '../../shared/src/soloist.ts';
import { silence } from './fixtures.ts';
import { Popup, popupPage, UNWATCHED_MS } from './popup.ts';

const PAGE = `https://app.countdown.build/spotify/sign-in?id=${'a1'.repeat(16)}`;

/** Programs that run until they are killed, and what each was started with. */
function programs() {
  const started: { file: string; args: string[]; env: NodeJS.ProcessEnv; child: EventEmitter; isKilled: boolean }[] =
    [];
  const start = (file: string, args: string[], env: NodeJS.ProcessEnv) => {
    const child = new EventEmitter();
    const program = { file, args, env, child, isKilled: false };
    started.push(program);
    return Object.assign(child, {
      kill: () => {
        program.isKilled = true;
        setImmediate(() => child.emit('exit', 0));
        return true;
      }
    }) as unknown as ChildProcess;
  };
  const running = () => started.filter(program => !program.isKilled).map(program => program.file);
  return { started, start, running };
}

const profileOf = (args: string[] | undefined) =>
  args?.find(arg => arg.startsWith('--user-data-dir='))?.split('=', 2)[1] ?? '';

const servers: Server[] = [];
afterEach(() => {
  vi.useRealTimers();
  for (const server of servers.splice(0)) {
    server.closeAllConnections();
    server.close();
  }
});

/** The window's DevTools port, on Spotify's page; keeps the commands and scripts it was sent, and answers a script with `value`. */
async function devtools(
  url = 'https://accounts.spotify.com/en/login?continue=secret',
  value?: object
): Promise<{ address: string; commands: string[]; scripts: string[] }> {
  const commands: string[] = [];
  const scripts: string[] = [];
  const server = createServer((_request, response) => {
    const { port } = server.address() as AddressInfo;
    response.end(
      JSON.stringify([
        {
          type: 'page',
          url,
          title: 'Login - Spotify',
          webSocketDebuggerUrl: `ws://127.0.0.1:${port}/1`
        }
      ])
    );
  });
  new WebSocketServer({ server }).on('connection', socket => {
    socket.on('message', (data: Buffer) => {
      const { id, method, params } = JSON.parse(data.toString('utf8')) as {
        id: number;
        method: string;
        params?: { expression?: string; source?: string };
      };
      const script = params?.source ?? params?.expression;
      if (script !== undefined) scripts.push(script);
      commands.push(params?.expression?.startsWith('location') ? params.expression : method);
      socket.send(JSON.stringify({ id, result: { result: { value } } }));
    });
  });
  servers.push(server);
  await new Promise<void>(resolve => {
    server.listen(0, '127.0.0.1', resolve);
  });
  return { address: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, commands, scripts };
}

/**
 * A window's DevTools port where the key is read in the background: its browser endpoint opens and closes pages
 * (Target.*), and its page list gains Spotify's page for the key, showing `key`, once a background page is opened on it.
 */
async function backgroundDevtools(
  key: string | null
): Promise<{ address: string; created: string[]; closed: string[] }> {
  const created: string[] = [];
  const closed: string[] = [];
  const server = createServer((request, response) => {
    const { port } = server.address() as AddressInfo;
    const ws = (path: string) => `ws://127.0.0.1:${port}/${path}`;
    if (request.url === '/json/version') {
      response.end(JSON.stringify({ webSocketDebuggerUrl: ws('browser') }));
      return;
    }
    const pages = [{ type: 'page', url: PAGE, title: 'Login - Spotify', webSocketDebuggerUrl: ws('1') }];
    if (created.length > closed.length) {
      pages.push({ type: 'page', url: SOLOIST_KEY_PAGE, title: 'Soloist', webSocketDebuggerUrl: ws('1') });
    }
    response.end(JSON.stringify(pages));
  });
  new WebSocketServer({ server }).on('connection', socket => {
    socket.on('message', (data: Buffer) => {
      const { id, method } = JSON.parse(data.toString('utf8')) as { id: number; method: string };
      let result: object = { result: { value: { shown: key, copied: '' } } };
      if (method === 'Target.createTarget') {
        created.push('bg');
        result = { targetId: 'bg' };
      } else if (method === 'Target.closeTarget') {
        closed.push('bg');
      }
      socket.send(JSON.stringify({ id, result }));
    });
  });
  servers.push(server);
  await new Promise<void>(resolve => {
    server.listen(0, '127.0.0.1', resolve);
  });
  return { address: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, created, closed };
}

describe('popupPage', () => {
  it('takes only the settings site’s page for a Spotify sign-in, and Spotify’s for the Soloist key', () => {
    expect(popupPage(PAGE)).toBe(PAGE);
    expect(popupPage(SOLOIST_KEY_PAGE)).toBe(SOLOIST_KEY_PAGE);
    expect(popupPage(`${PAGE}&next=https://evil.example#x`)).toBe(PAGE);
    for (const other of [
      null,
      'not an address',
      PAGE.replace('https:', 'http:'),
      PAGE.replace('countdown.build', 'countdown.build.evil.example'),
      PAGE.replace('/spotify/sign-in', '/account'),
      'https://app.countdown.build/spotify/sign-in?id=1',
      'https://developer.spotify.com/dashboard'
    ]) {
      expect(popupPage(other)).toBeNull();
    }
  });
});

describe('Popup', () => {
  it('opens a Chromium that keeps nothing, with the keyboard beside it, and says where it stands', async () => {
    const { started, start, running } = programs();
    const { address, commands } = await devtools();
    const popup = new Popup({ start, devtools: address });
    expect(await popup.status()).toBeNull();
    expect(popup.devtools).toBeNull();

    await popup.open(PAGE);
    expect(running()).toEqual(['squeekboard', 'chromium']);
    expect(started[0]?.env['GSETTINGS_BACKEND']).toBe('keyfile');
    expect(started[1]?.args).toContain(`--app=${PAGE}`);
    expect(existsSync(profileOf(started[1]?.args))).toBe(true);
    expect(popup.devtools).toBe(address);
    expect(await popup.status()).toEqual({ url: 'https://accounts.spotify.com/en/login', title: 'Login - Spotify' });
    await vi.waitFor(() => {
      expect(commands).toEqual(['Page.enable', 'Page.addScriptToEvaluateOnNewDocument', 'Runtime.evaluate']);
    });

    await popup.close();
    expect(running()).toEqual([]);
    expect(await popup.status()).toBeNull();
    await vi.waitFor(() => {
      expect(existsSync(profileOf(started[1]?.args))).toBe(false);
    });
  });

  it('has each of its pages hold a screen wake lock, asked for again as the window gets the focus', async () => {
    const { start } = programs();
    const { address, scripts } = await devtools();
    const popup = new Popup({ start, devtools: address });
    await popup.open(PAGE);
    await vi.waitFor(() => {
      expect(scripts).toHaveLength(2);
    });
    // The page that is there, and every one after it.
    const [script = '', now] = scripts;
    expect(now).toBe(script);

    const release = vi.fn(() => Promise.resolve());
    const request = vi.fn(() => Promise.resolve({ release }));
    const listeners = new Map<string, () => void>();
    const addEventListener = (type: string, listener: () => void) => listeners.set(type, listener);
    // eslint-disable-next-line sonarjs/code-eval -- the script the module sends to its own window
    runInNewContext(script, { addEventListener, navigator: { wakeLock: { request } } });
    await vi.waitFor(() => {
      expect(request).toHaveBeenCalledExactlyOnceWith('screen');
    });
    listeners.get('focus')?.();
    await vi.waitFor(() => {
      expect(request).toHaveBeenCalledTimes(2);
    });
    expect(release).toHaveBeenCalledTimes(1);
    await popup.close();
  });

  it('is gone, keyboard and all, once someone taps its cross', async () => {
    const { started, start } = programs();
    const { address } = await devtools();
    const popup = new Popup({ start, devtools: address });
    await popup.open(PAGE);
    started[1]?.child.emit('exit', 0);
    await vi.waitFor(async () => {
      expect(await popup.status()).toBeNull();
    });
    expect(started[0]?.isKilled).toBe(true);
  });

  it('has the open window go to another page, so whoever signed in there still is', async () => {
    const { started, start } = programs();
    const { address, commands } = await devtools();
    const popup = new Popup({ start, devtools: address });
    await popup.open(PAGE);
    await popup.open(SOLOIST_KEY_PAGE);
    await popup.open(SOLOIST_KEY_PAGE);
    expect(started).toHaveLength(2);
    expect(commands.filter(command => command.startsWith('location'))).toEqual([
      `location.assign("${SOLOIST_KEY_PAGE}")`
    ]);
    await popup.close();
  });

  it('has a window that does not answer gone before a new one opens', async () => {
    silence('warn');
    const { started, start, running } = programs();
    const popup = new Popup({ start, devtools: 'http://127.0.0.1:9' });
    await Promise.all([popup.open(PAGE), popup.open(SOLOIST_KEY_PAGE)]);
    expect(started).toHaveLength(4);
    expect(running()).toEqual(['squeekboard', 'chromium']);
    await popup.close();
  });

  it('answers the Soloist key its page shows', async () => {
    const { start } = programs();
    const { address } = await devtools(SOLOIST_KEY_PAGE, { shown: 'AbC1.dE2f', copied: '' });
    const popup = new Popup({ start, devtools: address });
    expect(await popup.soloistKey()).toBeNull();
    await popup.open(SOLOIST_KEY_PAGE);
    expect(await popup.soloistKey()).toBe('AbC1.dE2f');
    await popup.close();
  });

  it('reads the key off the dashboard in the background, no window shown, and surfaces it as the fallback', async () => {
    const { start } = programs();
    const { address, created, closed } = await backgroundDevtools('AbC1.dE2f');
    const popup = new Popup({ start, devtools: address });
    expect(await popup.soloistKeyInBackground()).toBeNull();

    await popup.open(PAGE);
    expect(popup.devtools).toBe(address);
    expect(await popup.soloistKeyInBackground()).toBe('AbC1.dE2f');
    expect(created).toEqual(['bg']);
    // While it reads in the background it is no window to the app or to Claude.
    expect(popup.devtools).toBeNull();
    expect(await popup.status()).toBeNull();

    // The fallback surfaces it, closing the background page it read in.
    await popup.open(SOLOIST_KEY_PAGE);
    expect(closed).toEqual(['bg']);
    expect(popup.devtools).toBe(address);
    expect(await popup.status()).not.toBeNull();
    await popup.close();
  });

  it('finds no key in the background before there is one', async () => {
    const { start } = programs();
    const { address, created } = await backgroundDevtools(null);
    const popup = new Popup({ start, devtools: address });
    await popup.open(PAGE);
    expect(await popup.soloistKeyInBackground()).toBeNull();
    expect(created).toEqual(['bg']);
    await popup.close();
  });

  it('warns once, without it, of what is on the key’s page and is no whole key', async () => {
    silence('warn');
    const { start } = programs();
    const { address } = await devtools(SOLOIST_KEY_PAGE, { shown: 'AbC1••••', copied: '' });
    const popup = new Popup({ start, devtools: address });
    await popup.open(SOLOIST_KEY_PAGE);
    expect(await popup.soloistKey()).toBeNull();
    expect(await popup.soloistKey()).toBeNull();
    expect(vi.mocked(console.warn).mock.calls).toEqual([
      ['The pop-up window: what the Soloist key page shows or copied is not a whole key']
    ]);
    await popup.close();
  });

  it('closes by itself once nobody asks after it', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { start, running } = programs();
    const { address } = await devtools();
    const popup = new Popup({ start, devtools: address });
    await popup.open(PAGE);
    vi.advanceTimersByTime(UNWATCHED_MS - 1);
    await popup.status();
    vi.advanceTimersByTime(UNWATCHED_MS - 1);
    expect(running()).toHaveLength(2);
    vi.advanceTimersByTime(1);
    await vi.waitFor(() => {
      expect(running()).toEqual([]);
    });
  });

  it('is no window when Chromium can not start', async () => {
    silence('warn');
    const { started, start } = programs();
    const popup = new Popup({ start, devtools: 'http://127.0.0.1:9' });
    await popup.open(PAGE);
    started[1]?.child.emit('error', new Error('spawn chromium ENOENT'));
    await vi.waitFor(async () => {
      expect(await popup.status()).toBeNull();
    });
    expect(console.warn).toHaveBeenCalledWith('The pop-up window: spawn chromium ENOENT');
  });
});
