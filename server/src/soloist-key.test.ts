// @vitest-environment node
import { createServer } from 'node:http';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WebSocketServer } from 'ws';
import { SOLOIST_KEY_PAGE } from '../../shared/src/soloist.ts';
import { silence } from './fixtures.ts';
import { readSoloistKey, saveSoloistKey } from './soloist-key.ts';

const KEY = `spak_${'AbC1-de_'.repeat(5)}`;
const servers: Server[] = [];
afterEach(() => {
  vi.unstubAllGlobals();
  for (const server of servers.splice(0)) {
    server.closeAllConnections();
    server.close();
  }
});

/** A browser on the page at `url`, with these words on it, and what was copied there. */
async function browser(url: string, words: string[], copied = ''): Promise<string> {
  const server = createServer((_request, response) => {
    const { port } = server.address() as AddressInfo;
    response.end(
      JSON.stringify([{ type: 'page', url, title: 'Soloist', webSocketDebuggerUrl: `ws://127.0.0.1:${port}/1` }])
    );
  });
  new WebSocketServer({ server }).on('connection', socket => {
    socket.on('message', (data: Buffer) => {
      const { id, params } = JSON.parse(data.toString('utf8')) as { id: number; params?: { expression?: string } };
      const value = params?.expression?.includes('clipboard') ? copied : words;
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
  it('finds the key on the page, or the one its Copy button copied', async () => {
    expect(await readSoloistKey(await browser(SOLOIST_KEY_PAGE, ['Your', 'key:', KEY]))).toBe(KEY);
    expect(await readSoloistKey(await browser(SOLOIST_KEY_PAGE, ['spak_AbC1••••'], ` ${KEY}\n`))).toBe(KEY);
  });

  it('takes no key shown in part, and nothing else that was copied', async () => {
    const parts = ['spak_AbC1••••', `${KEY}...`, 'spak_AbC1', KEY.replace('spak_', '')];
    expect(await readSoloistKey(await browser(SOLOIST_KEY_PAGE, parts, 'a password'))).toBeNull();
  });

  it.each([
    'https://developer.spotify.com/documentation/soloist',
    'https://accounts.spotify.com/dashboard',
    'https://developer.spotify.com.evil.example/dashboard/soloist'
  ])('looks only at Spotify’s dashboard, not %s', async url => {
    expect(await readSoloistKey(await browser(url, [KEY], KEY))).toBeNull();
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
