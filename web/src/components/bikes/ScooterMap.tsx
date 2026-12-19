// The scooters card's map: the Bikes tab's toy-town map, still, under the card's pins. Loaded only once the card has a
// map extract to read (BikesBoard imports it lazily), so MapLibre costs a Dashboard without one nothing.
import type { Map as MapLibreMap } from 'maplibre-gl';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { Camera } from '../../bikes/camera';
import { sameTiles } from '../../bikes/mapTiles';
import type { MapTiles } from '../../bikes/mapTiles';
import { drawToyMap, RESTORE_WAIT_MS } from './toyMap';

/** The page's one card map, its box, what it reads, and the size it was last drawn at. */
interface SharedMap {
  box: HTMLDivElement;
  map: MapLibreMap;
  tiles: MapTiles;
  width: number;
  height: number;
}

/**
 * The card's map, kept for the page: the card comes and goes as the boards along the bottom turn, and each time it
 * comes back the same map is moved into it, rather than MapLibre starting again and reading its tiles afresh.
 */
let shared: SharedMap | null = null;
/** Set once MapLibre couldn't draw (no WebGL): the card doesn't try again each time it comes back. */
let cannotDraw = false;
/**
 * Set from the map's WebGL context being lost for good until a map is drawn again: MapLibre failing meanwhile is the GPU
 * still resetting, not a kiosk without WebGL, so the card tries again.
 */
let contextLost = false;
/** Draws the map afresh in the card that shows it, if one does. */
let redrawCard: (() => void) | null = null;

/**
 * The shared map, moved into `place`: drawn afresh only for another extract than the one it reads, or none yet, or once
 * its WebGL context is lost for good (toyMap's RESTORE_WAIT_MS).
 */
function attachMap(
  place: HTMLElement,
  tiles: MapTiles,
  camera: Camera,
  size: { width: number; height: number }
): SharedMap | null {
  if (cannotDraw) return null;
  if (shared && sameTiles(shared.tiles, tiles)) {
    place.append(shared.box);
    return shared;
  }
  if (shared) {
    shared.map.remove();
    shared.box.remove();
    shared = null;
  }
  const box = document.createElement('div');
  box.className = 'dashboard-bikes-map';
  // In its place before MapLibre starts, which measures it then.
  place.append(box);
  const map = drawToyMap(box, tiles, camera.center, camera.zoom, () => {
    if (shared?.box !== box) return;
    contextLost = true;
    shared.map.remove();
    box.remove();
    shared = null;
    redrawCard?.();
  });
  if (!map) {
    box.remove();
    if (!contextLost) cannotDraw = true;
    return null;
  }
  contextLost = false;
  map.once('idle', () => {
    box.dataset['drawn'] = '';
  });
  shared = { box, map, tiles, ...size };
  return shared;
}

/**
 * The map in its place on the card, looking where `camera` says, `width` by `height` (the card's map, which the card
 * measures). It doesn't move but when the camera does, with the scooters it fits round. Once it has drawn every tile in
 * view its box carries `data-drawn`, which a test waits for before it looks.
 */
export default function ScooterMap({
  tiles,
  camera,
  width,
  height
}: Readonly<{ tiles: MapTiles; camera: Camera; width: number; height: number }>) {
  const ref = useRef<HTMLDivElement>(null);
  const { zoom } = camera;
  const { latitude, longitude } = camera.center;
  // The latest camera and size, for the map when it is drawn: after that the effect below moves it. Kept after each
  // render, before the effects that draw the map run.
  const latestRef = useRef({ camera, width, height });
  useLayoutEffect(() => {
    latestRef.current = { camera, width, height };
  });
  // Counts the times the map was drawn afresh in this card, each a new map.
  const [drawing, setDrawing] = useState(0);
  useEffect(() => {
    const place = ref.current;
    if (!place) return;
    const { camera: first, ...size } = latestRef.current;
    const attached = attachMap(place, tiles, first, size);
    const redraw = () => {
      setDrawing(count => count + 1);
    };
    if (!attached) {
      if (cannotDraw) return;
      const again = setTimeout(redraw, RESTORE_WAIT_MS);
      return () => clearTimeout(again);
    }
    redrawCard = redraw;
    return () => {
      attached.box.remove();
      if (redrawCard === redraw) redrawCard = null;
    };
  }, [tiles, drawing]);
  useEffect(() => {
    // Only the map in this card: none where it couldn't be drawn.
    const attached = ref.current && shared?.box.parentElement === ref.current ? shared : null;
    if (!attached) return;
    if (attached.width !== width || attached.height !== height) {
      attached.width = width;
      attached.height = height;
      attached.map.resize();
    }
    attached.map.jumpTo({ center: [longitude, latitude], zoom });
  }, [tiles, latitude, longitude, zoom, width, height]);
  return <div ref={ref} className="dashboard-bikes-tiles" aria-hidden="true" />;
}
