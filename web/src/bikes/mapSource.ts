// How the Bikes tab's map reads its extract: pmtiles' FetchSource, made to skip the browser's cache. Only toyMap's
// lazily loaded module imports it, so pmtiles costs the rest of the app nothing.
import { FetchSource } from 'pmtiles';
import type { MapTiles } from './mapTiles';

/**
 * A source for the extract at `tiles` whose range reads skip the browser's cache (no-store). The extract's URL stays the
 * same when countdown-server cuts a new one. Chromium checks the part of the old cut it kept with If-Range, gets the
 * whole new cut back (200), and passes that on; pmtiles refuses it for a range read, and the map stays blank until the
 * page loads again. countdown-server asks for each use to be checked anyway (no-cache), so the cache saves little.
 * pmtiles reads with no-store when chromeWindowsNoCache is set, its own way round the same bug on Windows.
 */
export function bikeMapSource(tiles: MapTiles): FetchSource {
  const source = new FetchSource(tiles.url, tiles.headers);
  source.chromeWindowsNoCache = true;
  return source;
}
