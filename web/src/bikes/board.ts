// The scooters card's props (dashboard/props.ts) from what countdown-server stored near the kiosk (StoredBikes).

import type { StoredBikes } from 'countdown-api';
import type { BikesBoardProps } from '../dashboard/props';
import { parkedBrands, vehicleDot } from './nearby';

/** How many scooters the card shows. */
const CARD_SCOOTERS = 3;
/** How far away a scooter may be and still be on the card, in metres: as far as the provider looks round home. */
const CARD_METRES = 1000;
/** The provider's value lives this long (its key's TTL): older than this, the card shows it dimmed. */
export const BIKES_STALE_MS = 180_000;

/**
 * The scooters card at `now`: the three scooters nearest home, whatever their company, or null when there is no
 * scooter within a kilometre, and the card isn't among the boards at all. Only scooters: the stations, and the bikes
 * and mopeds parked away from them, are the Bikes tab's.
 */
export function bikesBoard(bikes: StoredBikes, now: Date): BikesBoardProps | null {
  const nearest = bikes.vehicles
    .filter(vehicle => vehicle.kind === 'scooter' && vehicle.distance <= CARD_METRES)
    .toSorted((first, second) => first.distance - second.distance)
    .slice(0, CARD_SCOOTERS);
  if (nearest.length === 0) return null;
  const { coloursOf } = parkedBrands(bikes);
  return {
    id: 'bikes',
    home: bikes.position,
    scooters: nearest.map(vehicle => vehicleDot(vehicle, coloursOf)),
    now,
    stale: now.getTime() - Date.parse(bikes.fetched_at) > BIKES_STALE_MS
  };
}
