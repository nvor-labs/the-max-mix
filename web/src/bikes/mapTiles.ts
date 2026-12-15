// Where the Bikes tab's map reads its tiles: the kiosk's own map extract, a PMTiles archive countdown-server cuts round
// its bike-share position and serves it with HTTP range requests, which MapLibre's pmtiles protocol reads by.

import { getBikesMapUrl } from '../../../vendor/countdown-api/src/countdown_api/client';
import { deviceCredentials } from '../countdown/registration';
import { countdownApi } from '../countdown/server';

/** A map extract to read, and the headers each of its range requests is sent with. */
export interface MapTiles {
  url: string;
  headers: Headers;
}

/**
 * The kiosk's map extract: getBikesMap (GET /api/devices/bikes/map) with the device secret, or null when the kiosk
 * isn't registered, and the tab draws its pins on the plain ground. Until countdown-server has cut the extract it
 * answers 404, and the map stays empty under the pins until it reads the extract again (toyMap's RETRY_FIRST_MS). A build
 * that sets VITE_COUNTDOWN_CONFIG=mock reads a local extract instead, VITE_BIKE_MAP_TILES, or none.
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
    headers: new Headers({ Authorization: `Bearer ${credentials.secret}` })
  };
}

/** Whether two lookups name the same extract, read the same way: the map need not be drawn again for the second. */
export function sameTiles(first: MapTiles | null, second: MapTiles | null): boolean {
  return first === null || second === null
    ? first === second
    : first.url === second.url && first.headers.get('Authorization') === second.headers.get('Authorization');
}
