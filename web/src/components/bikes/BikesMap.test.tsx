// cspell:ignore webglcontextlost
import { act, render } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { MAP_WORKER_URL } from '../../bikes/mapWorker';
import BikesMap from './BikesMap';
import { RESTORE_WAIT_MS } from './toyMap';

const calls = vi.hoisted((): string[] => []);
// What each map was told to do once, and on each event, by event: the last map's.
const onceHandlers = vi.hoisted(() => new Map<string, () => void>());
const onHandlers = vi.hoisted(() => new Map<string, () => void>());
// Each map's remove, in the order they were drawn.
const removes = vi.hoisted((): ReturnType<typeof vi.fn>[] => []);
// Set while MapLibre can't draw (no WebGL context to be had), as when the GPU is still resetting.
const webgl = vi.hoisted(() => ({ fails: false }));

vi.mock('maplibre-gl', () => ({
  addProtocol: () => {
    calls.push('addProtocol');
  },
  setWorkerUrl: (url: string) => {
    calls.push(`setWorkerUrl ${url}`);
  },
  Map: function MapLibreMap() {
    if (webgl.fails) throw new Error('Failed to initialize WebGL');
    calls.push('Map');
    const remove = vi.fn();
    removes.push(remove);
    return {
      on: (event: string, handler: () => void) => onHandlers.set(event, handler),
      once: (event: string, handler: () => void) => onceHandlers.set(event, handler),
      jumpTo: vi.fn(),
      remove
    };
  }
}));

vi.mock('pmtiles', () => ({
  Protocol: function Protocol() {
    return { add: vi.fn(), tile: vi.fn() };
  },
  PMTiles: vi.fn(),
  FetchSource: vi.fn()
}));

const TILES = { url: 'https://api.countdown.build/api/devices/bikes/map', headers: new Headers() };
const HOME = { latitude: 40.7597, longitude: -73.9918 };

describe("the Bikes tab's map", () => {
  it('tells MapLibre where its worker is before it draws, once for the page', () => {
    const first = render(<BikesMap tiles={TILES} home={HOME} zoom={15} padding={{ left: 0, top: 0 }} />);
    first.unmount();
    render(<BikesMap tiles={TILES} home={HOME} zoom={16} padding={{ left: 0, top: 0 }} />);
    expect(calls).toEqual([`setWorkerUrl ${MAP_WORKER_URL}`, 'addProtocol', 'Map', 'Map']);
  });

  it('marks its box drawn once MapLibre has drawn every tile in view, and no longer once it is gone', () => {
    const screen = render(<BikesMap tiles={TILES} home={HOME} zoom={15} padding={{ left: 0, top: 0 }} />);
    const box = screen.container.querySelector<HTMLElement>('.bikes-map');
    expect(box?.dataset['drawn']).toBeUndefined();
    onceHandlers.get('idle')?.();
    expect(box?.dataset['drawn']).toBe('');
    screen.rerender(<BikesMap tiles={TILES} home={HOME} zoom={16} padding={{ left: 0, top: 0 }} />);
    expect(box?.dataset['drawn']).toBeUndefined();
  });

  it('is drawn afresh when its WebGL context is lost and not given back', () => {
    vi.useFakeTimers();
    render(<BikesMap tiles={TILES} home={HOME} zoom={15} padding={{ left: 0, top: 0 }} />);
    const drawn = removes.length;

    act(() => {
      onHandlers.get('webglcontextlost')?.();
      vi.advanceTimersByTime(RESTORE_WAIT_MS);
    });

    expect(removes).toHaveLength(drawn + 1);
    expect(removes[drawn - 1]).toHaveBeenCalled();
    expect(removes[drawn]).not.toHaveBeenCalled();
    vi.useRealTimers();
  });

  it('is drawn again later where it could not be drawn afresh after its context was lost', () => {
    vi.useFakeTimers();
    render(<BikesMap tiles={TILES} home={HOME} zoom={15} padding={{ left: 0, top: 0 }} />);
    const drawn = removes.length;

    webgl.fails = true;
    act(() => {
      onHandlers.get('webglcontextlost')?.();
      vi.advanceTimersByTime(RESTORE_WAIT_MS);
    });
    expect(removes).toHaveLength(drawn);
    webgl.fails = false;
    act(() => {
      vi.advanceTimersByTime(RESTORE_WAIT_MS);
    });

    expect(removes).toHaveLength(drawn + 1);
    vi.useRealTimers();
  });

  it("points MapLibre at its own worker file, which the build copies into the app's assets", () => {
    expect(MAP_WORKER_URL).toMatch(/\/maplibre-gl-worker\.mjs$/);
  });
});
