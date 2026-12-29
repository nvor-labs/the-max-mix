// Where the Bikes tab's map reads its tiles: the kiosk's own map extract, a PMTiles archive countdown-server cuts round
// its bike-share position and serves it with HTTP range requests, which MapLibre's pmtiles protocol reads by.

import { getBikesMapUrl } from '../../../vendor/countdown-api/src/countdown_api/client';
import { deviceCredentials, kioskAccessToken } from '../countdown/registration';
import { countdownApi } from '../countdown/server';

/** A map extract to read, and what each of its range requests is sent with. */
export interface MapTiles {
  url: string;
  /** The headers of each range request: for the kiosk's own extract, its device secret as the bearer. */
  headers: Headers;
  /**
   * The kiosk's access token, asked before each range request and sent as the bearer in the secret's place; with
   * `refresh`, a new one, for a request whose token was refused (401). An empty string when the kiosk has none, and the
   * request goes with `headers` as they are. A local extract has none.
   */
  token?: (options?: { refresh?: boolean }) => Promise<string>;
}

/**
 * The kiosk's map extract: getBikesMap (GET /api/devices/bikes/map) with the kiosk's access token, or its device secret
 * while it has none (mapSource.ts), or null when the kiosk isn't registered, and the tab draws its pins on the plain
 * ground. Until countdown-server has cut the extract it answers 404, and the map stays empty under the pins until it
 * reads the extract again (toyMap's RETRY_FIRST_MS). A build that sets VITE_COUNTDOWN_CONFIG=mock reads a local extract
 * instead, VITE_BIKE_MAP_TILES, or none.
 */
export function bikeMapTiles(): MapTiles | null {
  if (import.meta.env.VITE_COUNTDOWN_CONFIG === 'mock') {
    const local = import.meta.env.VITE_BIKE_MAP_TILES;
    return local ? { url: local, headers: new Headers() } : null;
  }
  const server = countdownApi();
  const credentials = deviceCredentials();
  if (!server || !credentials) return null;
  return {
    url: getBikesMapUrl(server).href,
    headers: new Headers({ Authorization: `Bearer ${credentials.secret}` }),
    token: kioskAccessToken
  };
}

/**
 * Whether two lookups name the same extract, read as the same device (its secret: a token changes by the hour, and the
 * map is the same one): the map need not be drawn again for the second.
 */
export function sameTiles(first: MapTiles | null, second: MapTiles | null): boolean {
  return first === null || second === null
    ? first === second
    : first.url === second.url && first.headers.get('Authorization') === second.headers.get('Authorization');
}
