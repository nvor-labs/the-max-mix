// cspell:ignore dott rydeoslo voioslo
import { describe, expect, it } from 'vitest';
import boltLogo from '../assets/bikes/bolt-logo.svg';
import rydeLogo from '../assets/bikes/ryde-logo.svg';
import voiLogo from '../assets/bikes/voi-logo.svg';
import { brandColours, brandLogo } from './brands';

describe('brandColours', () => {
  it('gives a known brand its colours by name, whatever its case or city, ringed white where it has no second', () => {
    const colours = brandColours([
      { id: 'voioslo', name: 'VOI' },
      { id: 'rydeoslo', name: 'Ryde' },
      { id: 'lime_new_york', name: 'Lime' }
    ]);
    expect(colours.get('voioslo')).toEqual({ fill: '#f46b63', ring: '#fff' });
    expect(colours.get('rydeoslo')).toEqual({ fill: '#6bc64a', ring: '#111' });
    expect(colours.get('lime_new_york')).toEqual({ fill: '#3ecf3a', ring: '#fff' });
  });

  it("gives companies it doesn't know the palette in turn, by id, so each keeps its colour from one fetch to the next", () => {
    const first = brandColours([
      { id: 'zz_scooters', name: 'Zippy' },
      { id: 'aa_bikes', name: 'Pedalo' },
      { id: 'voioslo', name: 'Voi' }
    ]);
    const again = brandColours([
      { id: 'voioslo', name: 'Voi' },
      { id: 'aa_bikes', name: 'Pedalo' },
      { id: 'zz_scooters', name: 'Zippy' }
    ]);
    expect(first).toEqual(again);
    expect(first.get('aa_bikes')).toEqual({ fill: '#7c5cc4', ring: '#fff' });
    expect(first.get('zz_scooters')).toEqual({ fill: '#2f8fd8', ring: '#fff' });
  });
});

describe('brandLogo', () => {
  it("finds a known brand's logo by name, whatever its case, and none for a brand without one", () => {
    expect(brandLogo('Bolt')).toBe(boltLogo);
    expect(brandLogo('RYDE')).toBe(rydeLogo);
    expect(brandLogo('VOI')).toBe(voiLogo);
    // The legend names these instead.
    expect(brandLogo('Lime')).toBeNull();
    expect(brandLogo('Dott')).toBeNull();
    expect(brandLogo('Zippy')).toBeNull();
  });
});
