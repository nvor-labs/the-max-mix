// cspell:ignore webglcontextlost
import { act, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import ScooterMap from './ScooterMap';
import { RESTORE_WAIT_MS } from './toyMap';

// Every map MapLibre was asked for, with what it was told to do, where it was to look first, and what it does on each
// event.
const maps = vi.hoisted(
  (): {
    jumpTo: ReturnType<typeof vi.fn>;
    resize: ReturnType<typeof vi.fn>;
    remove: ReturnType<typeof vi.fn>;
    center: unknown;
    handlers: Map<string, () => void>;
  }[] => []
);

// Set while MapLibre can't draw (no WebGL context to be had), as when the GPU is still resetting.
const webgl = vi.hoisted(() => ({ fails: false }));

vi.mock('maplibre-gl', () => ({
  addProtocol: vi.fn(),
  setWorkerUrl: vi.fn(),
  Map: function MapLibreMap(options: { center: unknown }) {
    if (webgl.fails) throw new Error('Failed to initialize WebGL');
    const handlers = new Map<string, () => void>();
    const map = {
      on: (event: string, handler: () => void) => handlers.set(event, handler),
      once: vi.fn(),
      jumpTo: vi.fn(),
      resize: vi.fn(),
      remove: vi.fn(),
      center: options.center,
      handlers
    };
    maps.push(map);
    return map;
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
const CAMERA = { center: { latitude: 59.9227, longitude: 10.7586 }, zoom: 15.5 };
const SIZE = { width: 440, height: 230 };

afterEach(() => {
  maps.length = 0;
});

describe("the scooters card's map", () => {
  it('is one map for the page, moved into the card each time it comes back, and drawn again only for another extract', () => {
    const first = render(<ScooterMap tiles={TILES} camera={CAMERA} {...SIZE} />);
    expect(maps).toHaveLength(1);
    const box = first.container.querySelector('.dashboard-bikes-map');
    expect(box).not.toBeNull();
    first.unmount();
    expect(box?.isConnected).toBe(false);

    // The same extract looked up again, as TabletView does with each answer: the same map, in the new card.
    const again = render(<ScooterMap tiles={{ ...TILES, headers: new Headers() }} camera={CAMERA} {...SIZE} />);
    expect(maps).toHaveLength(1);
    expect(again.container.querySelector('.dashboard-bikes-map')).toBe(box);
    expect(maps[0]?.remove).not.toHaveBeenCalled();

    again.rerender(<ScooterMap tiles={{ ...TILES, url: 'https://other.example/map' }} camera={CAMERA} {...SIZE} />);
    expect(maps).toHaveLength(2);
    expect(maps[0]?.remove).toHaveBeenCalled();
    expect(again.container.querySelectorAll('.dashboard-bikes-map')).toHaveLength(1);
  });

  it('moves the map with the scooters, and resizes it only when its size changes', () => {
    const screen = render(
      <ScooterMap tiles={{ ...TILES, url: 'https://third.example/map' }} camera={CAMERA} {...SIZE} />
    );
    const map = maps.at(-1);
    const moved = { center: { latitude: 59.923, longitude: 10.759 }, zoom: 16 };
    screen.rerender(<ScooterMap tiles={{ ...TILES, url: 'https://third.example/map' }} camera={moved} {...SIZE} />);
    expect(map?.jumpTo).toHaveBeenLastCalledWith({ center: [10.759, 59.923], zoom: 16 });
    expect(map?.resize).not.toHaveBeenCalled();
    screen.rerender(
      <ScooterMap tiles={{ ...TILES, url: 'https://third.example/map' }} camera={moved} width={300} height={200} />
    );
    expect(map?.resize).toHaveBeenCalledTimes(1);
  });

  it('is drawn afresh in the card, where the scooters are, when its WebGL context is lost and not given back', () => {
    vi.useFakeTimers();
    const tiles = { ...TILES, url: 'https://fourth.example/map' };
    const screen = render(<ScooterMap tiles={tiles} camera={CAMERA} {...SIZE} />);
    const first = maps.length - 1;
    const moved = { center: { latitude: 59.923, longitude: 10.759 }, zoom: 16 };
    screen.rerender(<ScooterMap tiles={tiles} camera={moved} {...SIZE} />);

    act(() => {
      maps[first]?.handlers.get('webglcontextlost')?.();
      vi.advanceTimersByTime(RESTORE_WAIT_MS);
    });

    expect(maps[first]?.remove).toHaveBeenCalled();
    expect(maps).toHaveLength(first + 2);
    expect(maps.at(-1)?.center).toEqual([10.759, 59.923]);
    expect(screen.container.querySelectorAll('.dashboard-bikes-map')).toHaveLength(1);
    vi.useRealTimers();
  });

  it('is drawn again, later or when the card comes back, where it could not be drawn after its context was lost', () => {
    vi.useFakeTimers();
    const tiles = { ...TILES, url: 'https://fifth.example/map' };
    const screen = render(<ScooterMap tiles={tiles} camera={CAMERA} {...SIZE} />);
    const lost = maps.at(-1);

    webgl.fails = true;
    act(() => {
      lost?.handlers.get('webglcontextlost')?.();
      vi.advanceTimersByTime(RESTORE_WAIT_MS);
    });
    expect(screen.container.querySelector('.dashboard-bikes-map')).toBeNull();
    screen.unmount();

    const drawn = maps.length;
    webgl.fails = false;
    const again = render(<ScooterMap tiles={tiles} camera={CAMERA} {...SIZE} />);
    expect(maps).toHaveLength(drawn + 1);
    expect(again.container.querySelectorAll('.dashboard-bikes-map')).toHaveLength(1);

    webgl.fails = true;
    act(() => {
      maps.at(-1)?.handlers.get('webglcontextlost')?.();
      vi.advanceTimersByTime(RESTORE_WAIT_MS);
    });
    webgl.fails = false;
    act(() => {
      vi.advanceTimersByTime(RESTORE_WAIT_MS);
    });
    expect(maps).toHaveLength(drawn + 2);
    expect(again.container.querySelectorAll('.dashboard-bikes-map')).toHaveLength(1);
    vi.useRealTimers();
  });
});
