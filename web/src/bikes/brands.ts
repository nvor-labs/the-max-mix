// cspell:ignore dott
import boltLogo from '../assets/bikes/bolt-logo.svg';
import rydeLogo from '../assets/bikes/ryde-logo.svg';
import voiLogo from '../assets/bikes/voi-logo.svg';

// The colours the Bikes tab gives a company's parked vehicles: its brand's, from the table below, as GBFS feeds rarely
// carry one (brand_assets.color is optional, and Oslo's operators leave it out). A pin is filled with the brand's
// colour and ringed with its second colour, or white where it has none. A company not in the table takes the next
// colour of a palette clear of the stations' red and home's navy. The legend shows a known brand's logo where the table
// has one, bundled with the app so the kiosk needs no network for it, and the company's name where it has none.

/** How a company's vehicles are drawn: a fill, and the ring round it. */
export interface BrandColours {
  fill: string;
  ring: string;
}

/** The ring of a brand with no second colour, as every pin had before: it lifts the pin off the map. */
const WHITE = '#fff';

/**
 * Known brands by name, as their systems call themselves (lower case, letters only: "VOI" and "Voi" are both voi).
 * The colours are near their logos', to tell the companies apart on the map, not to match them exactly. `logo` is the
 * URL of the logo the legend shows in place of the name.
 */
const BRANDS: Record<string, { fill: string; ring?: string; logo?: string }> = {
  bolt: { fill: '#34d186', logo: boltLogo },
  dott: { fill: '#1fa9e8' },
  lime: { fill: '#3ecf3a' },
  ryde: { fill: '#6bc64a', ring: '#111', logo: rydeLogo },
  voi: { fill: '#f46b63', logo: voiLogo }
};

/** For companies not in the table, in turn. */
const PALETTE = ['#7c5cc4', '#2f8fd8', '#e08a2c', '#25a6a0', '#c2478f'];

const brandKey = (name: string) => name.toLowerCase().replaceAll(/[^a-z]/g, '');

/** The URL of the logo of the brand called `name`, or null where the table has none, for the legend to name it instead. */
export const brandLogo = (name: string): string | null => BRANDS[brandKey(name)]?.logo ?? null;

/**
 * Each of `systems`' colours, by id: its brand's where the table knows its name, else the palette's next, given out in
 * the order of the systems' ids so a company keeps its colour from one fetch to the next.
 */
export function brandColours(systems: readonly { id: string; name: string }[]): Map<string, BrandColours> {
  const colours = new Map<string, BrandColours>();
  let next = 0;
  const byId = systems.toSorted((a, b) => a.id.localeCompare(b.id));
  for (const system of byId) {
    const known = BRANDS[brandKey(system.name)];
    if (known) {
      colours.set(system.id, { fill: known.fill, ring: known.ring ?? WHITE });
    } else {
      colours.set(system.id, { fill: PALETTE[next % PALETTE.length] ?? WHITE, ring: WHITE });
      next += 1;
    }
  }
  return colours;
}
