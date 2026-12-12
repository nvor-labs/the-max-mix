// What the scooters card and the Bikes tab make of the bikes and scooters countdown-server has near the kiosk's position
// (StoredBikes, from getBikes): how well stocked a station is, where a place is from home, and the colours a parked
// vehicle's pin is drawn in.

import type { BikePosition, BikeStation, BikeSystem, BikeVehicle, StoredBikes } from 'countdown-api';
import type { BikeLevel, BikeTabVehicle, MetresFromHome } from '../dashboard/props';
import { brandColours } from './brands';
import type { BrandColours } from './brands';

/** The most a station can have to rent and still have only a few; one more is plenty. */
const FEW_AT_MOST = 3;

/** Everything a station has to rent now, whatever its kind. */
export function rentableCount(station: BikeStation): number {
  return Object.values(station.available).reduce((sum, count) => sum + count, 0);
}

/** How well stocked a station is (BikeLevel), which colours its pin. */
export function stationLevel(station: BikeStation): BikeLevel {
  if (!station.renting && !station.returning) return 'closed';
  const count = station.renting ? rentableCount(station) : 0;
  if (count === 0) return 'empty';
  return count <= FEW_AT_MOST ? 'few' : 'plenty';
}

/** Metres in a degree of latitude, and of longitude at the equator. */
const METRES_PER_DEGREE_NORTH = 110_574;
const METRES_PER_DEGREE_EAST = 111_320;

/**
 * Where `latitude`, `longitude` is from `home`, in metres east and north: flat, which within the kilometre the provider
 * looks round is out by far less than a pin's width.
 */
export function metresFrom(home: BikePosition, latitude: number, longitude: number): MetresFromHome {
  const scale = Math.cos((home.latitude * Math.PI) / 180);
  return {
    east: (longitude - home.longitude) * METRES_PER_DEGREE_EAST * scale,
    north: (latitude - home.latitude) * METRES_PER_DEGREE_NORTH
  };
}

/** The companies with vehicles parked here, and each one's brand colours (brands.ts), the same on the card and the tab. */
export function parkedBrands(bikes: StoredBikes): {
  parking: BikeSystem[];
  coloursOf: (systemId: string) => BrandColours;
} {
  const parking = bikes.systems.filter(system => bikes.vehicles.some(vehicle => vehicle.system_id === system.id));
  const colours = brandColours(parking);
  return { parking, coloursOf: id => colours.get(id) ?? { fill: '#fff', ring: '#fff' } };
}

/** A parked vehicle's pin (BikeTabVehicle): where it is, which tells it apart, in its company's colours. */
export function vehicleDot(vehicle: BikeVehicle, coloursOf: (systemId: string) => BrandColours): BikeTabVehicle {
  return {
    key: `${vehicle.system_id}@${String(vehicle.latitude)},${String(vehicle.longitude)}`,
    ...coloursOf(vehicle.system_id),
    latitude: vehicle.latitude,
    longitude: vehicle.longitude
  };
}
