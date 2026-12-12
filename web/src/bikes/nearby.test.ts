import type { BikeStation, StoredBikes } from 'countdown-api';
import { describe, expect, it } from 'vitest';
import fixture from '../../../vendor/countdown-api/src/countdown_api/fixtures/bikes.json';
import { metresFrom, rentableCount, stationLevel } from './nearby';

const stored = (key: string): StoredBikes => {
  const position = fixture.positions.find(entry => entry.key === key);
  if (!position) throw new Error(`no ${key} in bikes.json`);
  return position.value as StoredBikes;
};
const midtown = stored('v1:bikes:40.7580,-73.9855');
const oslo = stored('v1:bikes:59.9227,10.7586');

const station = (available: Partial<BikeStation['available']>, renting = true, returning = true): BikeStation => ({
  system_id: 'lyft_nyc',
  id: 'a',
  name: 'A',
  latitude: 0,
  longitude: 0,
  distance: 100,
  capacity: null,
  available: { bike: 0, ebike: 0, scooter: 0, cargo_bike: 0, moped: 0, other: 0, ...available },
  docks_available: null,
  renting,
  returning,
  reported_at: null
});

describe('stationLevel', () => {
  it('is plenty from 4 to rent, a few from 1 to 3, and empty with none', () => {
    expect(stationLevel(station({ bike: 4 }))).toBe('plenty');
    expect(stationLevel(station({ bike: 2, ebike: 1 }))).toBe('few');
    expect(stationLevel(station({ ebike: 1 }))).toBe('few');
    expect(stationLevel(station({}))).toBe('empty');
  });

  it('is closed when it neither rents nor takes back, and empty when it only takes back', () => {
    expect(stationLevel(station({ bike: 4 }, false, false))).toBe('closed');
    expect(stationLevel(station({ bike: 4 }, false, true))).toBe('empty');
    // Full, with nowhere to return to, but still renting: its count decides.
    expect(stationLevel(station({ bike: 3 }, true, false))).toBe('few');
  });

  it('counts every kind a station has to rent', () => {
    expect(rentableCount(station({ bike: 1, ebike: 1, scooter: 1, cargo_bike: 1 }))).toBe(4);
  });
});

describe('metresFrom', () => {
  it('places each station east and north of home, about as far as the provider measured it', () => {
    // The examples' distances are made up to within a percent.
    for (const bikes of [midtown, oslo]) {
      for (const { latitude, longitude, distance } of bikes.stations) {
        const { east, north } = metresFrom(bikes.position, latitude, longitude);
        expect(Math.abs(Math.hypot(east, north) - distance)).toBeLessThanOrEqual(distance / 100 + 1);
      }
    }
  });
});
