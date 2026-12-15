// MapLibre drawing the kiosk's map extract in the toy-town style, still: the Bikes tab's map and the scooters card's.
// Only the two maps' lazily loaded modules import it, so MapLibre costs the rest of the app nothing.
import { addProtocol, Map as MapLibreMap, setWorkerUrl } from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import { PMTiles, Protocol } from 'pmtiles';
import { bikeMapSource } from '../../bikes/mapSource';
import { glyphsUrl, MAP_SOURCE, toyMapStyle } from '../../bikes/mapStyle';
import type { MapTiles } from '../../bikes/mapTiles';
import { MAP_WORKER_URL } from '../../bikes/mapWorker';
import type { LatLon } from '../../dashboard/props';
import { debugLog } from '../../utils/debugLog';
import { errorMessage } from '../../utils/errorMessage';

// One pmtiles protocol for the page, which each extract is added to (by its URL) before a map reads it, and MapLibre's
// worker, set once with it.
const protocol = new Protocol();
let registered = false;

/**
 * How long a map waits before it reads its extract again when it couldn't (a network blip as the kiosk starts, or a new
 * kiosk whose extract countdown-server hasn't cut yet): the first wait, doubled each time it fails again, up to the
 * last.
 */
export const RETRY_FIRST_MS = 30_000;
export const RETRY_LAST_MS = 10 * 60_000;

/**
 * A map of `tiles` in `container`, centred on `center` at `zoom`, that doesn't move or follow its box's size by
 * itself; or null where it can't be drawn (no WebGL), and the pins stand on the plain ground, where they would be on it.
 * When its extract fails to load it reads it again after a while (RETRY_FIRST_MS), until the map is removed.
 */
export function drawToyMap(container: HTMLElement, tiles: MapTiles, center: LatLon, zoom: number): MapLibreMap | null {
  if (!registered) {
    setWorkerUrl(MAP_WORKER_URL);
    addProtocol('pmtiles', protocol.tile);
    registered = true;
  }
  protocol.add(new PMTiles(bikeMapSource(tiles)));
  let map: MapLibreMap;
  try {
    map = new MapLibreMap({
      container,
      style: toyMapStyle(tiles.url, glyphsUrl()),
      center: [center.longitude, center.latitude],
      zoom,
      interactive: false,
      trackResize: false,
      attributionControl: false,
      fadeDuration: 0
    });
  } catch (caught) {
    debugLog('warn', 'bikes', `Could not draw the map: ${errorMessage(caught)}`);
    return null;
  }
  let failures = 0;
  let retry: ReturnType<typeof setTimeout> | undefined;
  map.on('error', event => {
    debugLog('warn', 'bikes', `The map: ${errorMessage(event.error)}`);
    // MapLibre names the source an error came from, and doesn't report the reads it cancels.
    if (retry !== undefined || (event as { sourceId?: unknown }).sourceId !== MAP_SOURCE) return;
    const wait = Math.min(RETRY_FIRST_MS * 2 ** failures, RETRY_LAST_MS);
    failures++;
    retry = setTimeout(() => {
      retry = undefined;
      // A new reader: pmtiles keeps a failed read of the extract's header for good, and MapLibre doesn't load a source
      // that failed again, so the style is drawn afresh (not compared with the one it has, which would change nothing).
      protocol.add(new PMTiles(bikeMapSource(tiles)));
      map.setStyle(toyMapStyle(tiles.url, glyphsUrl()), { diff: false });
    }, wait);
  });
  map.once('remove', () => {
    clearTimeout(retry);
  });
  return map;
}
