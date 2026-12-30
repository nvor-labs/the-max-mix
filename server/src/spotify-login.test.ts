import { createServer } from 'node:http';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createContext, runInContext } from 'node:vm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WebSocketServer } from 'ws';
import { silence } from './fixtures.ts';
import { didPressKey, takeLogin, typeLogin } from './spotify-login.ts';
import type { LoginKind } from './spotify-login.ts';

const LOGIN = 'https://accounts.spotify.com/en/login';
const EMAIL_BOX = '<input id="username" type="text" autocomplete="section-login username">';
const CODE_BOX = '<input type="text" autocomplete="one-time-code">';
const LEFT: Record<LoginKind, string> = { email: 'Ada.L+1@example.com', code: '492057' };

const servers: Server[] = [];
beforeEach(() => {
  // jsdom lays nothing out; `hidden` stands for whatever keeps a box out of sight.
  HTMLElement.prototype.checkVisibility = function isVisible(this: HTMLElement) {
    return !this.hidden;
  };
});
afterEach(() => {
  vi.unstubAllGlobals();
  document.body.replaceChildren();
  for (const server of servers.splice(0)) {
    server.closeAllConnections();
    server.close();
  }
});

/**
 * A browser on a page of this HTML, which runs what it is sent there and types its keys into the box in focus. `onKey`
 * hears each key once it is typed, for a page that does something with it.
 */
async function browser(
  html: string,
  { url = LOGIN, onKey }: { url?: string; onKey?: (page: { location: URL }) => void } = {}
) {
  document.body.innerHTML = html;
  const page = { document, location: new URL(url) };
  createContext(page);
  const pressed: string[] = [];
  const type = ({ type: event, key, text = '' }: { type: string; key: string; text?: string }) => {
    if (event === 'keyUp') return;
    pressed.push(key);
    const box = document.activeElement;
    if (box instanceof HTMLInputElement) {
      const isSelected = box.selectionStart === 0 && box.selectionEnd === box.value.length;
      if (key === 'Backspace') box.value = box.value.slice(0, -1);
      else if (key !== 'Enter') box.value = (isSelected ? '' : box.value) + text;
    }
    onKey?.(page);
  };
  const server = createServer((_request, response) => {
    const { port } = server.address() as AddressInfo;
    response.end(JSON.stringify([{ type: 'page', url, title: '', webSocketDebuggerUrl: `ws://127.0.0.1:${port}/1` }]));
  });
  new WebSocketServer({ server }).on('connection', socket => {
    socket.on('message', (data: Buffer) => {
      const { id, method, params } = JSON.parse(data.toString('utf8')) as {
        id: number;
        method: string;
        params: { expression: string; type: string; key: string; text?: string };
      };
      let value: unknown;
      if (method === 'Input.dispatchKeyEvent') type(params);
      // eslint-disable-next-line sonarjs/code-eval -- The script typeLogin sends, as a browser runs it.
      else value = runInContext(params.expression, page);
      socket.send(JSON.stringify({ id, result: { result: { value } } }));
    });
  });
  servers.push(server);
  await new Promise<void>(resolve => {
    server.listen(0, '127.0.0.1', resolve);
  });
  return { devtools: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, pressed };
}

const take = vi.fn((kind: LoginKind) => Promise.resolve<string | null>(LEFT[kind]));
const typedIn = (index = 0) => document.querySelectorAll('input')[index]?.value;

describe('typeLogin', () => {
  beforeEach(() => {
    take.mockClear();
  });

  it.each([
    ['email', EMAIL_BOX],
    ['email', '<input type="email">'],
    ['code', CODE_BOX]
  ] as const)('types the %s into its box and presses Enter: %s', async (box, html) => {
    const { devtools, pressed } = await browser(html);
    expect(await typeLogin(devtools, take)).toEqual({ box, typed: true });
    expect(take).toHaveBeenCalledExactlyOnceWith(box);
    expect(typedIn()).toBe(LEFT[box]);
    expect(pressed).toEqual([...LEFT[box].split(/(?!^)/), 'Enter']);
  });

  it('types over what is in the box, as after a code Spotify did not take', async () => {
    const { devtools } = await browser(CODE_BOX.replace('>', ' value="111111">'));
    await typeLogin(devtools, take);
    expect(typedIn()).toBe(LEFT.code);
  });

  it('leaves the box alone until the phone has left something for it', async () => {
    const { devtools, pressed } = await browser(EMAIL_BOX);
    take.mockResolvedValueOnce(null);
    expect(await typeLogin(devtools, take)).toEqual({ box: 'email', typed: false });
    expect(pressed).toEqual([]);
    // Not in focus either, which would bring the keyboard up.
    expect(document.activeElement).toBe(document.body);
  });

  it.each([
    ['a password to type', `${EMAIL_BOX}<input type="password">`],
    ['a box for something else', '<input type="text" name="captcha">'],
    ['no box that can be typed in', `${CODE_BOX.replace('>', ' disabled>')}${CODE_BOX.replace('>', ' hidden>')}`],
    ['no box', '<button>Try again</button>']
  ])('takes and types nothing on a page with %s', async (_what, html) => {
    const { devtools, pressed } = await browser(html);
    expect(await typeLogin(devtools, take)).toEqual({ box: null, typed: false });
    expect(take).not.toHaveBeenCalled();
    expect(pressed).toEqual([]);
  });

  it.each([
    'https://accounts.google.com/login',
    'https://www.spotify.com/login',
    'https://accounts.spotify.com.evil.example/login',
    LOGIN.replace('https:', 'http:')
  ])('types nothing on any site but Spotify’s login: %s', async url => {
    const { devtools, pressed } = await browser(EMAIL_BOX, { url });
    expect(await typeLogin(devtools, take)).toEqual({ box: null, typed: false });
    expect(await didPressKey(devtools, '1')).toBe(false);
    expect(take).not.toHaveBeenCalled();
    expect(pressed).toEqual([]);
  });

  it('stops as soon as the page has gone to another site', async () => {
    const { devtools, pressed } = await browser(CODE_BOX, {
      onKey: page => {
        page.location = new URL('https://accounts.google.com/');
      }
    });
    expect(await typeLogin(devtools, take)).toEqual({ box: 'code', typed: false });
    expect(pressed).toEqual(['4']);
  });

  it('follows a page with a box for each digit, which goes on by itself after the last', async () => {
    const { devtools, pressed } = await browser(CODE_BOX.repeat(6), {
      onKey: () => {
        const box = document.activeElement;
        const next = box?.nextElementSibling;
        if (next instanceof HTMLElement) next.focus();
        else if (box instanceof HTMLElement) box.blur();
      }
    });
    expect(await typeLogin(devtools, take)).toEqual({ box: 'code', typed: true });
    expect([0, 1, 2, 3, 4, 5].map(index => typedIn(index)).join('')).toBe(LEFT.code);
    expect(pressed).not.toContain('Enter');
  });
});

describe('didPressKey', () => {
  it('types one key at a time in the box for the code', async () => {
    const { devtools, pressed } = await browser(CODE_BOX);
    for (const key of ['4', '8', 'Backspace', '9', 'Enter'] as const) {
      // eslint-disable-next-line no-await-in-loop
      expect(await didPressKey(devtools, key)).toBe(true);
    }
    expect(typedIn()).toBe('49');
    expect(pressed.at(-1)).toBe('Enter');
  });

  it('types in no other box', async () => {
    const { devtools, pressed } = await browser(EMAIL_BOX);
    expect(await didPressKey(devtools, '4')).toBe(false);
    expect(pressed).toEqual([]);
  });
});

/** Has countdown-server answer with this. */
function answers(response: Response) {
  const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(response);
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

describe('takeLogin', () => {
  const device = { server: 'https://api.countdown.build', secret: 'ab'.repeat(32) };
  it.each(['email', 'code'] as const)('takes the %s from countdown-server as the kiosk', async kind => {
    const fetchMock = answers(Response.json({ [kind]: LEFT[kind] }));
    expect(await takeLogin(device, kind)).toBe(LEFT[kind]);
    const [url, init] = fetchMock.mock.calls[0] ?? [];
    expect(url).toEqual(new URL(`https://api.countdown.build/api/devices/spotify/login-${kind}`));
    expect(init).toMatchObject({ headers: { Authorization: `Bearer ${device.secret}` }, redirect: 'error' });
  });

  it('has none while the phone has left none, or the server can not be reached', async () => {
    silence('warn');
    answers(new Response(null, { status: 404 }));
    expect(await takeLogin(device, 'code')).toBeNull();
    vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockRejectedValue(new Error('offline')));
    expect(await takeLogin(device, 'code')).toBeNull();
    expect(console.warn).not.toHaveBeenCalled();
    answers(new Response(null, { status: 500 }));
    expect(await takeLogin(device, 'code')).toBeNull();
    expect(console.warn).toHaveBeenCalledExactlyOnceWith('No Spotify code: countdown-server answered 500');
  });

  it.each([
    ['code', '4920571'],
    ['code', '49205\n'],
    ['email', 'ada@example.com\n'],
    ['email', 'ada'],
    ['email', 42]
  ] as const)('types nothing that is no %s', async (kind, value) => {
    answers(Response.json({ [kind]: value }));
    expect(await takeLogin(device, kind)).toBeNull();
  });
});
