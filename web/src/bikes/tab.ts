// The Bikes tab's props (dashboard/props.ts) from what countdown-server stored near the kiosk (StoredBikes).

import type { BikeVehicle, StoredBikes } from 'countdown-api';
import type { BikesTabProps } from '../dashboard/props';
import { BIKES_STALE_MS } from './board';
import { brandColours, brandLogo } from './brands';
import { rentableCount, stationLevel } from './nearby';

const vehicleKey = (vehicle: BikeVehicle) =>
  `${vehicle.system_id}@${String(vehicle.latitude)},${String(vehicle.longitude)}`;

/** The Bikes tab at `now`. */
export function bikesTab(bikes: StoredBikes, now: Date): BikesTabProps {
  // The companies with vehicles parked here, each in its brand's colours, for the dots and the legend, and with its logo.
  const parking = bikes.systems.filter(system => bikes.vehicles.some(vehicle => vehicle.system_id === system.id));
  const colours = brandColours(parking);
  const coloursOf = (id: string) => colours.get(id) ?? { fill: '#fff', ring: '#fff' };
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
    vehicles: bikes.vehicles.map(vehicle => ({
      key: vehicleKey(vehicle),
      ...coloursOf(vehicle.system_id),
      latitude: vehicle.latitude,
      longitude: vehicle.longitude
    })),
    brands: parking
      .map(system => ({ id: system.id, name: system.name, ...coloursOf(system.id), logo: brandLogo(system.name) }))
      .toSorted((a, b) => a.name.localeCompare(b.name)),
    credits: bikes.systems.map(system => system.attribution ?? system.name),
    closed: bikes.stations.find(station => stationLevel(station) === 'closed')?.name ?? null,
    stale: now.getTime() - Date.parse(bikes.fetched_at) > BIKES_STALE_MS
  };
}
