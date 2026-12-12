import { render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import ScooterMap from './ScooterMap';

// Every map MapLibre was asked for, with what it was told to do.
const maps = vi.hoisted(
  (): { jumpTo: ReturnType<typeof vi.fn>; resize: ReturnType<typeof vi.fn>; remove: ReturnType<typeof vi.fn> }[] => []
);

vi.mock('maplibre-gl', () => ({
  addProtocol: vi.fn(),
  setWorkerUrl: vi.fn(),
  Map: function MapLibreMap() {
    const map = { on: vi.fn(), once: vi.fn(), jumpTo: vi.fn(), resize: vi.fn(), remove: vi.fn() };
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
});
