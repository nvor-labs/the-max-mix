import { createServer } from 'node:http';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createContext, runInContext } from 'node:vm';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WebSocketServer } from 'ws';
import { SOLOIST_KEY_PAGE } from '../../shared/src/soloist.ts';
import { silence } from './fixtures.ts';
import { readSoloistKey, saveSoloistKey } from './soloist-key.ts';

const KEY = `spak_${'AbC1-de_'.repeat(5)}`;
const TERMS = 'https://www.spotify.com/legal/end-user-agreement/';
const NOTHING = { key: null, isUnrecognised: false };
const UNRECOGNISED = { key: null, isUnrecognised: true };

/** What a page's scripts run in. */
interface Page {
  document: Document;
  location: URL;
  navigator: object;
}

const servers: Server[] = [];
afterEach(() => {
  vi.unstubAllGlobals();
  document.body.replaceChildren();
  for (const server of servers.splice(0)) {
    server.closeAllConnections();
    server.close();
  }
});

/** Has this page be the one at `url`, showing `key` as Spotify's does, or no key; its Copy button copies `copied`. */
function spotifyPage(key: string | null, { url = SOLOIST_KEY_PAGE, copied = key ?? '' } = {}) {
  const writeText = vi.fn<(text: string) => Promise<void>>().mockResolvedValue();
  const clipboard = { writeText };
  const page: Page = { document, location: new URL(url), navigator: { clipboard } };
  createContext(page);
  const shown = key === null ? '' : `<code>${key}</code>`;
  document.body.innerHTML = `<code>npm start</code><section aria-labelledby="soloist-key-heading">
    <h2 id="soloist-key-heading">Your API key</h2>${shown}</section>`;
  return { page, copy: () => clipboard.writeText(copied), writeText };
}

/** A browser with windows on these pages, the one used last first, that runs what it is sent in `page`. */
async function browser(page: Page, ...urls: string[]): Promise<string> {
  const server = createServer((_request, response) => {
    const { port } = server.address() as AddressInfo;
    response.end(
      JSON.stringify(
        urls.map(url => ({ type: 'page', url, title: '', webSocketDebuggerUrl: `ws://127.0.0.1:${port}/1` }))
      )
    );
  });
  new WebSocketServer({ server }).on('connection', socket => {
    socket.on('message', (data: Buffer) => {
      const { id, params } = JSON.parse(data.toString('utf8')) as { id: number; params: { expression: string } };
      // eslint-disable-next-line sonarjs/code-eval -- The script readSoloistKey sends, as a browser runs it.
      const value: unknown = runInContext(params.expression, page);
      socket.send(JSON.stringify({ id, result: { result: { value } } }));
    });
  });
  servers.push(server);
  await new Promise<void>(resolve => {
    server.listen(0, '127.0.0.1', resolve);
  });
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

describe('readSoloistKey', () => {
  it.each([KEY, 'AbC1dE2f'.repeat(5), 'spak_AbC1.dE2f+gH3/iJ4=', 'short-key'])(
    'takes the key the page shows, whatever it looks like: %s',
    async key => {
      const { page } = spotifyPage(key);
      expect(await readSoloistKey(await browser(page, SOLOIST_KEY_PAGE))).toEqual({ key, isUnrecognised: false });
    }
  );

  it('finds no key before there is one', async () => {
    const { page } = spotifyPage(null);
    expect(await readSoloistKey(await browser(page, SOLOIST_KEY_PAGE))).toEqual(NOTHING);
  });

  it.each(['spak_AbC1••••', 'spak_AbC1****', 'spak_AbC1...', 'spak_AbC1…', 'Not a key'])(
    'takes no key shown in part, and says so: %s',
    async shown => {
      const { page } = spotifyPage(shown);
      expect(await readSoloistKey(await browser(page, SOLOIST_KEY_PAGE))).toEqual(UNRECOGNISED);
    }
  );

  it.each(['spak_AbC1••••', null])('takes what the page’s Copy button copies when it shows %s', async shown => {
    const { page, copy, writeText } = spotifyPage(shown, { copied: 'AbC1.dE2f' });
    const devtools = await browser(page, SOLOIST_KEY_PAGE);
    await readSoloistKey(devtools);
    await readSoloistKey(devtools);
    await copy();
    expect(writeText).toHaveBeenCalledExactlyOnceWith('AbC1.dE2f');
    expect(await readSoloistKey(devtools)).toEqual({ key: 'AbC1.dE2f', isUnrecognised: false });
  });

  it('leaves alone what is copied on another page of the dashboard', async () => {
    const { page, copy } = spotifyPage(null, { copied: 'a-client-secret' });
    const devtools = await browser(page, SOLOIST_KEY_PAGE);
    await readSoloistKey(devtools);
    page.location = new URL('https://developer.spotify.com/dashboard/an-app');
    await copy();
    page.location = new URL(SOLOIST_KEY_PAGE);
    expect(await readSoloistKey(devtools)).toEqual(NOTHING);
  });

  it('finds the key page behind a window opened from it', async () => {
    const { page } = spotifyPage(KEY);
    expect(await readSoloistKey(await browser(page, TERMS, SOLOIST_KEY_PAGE))).toEqual({
      key: KEY,
      isUnrecognised: false
    });
  });

  it.each([
    'https://developer.spotify.com/documentation/soloist',
    'https://developer.spotify.com/dashboard/an-app',
    'https://accounts.spotify.com/dashboard/soloist',
    'https://developer.spotify.com.evil.example/dashboard/soloist'
  ])('looks only at Spotify’s page for the key, not %s', async url => {
    const { page } = spotifyPage(KEY, { url });
    expect(await readSoloistKey(await browser(page, url))).toEqual(NOTHING);
    // Nor when the window went there since it was asked where it is.
    expect(await readSoloistKey(await browser(page, SOLOIST_KEY_PAGE))).toEqual(NOTHING);
  });
});

describe('saveSoloistKey', () => {
  const device = { server: 'https://api.countdown.build', secret: 'ab'.repeat(32) };

  it('sends it to countdown-server as the kiosk', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status: 204 }));
    vi.stubGlobal('fetch', fetchMock);
    expect(await saveSoloistKey(device, KEY)).toBe('saved');
    const [url, init] = fetchMock.mock.calls[0] ?? [];
    expect(url).toEqual(new URL('https://api.countdown.build/api/devices/soloist/key'));
    expect(init).toMatchObject({ method: 'PUT', body: JSON.stringify({ api_key: KEY }) });
    expect(new Headers(init?.headers).get('Authorization')).toBe(`Bearer ${device.secret}`);
  });

  it('says when it was not saved, without the key', async () => {
    silence('warn');
    vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockResolvedValueOnce(new Response(null, { status: 404 })));
    expect(await saveSoloistKey(device, KEY)).toBe('failed');
    vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockRejectedValue(new Error(KEY)));
    expect(await saveSoloistKey(device, KEY)).toBe('failed');
    expect(JSON.stringify(vi.mocked(console.warn).mock.calls)).not.toContain('spak_');
  });
});
