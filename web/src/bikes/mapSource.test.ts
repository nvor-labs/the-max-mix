import { afterEach, describe, expect, it, vi } from 'vitest';
import { bikeMapSource } from './mapSource';

const TILES = {
  url: 'https://api.countdown.build/api/devices/bikes/map',
  headers: new Headers({ Authorization: 'Bearer device-secret' })
};

afterEach(() => {
  vi.unstubAllGlobals();
});

/**
 * A fetch that answers each range read with those bytes (206), and keeps what it was asked with. `refusals` are the
 * statuses it answers its first reads with instead, in turn.
 */
function stubFetch(refusals: number[] = []) {
  const fetch = vi.fn<typeof globalThis.fetch>(() => {
    const refusal = refusals.shift();
    return Promise.resolve(
      refusal === undefined
        ? new Response(new Uint8Array(16), {
            status: 206,
            headers: { 'Content-Range': 'bytes 0-15/2310823', 'Content-Length': '16', ETag: '"cut-2"' }
          })
        : new Response(null, { status: refusal })
    );
  });
  vi.stubGlobal('fetch', fetch);
  return fetch;
}

/** Who each read was made as, in turn. */
const bearers = (fetch: ReturnType<typeof stubFetch>) =>
  fetch.mock.calls.map(([, init]) => new Headers(init?.headers).get('Authorization'));

/** The kiosk's extract with a token to ask for: each of `tokens` in turn ('' for none). */
function tilesWithToken(tokens: string[]) {
  const token = vi.fn<(options?: { refresh?: boolean }) => Promise<string>>(() =>
    Promise.resolve(tokens.shift() ?? '')
  );
  return { tiles: { ...TILES, token }, token };
}

/** Reads 16 bytes of the extract from `offset` through `source`. */
function readRange(source: ReturnType<typeof bikeMapSource>, offset = 0) {
  return source.getBytes(offset, 16);
}

/** Reads the extract's first 16 bytes, as pmtiles reads its header. */
function readFirstBytes() {
  return bikeMapSource(TILES).getBytes(0, 16);
}

describe('bikeMapSource', () => {
  // Chromium otherwise checks a part of the extract it keeps with If-Range, and when countdown-server has cut a new
  // one since, it answers the whole extract (200), which pmtiles refuses for a range read: the map stays blank.
  it("reads each range from countdown-server, never from the browser's cache", async () => {
    const fetch = stubFetch();

    await readFirstBytes();

    const [url, init] = fetch.mock.calls[0] ?? [];
    expect(url).toBe(TILES.url);
    expect(init?.cache).toBe('no-store');
  });

  it('reads with the device secret and asks for only the bytes it needs', async () => {
    const fetch = stubFetch();

    await readFirstBytes();

    const headers = new Headers(fetch.mock.calls[0]?.[1]?.headers);
    expect(headers.get('Authorization')).toBe('Bearer device-secret');
    expect(headers.get('Range')).toBe('bytes=0-15');
  });

  it("reads with the kiosk's token in the secret's place, asked for anew before each range", async () => {
    const fetch = stubFetch();
    const { tiles, token } = tilesWithToken(['a-token', 'the-next-token']);
    const source = bikeMapSource(tiles);

    await readRange(source);
    await readRange(source, 16);

    expect(bearers(fetch)).toEqual(['Bearer a-token', 'Bearer the-next-token']);
    expect(token.mock.calls).toEqual([[], []]);
    const [url, init] = fetch.mock.calls[1] ?? [];
    expect(url).toBe(TILES.url);
    expect(init?.cache).toBe('no-store');
    expect(new Headers(init?.headers).get('Range')).toBe('bytes=16-31');
    // The extract's own headers, which tell one device's map from another's (sameTiles), are left as they were.
    expect(TILES.headers.get('Authorization')).toBe('Bearer device-secret');
  });

  it('reads a range once more, with a new token, when the server refuses the one it had', async () => {
    const fetch = stubFetch([401]);
    const { tiles, token } = tilesWithToken(['an-old-token', 'a-new-token']);

    const read = await readRange(bikeMapSource(tiles));

    expect(read.data.byteLength).toBe(16);
    expect(bearers(fetch)).toEqual(['Bearer an-old-token', 'Bearer a-new-token']);
    expect(token.mock.calls).toEqual([[], [{ refresh: true }]]);
  });

  // The wording is pmtiles' own: the retries go by it, so a pmtiles that words it otherwise fails here.
  it('reads a range refused with the new token too with the secret, whose refusal is final', async () => {
    const fetch = stubFetch([401, 401, 401]);
    const { tiles } = tilesWithToken(['an-old-token', 'a-new-token']);

    await expect(readRange(bikeMapSource(tiles))).rejects.toThrow('Bad response code: 401');
    expect(bearers(fetch)).toEqual(['Bearer an-old-token', 'Bearer a-new-token', 'Bearer device-secret']);
  });

  it('reads with the secret while the kiosk has no token, and once more with it when a refused token has no successor', async () => {
    const fetch = stubFetch([401, 401]);
    const { tiles, token } = tilesWithToken(['', 'an-old-token', '']);
    const source = bikeMapSource(tiles);

    // No token: the secret, and a refusal of that is final.
    await expect(readRange(source)).rejects.toThrow('Bad response code: 401');
    expect(token).toHaveBeenCalledTimes(1);
    await readRange(source);

    expect(bearers(fetch)).toEqual(['Bearer device-secret', 'Bearer an-old-token', 'Bearer device-secret']);
  });

  it('asks for no new token when the server fails some other way', async () => {
    const fetch = stubFetch([503]);
    const { tiles, token } = tilesWithToken(['a-token']);

    await expect(readRange(bikeMapSource(tiles))).rejects.toThrow('Bad response code: 503');
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(token).toHaveBeenCalledTimes(1);
  });

  it('sends each of two ranges read at once with the token it asked for', async () => {
    const fetch = stubFetch();
    // The second read's token arrives first.
    const waits = [20, 0];
    const answers = ['a-token', 'the-next-token'];
    const token = vi.fn(() => {
      const [wait, answer] = [waits.shift() ?? 0, answers.shift() ?? ''];
      return new Promise<string>(resolve => {
        setTimeout(() => {
          resolve(answer);
        }, wait);
      });
    });
    const source = bikeMapSource({ ...TILES, token });

    await Promise.all([readRange(source), readRange(source, 16)]);

    const sent = fetch.mock.calls.map(([, init]) => {
      const headers = new Headers(init?.headers);
      return [headers.get('Range'), headers.get('Authorization')];
    });
    expect(sent).toEqual([
      ['bytes=16-31', 'Bearer the-next-token'],
      ['bytes=0-15', 'Bearer a-token']
    ]);
  });
});
