import { afterEach, describe, expect, it, vi } from 'vitest';
import { bikeMapSource } from './mapSource';

const TILES = {
  url: 'https://api.countdown.build/api/devices/bikes/map',
  headers: new Headers({ Authorization: 'Bearer device-secret' })
};

afterEach(() => {
  vi.unstubAllGlobals();
});

/** A fetch that answers each range read with those bytes (206), and keeps what it was asked with. */
function stubFetch() {
  const fetch = vi.fn<typeof globalThis.fetch>(() =>
    Promise.resolve(
      new Response(new Uint8Array(16), {
        status: 206,
        headers: { 'Content-Range': 'bytes 0-15/2310823', 'Content-Length': '16', ETag: '"cut-2"' }
      })
    )
  );
  vi.stubGlobal('fetch', fetch);
  return fetch;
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
});
