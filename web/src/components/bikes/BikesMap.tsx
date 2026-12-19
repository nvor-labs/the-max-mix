// The Bikes tab's map: MapLibre drawing the kiosk's map extract in the toy-town style, still, under the pins. Loaded
// only while the tab shows (BikesView imports it lazily), so MapLibre costs the Dashboard nothing.
import { useEffect, useRef, useState } from 'react';
import type { MapTiles } from '../../bikes/mapTiles';
import type { LatLon } from '../../dashboard/props';
import { drawToyMap, RESTORE_WAIT_MS } from './toyMap';

/**
 * The map round `home` at `zoom`, with home in the middle of what `padding` (the tab bar) leaves, as the pins'
 * projection (bikes/camera.ts) puts it. It doesn't move: the tab is to look at, not to pan. Nor does it follow its
 * box's size: the screen's is fixed, and the box measures nothing while the tab is hidden, which would empty the map.
 * Once it has drawn every tile in view its box carries `data-drawn`, which a test waits for before it looks. It is drawn
 * afresh when its WebGL context is lost for good (toyMap's RESTORE_WAIT_MS).
 */
export default function BikesMap({
  tiles,
  home,
  zoom,
  padding
}: Readonly<{ tiles: MapTiles; home: LatLon; zoom: number; padding: { left: number; top: number } }>) {
  const ref = useRef<HTMLDivElement>(null);
  const { latitude, longitude } = home;
  const { left, top } = padding;
  // Counts the times the map was drawn afresh, each a new map.
  const [drawing, setDrawing] = useState(0);
  useEffect(() => {
    const container = ref.current;
    if (!container) return;
    const map = drawToyMap(container, tiles, { latitude, longitude }, zoom, () => {
      setDrawing(count => count + 1);
    });
    if (!map) {
      // Drawn afresh after its context was lost, while the GPU is still resetting: it tries again after a while.
      if (drawing === 0) return;
      const again = setTimeout(() => setDrawing(count => count + 1), RESTORE_WAIT_MS);
      return () => clearTimeout(again);
    }
    map.once('idle', () => {
      container.dataset['drawn'] = '';
    });
    map.jumpTo({ center: [longitude, latitude], zoom, padding: { left, top, right: 0, bottom: 0 } });
    return () => {
      delete container.dataset['drawn'];
      map.remove();
    };
  }, [tiles, latitude, longitude, zoom, left, top, drawing]);
  return <div ref={ref} className="bikes-map" aria-hidden="true" />;
}
