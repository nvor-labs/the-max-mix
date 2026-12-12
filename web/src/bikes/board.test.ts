// cspell:ignore boltoslo rydeoslo voioslo
import type { BikeVehicle, StoredBikes } from 'countdown-api';
import { describe, expect, it } from 'vitest';
import fixture from '../../../vendor/countdown-api/src/countdown_api/fixtures/bikes.json';
import { BIKES_STALE_MS, bikesBoard } from './board';

const [midtown, oslo, london] = fixture.positions.map(position => position.value as StoredBikes);
if (!midtown || !oslo || !london) throw new Error('bikes.json has changed');
const fetched = (bikes: StoredBikes) => new Date(Date.parse(bikes.fetched_at) + 60_000);

/** A vehicle `distance` metres from Oslo's home, of `system_id`'s, a scooter unless `kind` says otherwise. */
const vehicle = (system_id: string, distance: number, kind: BikeVehicle['kind'] = 'scooter'): BikeVehicle => ({
  system_id,
  kind,
  latitude: oslo.position.latitude + distance / 110_574,
  longitude: oslo.position.longitude,
  distance,
  range: null
});

/** Oslo's systems with `vehicles` parked round home, and a Bolt system besides. */
const osloWith = (vehicles: BikeVehicle[]): StoredBikes => ({
  ...oslo,
  systems: [...oslo.systems, { id: 'boltoslo', name: 'Bolt', operator: 'Bolt', attribution: null }],
  vehicles
});

const distances = (bikes: StoredBikes) =>
  bikesBoard(bikes, fetched(bikes))?.scooters.map(scooter => {
    const found = bikes.vehicles.find(
      item => item.latitude === scooter.latitude && item.longitude === scooter.longitude
    );
    return found?.distance;
  });

describe('the scooters card from what the server stored', () => {
  it("shows Oslo's three scooters round home, in their brands' colours, and not the e-bike or the stations", () => {
    const board = bikesBoard(oslo, fetched(oslo));
    expect(board?.id).toBe('bikes');
    expect(board?.home).toEqual(oslo.position);
    expect(board?.scooters.map(({ fill, ring }) => ({ fill, ring }))).toEqual([
      { fill: '#f46b63', ring: '#fff' },
      { fill: '#f46b63', ring: '#fff' },
      // Ryde's dot is ringed in its own black.
      { fill: '#6bc64a', ring: '#111' }
    ]);
    expect(board?.scooters.map(scooter => scooter.key)).toEqual([
      'voioslo@59.92301,10.75902',
      'voioslo@59.92188,10.75701',
      'rydeoslo@59.92415,10.75633'
    ]);
    expect(board?.stale).toBe(false);
  });

  it('takes the three nearest whatever their company, nearest first, however the server ordered them', () => {
    const bikes = osloWith([
      vehicle('voioslo', 700),
      vehicle('boltoslo', 90),
      vehicle('rydeoslo', 410),
      vehicle('voioslo', 260),
      vehicle('boltoslo', 980)
    ]);
    expect(distances(bikes)).toEqual([90, 260, 410]);
    const fills = bikesBoard(bikes, fetched(bikes))?.scooters.map(scooter => scooter.fill);
    expect(new Set(fills)).toEqual(new Set(['#34d186', '#f46b63', '#6bc64a']));
  });

  it('shows only scooters: the e-bikes, bikes, mopeds and others parked nearer are left out', () => {
    const bikes = osloWith([
      vehicle('voioslo', 20, 'ebike'),
      vehicle('boltoslo', 30, 'moped'),
      vehicle('voioslo', 40, 'bike'),
      vehicle('voioslo', 50, 'other'),
      vehicle('rydeoslo', 600),
      vehicle('voioslo', 60, 'cargo_bike')
    ]);
    expect(distances(bikes)).toEqual([600]);
  });

  it('leaves out a scooter more than a kilometre away, and has no card with none nearer', () => {
    const edge = osloWith([vehicle('voioslo', 1000), vehicle('rydeoslo', 1001)]);
    expect(distances(edge)).toEqual([1000]);
    const far = osloWith([vehicle('voioslo', 1001)]);
    expect(bikesBoard(far, fetched(far))).toBeNull();
  });

  it('has no card without a scooter, whatever else is near', () => {
    // Midtown has stations and e-bikes, and no scooter; London has nothing.
    expect(bikesBoard(midtown, fetched(midtown))).toBeNull();
    expect(bikesBoard(london, fetched(london))).toBeNull();
  });

  it('is stale once older than the provider keeps it', () => {
    const at = (ms: number) => new Date(Date.parse(oslo.fetched_at) + ms);
    expect(bikesBoard(oslo, at(BIKES_STALE_MS))?.stale).toBe(false);
    expect(bikesBoard(oslo, at(BIKES_STALE_MS + 1))?.stale).toBe(true);
  });
});
