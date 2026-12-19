// cspell:ignore webglcontextlost webglcontextrestored
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MAP_SOURCE } from '../../bikes/mapStyle';
import { drawToyMap, RESTORE_WAIT_MS, RETRY_FIRST_MS, RETRY_LAST_MS } from './toyMap';

// The last map drawn: what it was told to do on each event, the styles it was given afresh, and when it was resized.
const map = vi.hoisted(() => ({
  handlers: new Map<string, (event: unknown) => void>(),
  setStyle: vi.fn(),
  resize: vi.fn()
}));
// Each extract the pmtiles protocol was given to read, by its URL.
const added = vi.hoisted((): string[] => []);

vi.mock('maplibre-gl', () => ({
  addProtocol: vi.fn(),
  setWorkerUrl: vi.fn(),
  Map: function MapLibreMap() {
    map.handlers.clear();
    const on = (event: string, handler: (event: unknown) => void) => map.handlers.set(event, handler);
    return { on, once: on, setStyle: map.setStyle, resize: map.resize };
  }
}));

vi.mock('pmtiles', () => ({
  Protocol: function Protocol() {
    return {
      add: (pmtiles: { url: string }) => {
        added.push(pmtiles.url);
      },
      tile: vi.fn()
    };
  },
  PMTiles: function PMTiles(source: { url: string }) {
    return { url: source.url };
  },
  FetchSource: function FetchSource(url: string) {
    return { url };
  }
}));

const TILES = { url: 'https://api.countdown.build/api/devices/bikes/map', headers: new Headers() };
const HOME = { latitude: 40.7597, longitude: -73.9918 };

/** Draws a map, and forgets what drawing it did, so a test sees only what comes after. */
function draw(container = document.createElement('div'), lost = vi.fn()) {
  drawToyMap(container, TILES, HOME, 15, lost);
  added.length = 0;
  map.setStyle.mockClear();
  map.resize.mockClear();
}

/** The map's extract failing to load, as MapLibre reports it. */
function extractFails() {
  map.handlers.get('error')?.({ error: new Error('Bad response code: 503'), sourceId: MAP_SOURCE });
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('the toy map, when its extract fails to load', () => {
  it('reads the extract afresh and draws its style again after a while', () => {
    draw();

    extractFails();
    vi.advanceTimersByTime(RETRY_FIRST_MS - 1);
    expect(map.setStyle).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);

    // A new reader, as pmtiles keeps a failed read of the extract's header for good.
    expect(added).toEqual([TILES.url]);
    expect(map.setStyle).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ version: 8 }), { diff: false });
  });

  it('waits twice as long each time it fails again, up to the longest wait', () => {
    draw();
    const waits: number[] = [];
    for (let attempt = 0; attempt < 7; attempt++) {
      extractFails();
      const before = Date.now();
      // In seconds, and no longer than the longest wait and one more second: a map that never tries again fails.
      for (let second = 0; second <= RETRY_LAST_MS / 1000 && map.setStyle.mock.calls.length === attempt; second++) {
        vi.advanceTimersByTime(1000);
      }
      waits.push(Date.now() - before);
    }
    expect(waits).toEqual([
      RETRY_FIRST_MS,
      RETRY_FIRST_MS * 2,
      RETRY_FIRST_MS * 4,
      RETRY_FIRST_MS * 8,
      RETRY_FIRST_MS * 16,
      RETRY_LAST_MS,
      RETRY_LAST_MS
    ]);
  });

  it('tries once for errors that come together, such as several tiles failing at once', () => {
    draw();

    extractFails();
    extractFails();
    vi.advanceTimersByTime(RETRY_FIRST_MS);

    expect(map.setStyle).toHaveBeenCalledOnce();
  });

  it("doesn't try again for an error that isn't the extract's, such as its glyphs", () => {
    draw();

    map.handlers.get('error')?.({ error: new Error('glyphs') });
    vi.advanceTimersByTime(RETRY_LAST_MS);

    expect(map.setStyle).not.toHaveBeenCalled();
  });

  it('waits the first wait again once the extract has loaded', () => {
    draw();
    extractFails();
    vi.advanceTimersByTime(RETRY_FIRST_MS);
    extractFails();
    vi.advanceTimersByTime(RETRY_FIRST_MS * 2);
    map.setStyle.mockClear();

    map.handlers.get('sourcedata')?.({ sourceId: MAP_SOURCE, sourceDataType: 'metadata' });
    extractFails();
    vi.advanceTimersByTime(RETRY_FIRST_MS);

    expect(map.setStyle).toHaveBeenCalledOnce();
  });

  it('stops trying once the map is removed', () => {
    draw();

    extractFails();
    map.handlers.get('remove')?.({});
    vi.advanceTimersByTime(RETRY_LAST_MS);

    expect(map.setStyle).not.toHaveBeenCalled();
  });
});

describe("the toy map's reader of its extract", () => {
  // An extract of its own, so that what the tests above read doesn't count.
  const OWN = { url: 'https://api.countdown.build/api/devices/bikes/map?own', headers: new Headers() };

  it('is one for the page: a map drawn again reads with the reader the last one had', () => {
    drawToyMap(document.createElement('div'), OWN, HOME, 15, vi.fn());
    drawToyMap(document.createElement('div'), { ...OWN, headers: new Headers() }, HOME, 16, vi.fn());

    expect(added.filter(url => url === OWN.url)).toEqual([OWN.url]);
  });

  it('is made afresh for another secret, or once the extract has failed to load', () => {
    const own = { url: `${OWN.url}&again`, headers: new Headers({ Authorization: 'Bearer one' }) };
    drawToyMap(document.createElement('div'), own, HOME, 15, vi.fn());
    drawToyMap(
      document.createElement('div'),
      { ...own, headers: new Headers({ Authorization: 'Bearer two' }) },
      HOME,
      15,
      vi.fn()
    );
    expect(added.filter(url => url === own.url)).toHaveLength(2);

    // A failed read of the header stays with its reader, so the next map mustn't wait for the retry to read again.
    map.handlers.get('error')?.({ error: new Error('Bad response code: 404'), sourceId: MAP_SOURCE });
    drawToyMap(
      document.createElement('div'),
      { ...own, headers: new Headers({ Authorization: 'Bearer two' }) },
      HOME,
      15,
      vi.fn()
    );
    expect(added.filter(url => url === own.url)).toHaveLength(3);
  });
});

/**
 * A box that measures nothing until `show`, as the Bikes tab's while another tab shows, and the ResizeObservers watching
 * it: `report` tells the last one the box changed. MapLibre sizes a map whose box measures nothing 400 by 300, and this
 * map doesn't follow its box by itself.
 */
function hiddenBox() {
  const observers: { report: () => void; disconnect: ReturnType<typeof vi.fn> }[] = [];
  vi.stubGlobal(
    'ResizeObserver',
    class {
      disconnect = vi.fn();
      observe = vi.fn();
      constructor(report: () => void) {
        observers.push({ report, disconnect: this.disconnect });
      }
    }
  );
  const box = document.createElement('div');
  let width = 0;
  Object.defineProperties(box, {
    clientWidth: { get: () => width },
    clientHeight: { get: () => (width ? 800 : 0) }
  });
  return {
    box,
    observers,
    show: () => {
      width = 1280;
    },
    report: () => {
      observers.at(-1)?.report();
    }
  };
}

describe('the toy map, when its WebGL context is lost', () => {
  it('is drawn afresh when the context is not given back in a while', () => {
    const lost = vi.fn();
    draw(document.createElement('div'), lost);

    map.handlers.get('webglcontextlost')?.({});
    vi.advanceTimersByTime(RESTORE_WAIT_MS - 1);
    expect(lost).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);

    expect(lost).toHaveBeenCalledOnce();
  });

  it('is left to MapLibre, which draws it again, when the context is given back', () => {
    const lost = vi.fn();
    // A box that measures something, as a map that shows has.
    const box = document.createElement('div');
    Object.defineProperties(box, { clientWidth: { value: 1280 }, clientHeight: { value: 800 } });
    draw(box, lost);

    map.handlers.get('webglcontextlost')?.({});
    map.handlers.get('webglcontextrestored')?.({});
    vi.advanceTimersByTime(RESTORE_WAIT_MS);

    expect(lost).not.toHaveBeenCalled();
    expect(map.resize).not.toHaveBeenCalled();
  });

  it('is not drawn afresh once it is removed', () => {
    const lost = vi.fn();
    draw(document.createElement('div'), lost);

    map.handlers.get('webglcontextlost')?.({});
    map.handlers.get('remove')?.({});
    vi.advanceTimersByTime(RESTORE_WAIT_MS);

    expect(lost).not.toHaveBeenCalled();
  });

  it('drawn while its box is hidden, as when drawn afresh with the tab away, takes its size from the box once it shows', () => {
    const hidden = hiddenBox();
    draw(hidden.box);

    hidden.report();
    expect(map.resize).not.toHaveBeenCalled();

    hidden.show();
    hidden.report();
    expect(map.resize).toHaveBeenCalledOnce();
    expect(hidden.observers.at(-1)?.disconnect).toHaveBeenCalled();
  });

  it('given back while its box is hidden, takes its size from the box once the box shows again', () => {
    const hidden = hiddenBox();
    draw(hidden.box);

    map.handlers.get('webglcontextlost')?.({});
    map.handlers.get('webglcontextrestored')?.({});
    hidden.report();
    expect(map.resize).not.toHaveBeenCalled();

    hidden.show();
    hidden.report();
    expect(map.resize).toHaveBeenCalledOnce();
    expect(hidden.observers.at(-1)?.disconnect).toHaveBeenCalled();
  });
});
