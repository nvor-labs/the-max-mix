// How tall the Bikes tab's home pin stands: as short as a station's while nothing is in its way, its tail stretched just
// far enough that its bubble rises clear of any station's bubble over it (stations are drawn over home, so their
// counts stay in view). The pins' boxes here are those bikes.css draws, in pixels from the point a pin stands on.

/** A pin's place on screen, in pixels: the point its tail stands on. */
export interface PinPoint {
  x: number;
  y: number;
}

/** A station's pin on screen, and whether it wears an e-bike badge, which stands out past its bubble. */
export interface StationPinPoint extends PinPoint {
  ebikes: number;
}

/** A station's bubble, as bikes.css draws it: 60 by 46, its bottom 12 above the point. */
const BUBBLE_HALF_WIDTH = 30;
const BUBBLE_HEIGHT = 46;
const BUBBLE_BOTTOM = 12;
/** Home's bubble, a size bigger: 72 by 56, its bottom as high. */
const HOME_HALF_WIDTH = 36;
const HOME_HEIGHT = 56;
/** The e-bike badge on a bubble's top right corner: 14 above it and out to some 46 right of the point. */
const BADGE_RISE = 14;
const BADGE_RIGHT = 46;
/**
 * The room a station's pin takes round the point it stands on, and 8 pixels clear of the edges: for its e-bike badge
 * too, whether or not it wears one now, so where a pin fits doesn't change with its counts.
 */
export const STATION_ROOM = {
  top: BUBBLE_BOTTOM + BUBBLE_HEIGHT + BADGE_RISE + 8,
  right: BADGE_RIGHT + 8,
  bottom: 8,
  left: BUBBLE_HALF_WIDTH + 8
};
/**
 * A parked vehicle's pin (components/bikes/VehiclePin.tsx), in pixels: a round head 26 across over a point 34 below its
 * top, the point on the vehicle. Its size on the scooters card's small map.
 */
export const VEHICLE_PIN = { width: 26, height: 34 };
/** The same pin a little bigger on the Bikes tab's map, the whole screen, where a smaller one gets lost on the parks. */
export const TAB_VEHICLE_PIN = { width: 32, height: 42 };
/** The space kept between home's bubble and a station's under it, and the most home stretches. */
const GAP = 6;
const MAX_STEM = 160;

interface Box {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

function stationBox(station: StationPinPoint): Box {
  const badge = station.ebikes > 0;
  return {
    left: station.x - BUBBLE_HALF_WIDTH,
    right: station.x + (badge ? BADGE_RIGHT : BUBBLE_HALF_WIDTH),
    top: station.y - BUBBLE_BOTTOM - BUBBLE_HEIGHT - (badge ? BADGE_RISE : 0),
    bottom: station.y - BUBBLE_BOTTOM
  };
}

/**
 * The extra height, in pixels, home's pin stands at so its bubble is clear of every station's: 0 with none in the way.
 * Each station whose bubble meets home's lifts it to just above that station's top, which may bring it up against
 * another higher up, until none meets it (or it reaches MAX_STEM).
 */
export function homeStem(home: PinPoint, stations: readonly StationPinPoint[]): number {
  const boxes = stations.map(station => stationBox(station));
  let stem = 0;
  for (;;) {
    const bottom = home.y - BUBBLE_BOTTOM - stem;
    const top = bottom - HOME_HEIGHT;
    const hit = boxes.find(
      box =>
        box.left < home.x + HOME_HALF_WIDTH &&
        box.right > home.x - HOME_HALF_WIDTH &&
        box.top < bottom + GAP &&
        box.bottom > top - GAP
    );
    if (!hit) return stem;
    const next = home.y - BUBBLE_BOTTOM - (hit.top - GAP);
    if (next <= stem || next > MAX_STEM) return Math.min(Math.max(stem, next), MAX_STEM);
    stem = next;
  }
}

/** Whether all of a station's pin, its e-bike badge too, is drawn below `top`: none of it under the tab bar. */
export function stationClearOf(top: number, station: StationPinPoint): boolean {
  return stationBox(station).top >= top;
}

/** Whether all of a parked vehicle's pin, at its size on the Bikes tab, is drawn below `top`. */
export function vehicleClearOf(top: number, vehicle: PinPoint): boolean {
  return vehicle.y - TAB_VEHICLE_PIN.height >= top;
}

/**
 * `pins` from the top of the screen down, to be drawn in that order: where two overlap, the one further south, nearer
 * the eye on a map seen from above and in front, stands over the other. Those level keep their order.
 */
export function topDown<T extends PinPoint>(pins: readonly T[]): T[] {
  return pins.toSorted((a, b) => a.y - b.y);
}
