// How the Bikes tab's map reads its extract: pmtiles' FetchSource, made to skip the browser's cache, and to read the
// kiosk's own extract with its access token. Only toyMap's lazily loaded module imports it, so pmtiles costs the rest of
// the app nothing.
import { FetchSource } from 'pmtiles';
import type { RangeResponse } from 'pmtiles';
import type { MapTiles } from './mapTiles';

/** What FetchSource throws for a range request the server refused as its bearer (401): pmtiles' own message. */
const REFUSED = 'Bad response code: 401';

/** Whether a range request's error is a refusal of `token`, which another bearer may get past. */
const isRefused = (error: unknown, token: string) =>
  token !== '' && error instanceof Error && error.message === REFUSED;

/**
 * A FetchSource that asks for the kiosk's access token before each range request and sends it as the bearer, in place
 * of the device secret in the extract's headers, which a request goes with while there is no token. A request refused
 * with a token (401) is made once more with a new one, as the server may have stopped taking the one the Pi kept (the
 * map reads its tiles over hours, and a token lasts one), and then with the secret, as the kiosk's other calls are
 * (registration.ts's kioskClient).
 */
class TokenSource extends FetchSource {
  private readonly headers: Headers;
  private readonly token: NonNullable<MapTiles['token']>;

  constructor(url: string, headers: Headers, token: NonNullable<MapTiles['token']>) {
    super(url, headers);
    this.headers = headers;
    this.token = token;
  }

  /** One range request as `token`, or with the extract's own headers when it is empty. */
  private getBytesAs(
    token: string,
    offset: number,
    length: number,
    signal?: AbortSignal,
    etag?: string
  ): Promise<RangeResponse> {
    const headers = new Headers(this.headers);
    if (token) headers.set('Authorization', `Bearer ${token}`);
    // FetchSource copies its headers as a request starts, before it first waits, so these are this request's alone.
    this.setHeaders(headers);
    return super.getBytes(offset, length, signal, etag);
  }

  override async getBytes(offset: number, length: number, signal?: AbortSignal, etag?: string): Promise<RangeResponse> {
    const token = await this.token();
    try {
      return await this.getBytesAs(token, offset, length, signal, etag);
    } catch (error) {
      if (!isRefused(error, token)) throw error;
    }
    const newToken = await this.token({ refresh: true });
    try {
      return await this.getBytesAs(newToken, offset, length, signal, etag);
    } catch (error) {
      if (!isRefused(error, newToken)) throw error;
      return this.getBytesAs('', offset, length, signal, etag);
    }
  }
}

/**
 * A source for the extract at `tiles` whose range reads skip the browser's cache (no-store). The extract's URL stays the
 * same when countdown-server cuts a new one. Chromium checks the part of the old cut it kept with If-Range, gets the
 * whole new cut back (200), and passes that on; pmtiles refuses it for a range read, and the map stays blank until the
 * page loads again. countdown-server asks for each use to be checked anyway (no-cache), so the cache saves little.
 * pmtiles reads with no-store when chromeWindowsNoCache is set, its own way round the same bug on Windows.
 */
export function bikeMapSource(tiles: MapTiles): FetchSource {
  const source = tiles.token
    ? new TokenSource(tiles.url, tiles.headers, tiles.token)
    : new FetchSource(tiles.url, tiles.headers);
  source.chromeWindowsNoCache = true;
  return source;
}
