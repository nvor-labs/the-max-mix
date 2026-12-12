// cspell:ignore Grønland
// The bikes and scooters the visual tests draw: countdown-api's examples, and the same moved over the map extract in
// test/fixtures, so the Bikes tab's and the scooters card's maps draw real streets under them.
import type { StoredBikes } from 'countdown-api';
import fixture from '../../../vendor/countdown-api/src/countdown_api/fixtures/bikes.json';
import { DASHBOARD_NOW } from '../../../e2e/fake-countdown';
import type { MapTiles } from '../bikes/mapTiles';
import extract from './fixtures/oslo-0184.pmtiles?url';

/** countdown-api's example at `key`, as if the provider fetched it at DASHBOARD_NOW. */
export function bikesAt(key: string): StoredBikes {
  const position = fixture.positions.find(entry => entry.key === key);
  if (!position) throw new Error(`no ${key} in bikes.json`);
  return { ...(position.value as StoredBikes), fetched_at: DASHBOARD_NOW.toISOString() };
}

/** Oslo 0184, Grønland, the middle of test/fixtures/oslo-0184.pmtiles: Protomaps' map round it, cut as countdown-server cuts a kiosk's. */
const HOME_0184 = { latitude: 59.9122, longitude: 10.758 };

/**
 * `bikes` moved, stations and vehicles alike, so its home is in 0184, each place as many metres north and east of home
 * as before: the same layout, drawn over the extract's real streets.
 */
export function in0184(bikes: StoredBikes): StoredBikes {
  const { latitude, longitude } = bikes.position;
  const radians = (degrees: number) => (degrees * Math.PI) / 180;
  // A degree of longitude is shorter further north.
  const east = Math.cos(radians(latitude)) / Math.cos(radians(HOME_0184.latitude));
  const move = <T extends { latitude: number; longitude: number }>(place: T): T => ({
    ...place,
    latitude: HOME_0184.latitude + place.latitude - latitude,
    longitude: HOME_0184.longitude + (place.longitude - longitude) * east
  });
  return {
    ...bikes,
    position: move(bikes.position),
    stations: bikes.stations.map(station => move(station)),
    vehicles: bikes.vehicles.map(vehicle => move(vehicle))
  };
}

/** The map extract round 0184, read from the test's own server. */
export const tiles0184 = (): MapTiles => ({ url: new URL(extract, location.href).href, headers: new Headers() });
