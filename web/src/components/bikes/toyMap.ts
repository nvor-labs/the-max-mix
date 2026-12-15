// MapLibre drawing the kiosk's map extract in the toy-town style, still: the Bikes tab's map and the scooters card's.
// Only the two maps' lazily loaded modules import it, so MapLibre costs the rest of the app nothing.
import { addProtocol, Map as MapLibreMap, setWorkerUrl } from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import { PMTiles, Protocol } from 'pmtiles';
import { bikeMapSource } from '../../bikes/mapSource';
import { glyphsUrl, toyMapStyle } from '../../bikes/mapStyle';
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
 * A map of `tiles` in `container`, centred on `center` at `zoom`, that doesn't move or follow its box's size by
 * itself; or null where it can't be drawn (no WebGL), and the pins stand on the plain ground, where they would be on it.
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
  map.on('error', event => {
    debugLog('warn', 'bikes', `The map: ${errorMessage(event.error)}`);
  });
  return map;
}
