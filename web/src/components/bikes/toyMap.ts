// cspell:ignore webglcontextlost webglcontextrestored
// MapLibre drawing the kiosk's map extract in the toy-town style, still: the Bikes tab's map and the scooters card's.
// Only the two maps' lazily loaded modules import it, so MapLibre costs the rest of the app nothing.
import { addProtocol, Map as MapLibreMap, setWorkerUrl } from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import { PMTiles, Protocol } from 'pmtiles';
import { bikeMapSource } from '../../bikes/mapSource';
import { glyphsUrl, MAP_SOURCE, toyMapStyle } from '../../bikes/mapStyle';
import { sameTiles } from '../../bikes/mapTiles';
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
 * The extract each URL's reader in the protocol was made for, while it reads soundly: a map drawn again reads with it,
 * and the headers and directories it has already read, rather than starting afresh.
 */
const readers = new Map<string, MapTiles>();

/** A new reader of `tiles` in the protocol, for every map that reads them. */
function readAfresh(tiles: MapTiles): void {
  protocol.add(new PMTiles(bikeMapSource(tiles)));
  readers.set(tiles.url, tiles);
}

/**
 * How long a map waits before it reads its extract again when it couldn't (a network blip as the kiosk starts, or a new
 * kiosk whose extract countdown-server hasn't cut yet): the first wait, doubled each time it fails again, up to the
 * last.
 */
export const RETRY_FIRST_MS = 30_000;
export const RETRY_LAST_MS = 10 * 60_000;

/**
 * How long a map whose WebGL context was lost (the GPU reset, say) waits for the browser to give it back, which MapLibre
 * then draws on again by itself, before the map is drawn afresh on a new one.
 */
export const RESTORE_WAIT_MS = 30_000;

/**
 * A map of `tiles` in `container`, centred on `center` at `zoom`, that doesn't move or follow its box's size by
 * itself, but for taking the box's size once it shows where the box measured nothing; or null where it can't be drawn
 * (no WebGL), and the pins stand on the plain ground, where they would be on it.
 * When its extract fails to load it reads it again after a while (RETRY_FIRST_MS), until the map is removed. When its
 * WebGL context is lost and not given back in RESTORE_WAIT_MS, it calls `lost`, for the caller to draw it afresh.
 */
export function drawToyMap(
  container: HTMLElement,
  tiles: MapTiles,
  center: LatLon,
  zoom: number,
  lost: () => void
): MapLibreMap | null {
  if (!registered) {
    setWorkerUrl(MAP_WORKER_URL);
    addProtocol('pmtiles', protocol.tile);
    registered = true;
  }
  const reader = readers.get(tiles.url);
  if (!reader || !sameTiles(reader, tiles)) readAfresh(tiles);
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
    if ((event as { sourceId?: unknown }).sourceId !== MAP_SOURCE) return;
    // pmtiles keeps a failed read of the extract's header with its reader, so a map drawn meanwhile reads afresh.
    if (sameTiles(readers.get(tiles.url) ?? null, tiles)) readers.delete(tiles.url);
    if (retry !== undefined) return;
    const wait = Math.min(RETRY_FIRST_MS * 2 ** failures, RETRY_LAST_MS);
    failures++;
    retry = setTimeout(() => {
      retry = undefined;
      // A new reader: pmtiles keeps a failed read of the extract's header for good, and MapLibre doesn't load a source
      // that failed again, so the style is drawn afresh (not compared with the one it has, which would change nothing).
      readAfresh(tiles);
      map.setStyle(toyMapStyle(tiles.url, glyphsUrl()), { diff: false });
    }, wait);
  });
  map.on('sourcedata', event => {
    if (event.sourceId === MAP_SOURCE && event.sourceDataType === 'metadata') failures = 0;
  });
  // MapLibre sizes a map whose box measures nothing (the Bikes tab hidden, the card away) 400 by 300, which this map, as
  // it doesn't follow its box, would keep: it takes its size from the box once the box shows. That happens when it is
  // drawn afresh then, or the browser gives its WebGL context back then.
  let shows: ResizeObserver | undefined;
  const resizeWhenShown = () => {
    if (typeof ResizeObserver === 'undefined' || (container.clientWidth > 0 && container.clientHeight > 0)) return;
    shows?.disconnect();
    shows = new ResizeObserver(() => {
      if (container.clientWidth === 0 || container.clientHeight === 0) return;
      shows?.disconnect();
      shows = undefined;
      map.resize();
    });
    shows.observe(container);
  };
  resizeWhenShown();
  // MapLibre stops drawing when the context is lost, and draws again on the one the browser gives back. Where the
  // browser doesn't give it back, or MapLibre can't draw on it, the caller draws the map afresh.
  let restore: ReturnType<typeof setTimeout> | undefined;
  map.on('webglcontextlost', () => {
    debugLog('warn', 'bikes', 'The map lost its WebGL context');
    clearTimeout(restore);
    restore = setTimeout(lost, RESTORE_WAIT_MS);
  });
  map.on('webglcontextrestored', () => {
    clearTimeout(restore);
    restore = undefined;
    resizeWhenShown();
  });
  map.once('remove', () => {
    clearTimeout(retry);
    clearTimeout(restore);
    shows?.disconnect();
  });
  return map;
}
