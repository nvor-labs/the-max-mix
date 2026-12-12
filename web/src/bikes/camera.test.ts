import { describe, expect, it } from 'vitest';
import { bikesZoom, FIT_MIN_ZOOM, fitCamera, MAX_ZOOM, MIN_ZOOM, projector, SHOWN_METRES } from './camera';
import { metresFrom } from './nearby';

const OSLO = { latitude: 59.9227, longitude: 10.7586 };
const MIDTOWN = { latitude: 40.758, longitude: -73.9855 };
/** The tablet's 1280×800, with the panel's 408 pixels on the left and the tab bar's 64 on top left clear. */
const VIEW = { width: 1280, height: 800, left: 408, top: 64 };
const HALF_HEIGHT = (VIEW.height - VIEW.top) / 2;

describe("the Bikes tab's camera", () => {
  it('puts home in the middle of the space the panel and the tab bar leave', () => {
    for (const home of [OSLO, MIDTOWN]) {
      const project = projector(home, bikesZoom(home.latitude, HALF_HEIGHT), VIEW);
      expect(project(home)).toEqual({ x: 408 + (1280 - 408) / 2, y: 64 + HALF_HEIGHT });
    }
  });

  it('zooms so that the walk shown either way of home fills the space above and below it', () => {
    for (const home of [OSLO, MIDTOWN]) {
      const project = projector(home, bikesZoom(home.latitude, HALF_HEIGHT), VIEW);
      const north = { latitude: home.latitude + SHOWN_METRES / 110_574, longitude: home.longitude };
      expect(project(home).y - project(north).y).toBeCloseTo(HALF_HEIGHT, -1);
      // East is to the right and as many pixels a metre as north.
      const east = { latitude: home.latitude, longitude: home.longitude + 0.002 };
      const metres = metresFrom(home, east.latitude, east.longitude).east;
      expect((project(east).x - project(home).x) / metres).toBeCloseTo(HALF_HEIGHT / SHOWN_METRES, 2);
    }
  });

  it('keeps the zoom within what the map extract has', () => {
    expect(bikesZoom(0, 10)).toBe(MIN_ZOOM);
    expect(bikesZoom(70, 100_000)).toBe(MAX_ZOOM);
  });
});

describe("the scooters card's camera", () => {
  /** The card's map, and the room it keeps inside its edges. */
  const SIZE = { width: 440, height: 230 };
  const PADDING = { top: 60, right: 24, bottom: 24, left: 24 };
  const offset = (metresEast: number, metresNorth: number) => ({
    latitude: OSLO.latitude + metresNorth / 110_574,
    longitude: OSLO.longitude + metresEast / (111_320 * Math.cos((OSLO.latitude * Math.PI) / 180))
  });

  it('fits home and the scooters inside the padding, filling it one way', () => {
    const places = [OSLO, offset(180, 40), offset(-120, -90), offset(30, 160)];
    const camera = fitCamera(places, SIZE, PADDING);
    const project = projector(camera.center, camera.zoom, { ...SIZE, left: 0, top: 0 });
    const points = places.map(place => project(place));
    const xs = points.map(point => point.x);
    const ys = points.map(point => point.y);
    expect(Math.min(...xs)).toBeGreaterThanOrEqual(PADDING.left - 0.01);
    expect(Math.max(...xs)).toBeLessThanOrEqual(SIZE.width - PADDING.right + 0.01);
    expect(Math.min(...ys)).toBeGreaterThanOrEqual(PADDING.top - 0.01);
    expect(Math.max(...ys)).toBeLessThanOrEqual(SIZE.height - PADDING.bottom + 0.01);
    // As close as it goes: the places span all the room across, or all of it down.
    const filled = Math.max(
      (Math.max(...xs) - Math.min(...xs)) / (SIZE.width - PADDING.left - PADDING.right),
      (Math.max(...ys) - Math.min(...ys)) / (SIZE.height - PADDING.top - PADDING.bottom)
    );
    expect(filled).toBeCloseTo(1, 5);
    // In the middle of the room the padding leaves, across and down.
    expect((Math.min(...xs) + Math.max(...xs)) / 2).toBeCloseTo((PADDING.left + SIZE.width - PADDING.right) / 2, 5);
  });

  it('zooms no closer than the map goes for a scooter at the door, nor further out than its extract for one far off', () => {
    expect(fitCamera([OSLO, offset(2, 0)], SIZE, PADDING).zoom).toBe(MAX_ZOOM);
    expect(fitCamera([OSLO], SIZE, PADDING).zoom).toBe(MAX_ZOOM);
    expect(fitCamera([offset(-5000, 0), offset(5000, 0)], SIZE, PADDING).zoom).toBe(FIT_MIN_ZOOM);
  });
});
