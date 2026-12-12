// cspell:ignore Birkelunden Bysykkel nord Olaf rydeoslo Ryes Schous Sofienbergparken voioslo
import type { StoredBikes } from 'countdown-api';
import { describe, expect, it } from 'vitest';
import rydeLogo from '../assets/bikes/ryde-logo.svg';
import voiLogo from '../assets/bikes/voi-logo.svg';
import fixture from '../../../vendor/countdown-api/src/countdown_api/fixtures/bikes.json';
import { BIKES_STALE_MS } from './board';
import { bikesTab } from './tab';

const [midtown, oslo, london] = fixture.positions.map(position => position.value as StoredBikes);
if (!midtown || !oslo || !london) throw new Error('bikes.json has changed');
const fetched = (bikes: StoredBikes) => new Date(Date.parse(bikes.fetched_at) + 60_000);

describe('the Bikes tab from what the server stored', () => {
  it('counts the e-bikes apart at each renting station, for its pin', () => {
    const tab = bikesTab(midtown, fetched(midtown));
    expect(tab.stations.map(({ name, count, ebikes }) => [name, count, ebikes])).toEqual([
      ['W 45 St & 8 Ave', 8, 2],
      ['Broadway & W 41 St', 1, 1],
      ['W 43 St & 6 Ave', 16, 4],
      ['W 41 St & 8 Ave', 12, 3],
      ['W 49 St & 8 Ave', 0, 0],
      ['8 Ave & W 52 St', 3, 0]
    ]);
    // None at a station that isn't renting.
    expect(bikesTab(oslo, fetched(oslo)).stations.find(station => station.level === 'closed')?.ebikes).toBe(0);
  });

  it("pins every station, coloured by how many it has, and every vehicle in its company's colours", () => {
    const tab = bikesTab(oslo, fetched(oslo));
    expect(tab.stations.map(({ name, count, level }) => [name, count, level])).toEqual([
      ['Olaf Ryes plass', 7, 'plenty'],
      ['Schous plass', 0, 'empty'],
      ['Birkelunden', 2, 'few'],
      ['Sofienbergparken nord', 0, 'closed']
    ]);
    const voi = { fill: '#f46b63', ring: '#fff' };
    const ryde = { fill: '#6bc64a', ring: '#111' };
    expect(tab.vehicles.map(({ fill, ring }) => ({ fill, ring }))).toEqual([voi, voi, ryde, voi]);
    // The legend: each company with vehicles parked here, by name, with its logo; Oslo Bysykkel only docks.
    expect(tab.brands).toEqual([
      { id: 'rydeoslo', name: 'Ryde', ...ryde, logo: rydeLogo },
      { id: 'voioslo', name: 'Voi', ...voi, logo: voiLogo }
    ]);
    expect(new Set(tab.vehicles.map(vehicle => vehicle.key)).size).toBe(4);
    expect(tab.home).toEqual(oslo.position);
  });

  it('credits each system as its terms ask, or by its name, and names the nearest closed station', () => {
    expect(bikesTab(midtown, fetched(midtown)).credits).toEqual(['Citi Bike', 'Data: Lime']);
    expect(bikesTab(oslo, fetched(oslo)).credits).toEqual(['Oslo Bysykkel', 'Voi', 'Ryde']);
    expect(bikesTab(oslo, fetched(oslo)).closed).toBe('Sofienbergparken nord');
    expect(bikesTab(midtown, fetched(midtown)).closed).toBeNull();
  });

  it('shows a position with nothing near as an empty map, and is stale once older than the provider keeps it', () => {
    const empty = bikesTab(london, fetched(london));
    expect(empty).toMatchObject({ stations: [], vehicles: [], credits: [], closed: null });
    const later = new Date(Date.parse(oslo.fetched_at) + BIKES_STALE_MS + 1);
    expect(bikesTab(oslo, later).stale).toBe(true);
  });
});
