// Where the Bikes tab looks: its map centred on home in the space the tab bar leaves, zoomed to show a few
// minutes' walk round it, a little more where that brings a second dock into view, and where any place falls on
// screen; and where the scooters card's map looks, fitted round home and the scooters on it. The projection is Web
// Mercator as MapLibre draws it (the world 512 pixels wide at zoom 0), so the pins drawn over the map land where its
// streets are, and they need no map to be drawn: with none, or none yet, they stand on the cream ground in the same
// places.

import type { LatLon } from '../dashboard/props';

/** How far the Bikes tab's map shows above and below home, in metres, unless a dock is worth more: a 4-minute walk. */
export const SHOWN_METRES = 300;
/** The farthest above and below home it zooms out to show, in metres, to bring a second dock into view. */
export const MAX_SHOWN_METRES = 400;
/** The zooms the map's extract has (12 to 16), less what would show past its edge, and a little over-zoom. */
export const MIN_ZOOM = 14.5;
export const MAX_ZOOM = 17;

/** The farthest out the scooters card's map zooms: the lowest zoom the map's extract has. */
export const FIT_MIN_ZOOM = 12;

const WORLD_PX = 512;
const EARTH_CIRCUMFERENCE_METRES = 40_075_016.686;

/** The space the map shows home in: the screen's, less what lies over it (the tab bar on top). */
export interface MapView {
  width: number;
  height: number;
  left: number;
  top: number;
}

/** The zoom at which SHOWN_METRES north of `latitude` are `halfHeight` pixels, within MIN_ZOOM and MAX_ZOOM. */
export function bikesZoom(latitude: number, halfHeight: number): number {
  const metresPerPixel = SHOWN_METRES / halfHeight;
  const zoom = Math.log2(
    (EARTH_CIRCUMFERENCE_METRES * Math.cos((latitude * Math.PI) / 180)) / (WORLD_PX * metresPerPixel)
  );
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, zoom));
}

const worldX = (longitude: number) => (longitude + 180) / 360;
const worldY = (latitude: number) => {
  const sin = Math.sin((latitude * Math.PI) / 180);
  return 0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI);
};

/** Where a place falls on screen, in pixels from the view's top left, with `home` in the middle of what `view` leaves. */
export function projector(home: LatLon, zoom: number, view: MapView): (place: LatLon) => { x: number; y: number } {
  const scale = WORLD_PX * 2 ** zoom;
  const middleX = view.left + (view.width - view.left) / 2;
  const middleY = view.top + (view.height - view.top) / 2;
  return place => ({
    x: middleX + (worldX(place.longitude) - worldX(home.longitude)) * scale,
    y: middleY + (worldY(place.latitude) - worldY(home.latitude)) * scale
  });
}

/** How many docks the Bikes tab zooms out for. */
const DOCKS_WANTED = 2;

/**
 * The Bikes tab's zoom: bikesZoom's with DOCKS_WANTED of `docks` in view, else as far out as it takes to show that
 * many, each at least `room` inside `view`'s edges. It shows no more than MAX_SHOWN_METRES above and below `home`: a
 * dock it would take more than that for is left out, not zoomed out towards. It goes by where the docks are, not what
 * they have, so the map keeps still as their counts change.
 */
export function docksZoom(home: LatLon, docks: readonly LatLon[], view: MapView, room: FitPadding): number {
  const halfWidth = (view.width - view.left) / 2;
  const halfHeight = (view.height - view.top) / 2;
  const zoom = bikesZoom(home.latitude, halfHeight);
  const project = projector(home, zoom, view);
  const middle = project(home);
  // How many times as far as at `zoom` the map has to show for each dock, nearest first: 1 or less is in view.
  const reaches = docks
    .map(dock => {
      const point = project(dock);
      const [x, y] = [point.x - middle.x, point.y - middle.y];
      return Math.max(
        x / (halfWidth - room.right),
        -x / (halfWidth - room.left),
        y / (halfHeight - room.bottom),
        -y / (halfHeight - room.top)
      );
    })
    .filter(reach => reach <= MAX_SHOWN_METRES / SHOWN_METRES)
    .toSorted((a, b) => a - b);
  const reach = Math.max(1, reaches[Math.min(DOCKS_WANTED, reaches.length) - 1] ?? 1);
  return Math.max(MIN_ZOOM, zoom - Math.log2(reach));
}

/** Where a map looks: the place in the middle of its view, and its zoom. */
export interface Camera {
  center: LatLon;
  zoom: number;
}

/** The room a fitted view keeps clear inside each edge, in pixels: what a pin draws round the point it stands on. */
export interface FitPadding {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

const latitudeAt = (y: number) => (Math.atan(Math.sinh((0.5 - y) * 2 * Math.PI)) * 180) / Math.PI;

/**
 * The camera that shows every one of `places` in a view `width` by `height`, each at least `padding` inside its edges:
 * as close as that allows (from FIT_MIN_ZOOM to MAX_ZOOM), the places' bounds in the middle of what the padding leaves.
 * `projector` with the camera's centre and zoom, and a view with no inset, puts them there.
 */
export function fitCamera(
  places: readonly LatLon[],
  { width, height }: Readonly<{ width: number; height: number }>,
  padding: FitPadding
): Camera {
  const xs = places.map(place => worldX(place.longitude));
  const ys = places.map(place => worldY(place.latitude));
  const [west, east, north, south] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  const roomX = Math.max(1, width - padding.left - padding.right);
  const roomY = Math.max(1, height - padding.top - padding.bottom);
  const spanX = (east - west) * WORLD_PX;
  const spanY = (south - north) * WORLD_PX;
  const fits = Math.log2(Math.min(spanX > 0 ? roomX / spanX : Infinity, spanY > 0 ? roomY / spanY : Infinity));
  const zoom = Math.min(MAX_ZOOM, Math.max(FIT_MIN_ZOOM, fits));
  // The bounds' middle goes to the middle of what the padding leaves, off the view's own middle where it is uneven.
  const scale = WORLD_PX * 2 ** zoom;
  const x = (west + east) / 2 - (padding.left - padding.right) / 2 / scale;
  const y = (north + south) / 2 - (padding.top - padding.bottom) / 2 / scale;
  return { center: { latitude: latitudeAt(y), longitude: x * 360 - 180 }, zoom };
}
