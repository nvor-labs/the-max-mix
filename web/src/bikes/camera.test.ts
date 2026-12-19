import { describe, expect, it } from 'vitest';
import {
  bikesZoom,
  docksZoom,
  FIT_MIN_ZOOM,
  fitCamera,
  MAX_SHOWN_METRES,
  MAX_ZOOM,
  MIN_ZOOM,
  projector,
  SHOWN_METRES
} from './camera';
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

describe("the Bikes tab's zoom for its docks", () => {
  /** The Bikes tab's own view: the whole screen, below the tab bar and its margin. */
  const TAB = { width: 1280, height: 800, left: 0, top: 88 };
  const HALF = (TAB.height - TAB.top) / 2;
  const ROOM = { top: 80, right: 54, bottom: 8, left: 38 };
  const at = (home: typeof OSLO, metresEast: number, metresNorth: number) => ({
    latitude: home.latitude + metresNorth / 110_574,
    longitude: home.longitude + metresEast / (111_320 * Math.cos((home.latitude * Math.PI) / 180))
  });
  /** How far above and below `home` the map shows at `zoom`, in metres. */
  const shown = (home: typeof OSLO, zoom: number) => SHOWN_METRES * 2 ** (bikesZoom(home.latitude, HALF) - zoom);

  it('stays as close as it was with two docks or more in view, or none near', () => {
    for (const home of [OSLO, MIDTOWN]) {
      const close = bikesZoom(home.latitude, HALF);
      expect(docksZoom(home, [at(home, 100, 0), at(home, -200, -100), at(home, 0, 350)], TAB, ROOM)).toBe(close);
      expect(docksZoom(home, [], TAB, ROOM)).toBe(close);
    }
  });

  it('zooms out just far enough to show the second dock, its whole pin clear of the edges', () => {
    for (const home of [OSLO, MIDTOWN]) {
      // Each past one edge: south, west, east, and north, where a pin needs the most room.
      for (const second of [at(home, 0, -340), at(home, -620, 0), at(home, 620, 0), at(home, 0, 290)]) {
        const zoom = docksZoom(home, [at(home, 50, 50), second, at(home, 0, 900)], TAB, ROOM);
        expect(shown(home, zoom)).toBeGreaterThan(SHOWN_METRES);
        expect(shown(home, zoom)).toBeLessThanOrEqual(MAX_SHOWN_METRES);
        const { x, y } = projector(home, zoom, TAB)(second);
        const spare = [x - ROOM.left, TAB.width - ROOM.right - x, y - TAB.top - ROOM.top, TAB.height - ROOM.bottom - y];
        expect(Math.min(...spare)).toBeCloseTo(0, 5);
      }
    }
  });

  it('stays close when the second dock is past the farthest it zooms out, rather than zoom out for nothing', () => {
    expect(docksZoom(OSLO, [at(OSLO, 50, 50), at(OSLO, 0, -450)], TAB, ROOM)).toBe(bikesZoom(OSLO.latitude, HALF));
  });

  it('zooms out for the nearest dock alone when none is in view and only that one is near enough', () => {
    const zoom = docksZoom(OSLO, [at(OSLO, 0, -900), at(OSLO, 0, -340)], TAB, ROOM);
    expect(projector(OSLO, zoom, TAB)(at(OSLO, 0, -340)).y).toBeCloseTo(TAB.height - ROOM.bottom, 5);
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
