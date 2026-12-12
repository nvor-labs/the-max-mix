// The Bikes tab's props (dashboard/props.ts) from what countdown-server stored near the kiosk (StoredBikes).

import type { StoredBikes } from 'countdown-api';
import type { BikesTabProps } from '../dashboard/props';
import { BIKES_STALE_MS } from './board';
import { brandLogo } from './brands';
import { parkedBrands, rentableCount, stationLevel, vehicleDot } from './nearby';

/** The Bikes tab at `now`. */
export function bikesTab(bikes: StoredBikes, now: Date): BikesTabProps {
  // The companies with vehicles parked here, each in its brand's colours, for the dots and the legend, and with its logo.
  const { parking, coloursOf } = parkedBrands(bikes);
  return {
    home: bikes.position,
    stations: bikes.stations.map(station => ({
      key: `${station.system_id}/${station.id}`,
      name: station.name,
      latitude: station.latitude,
      longitude: station.longitude,
      count: station.renting ? rentableCount(station) : 0,
      ebikes: station.renting ? station.available.ebike : 0,
      level: stationLevel(station)
    })),
    vehicles: bikes.vehicles.map(vehicle => vehicleDot(vehicle, coloursOf)),
    brands: parking
      .map(system => ({ id: system.id, name: system.name, ...coloursOf(system.id), logo: brandLogo(system.name) }))
      .toSorted((a, b) => a.name.localeCompare(b.name)),
    credits: bikes.systems.map(system => system.attribution ?? system.name),
    closed: bikes.stations.find(station => stationLevel(station) === 'closed')?.name ?? null,
    stale: now.getTime() - Date.parse(bikes.fetched_at) > BIKES_STALE_MS
  };
}
