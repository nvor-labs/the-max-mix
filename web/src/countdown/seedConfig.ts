// Copies the kiosk's config from production (countdown.run) to the server it moved to from there (beta, on
// countdown.build), so a Pi moved from stable to beta opens with the settings it had. The copy only ever goes that way,
// once for each move (matchIdentityToApi marks it), from the config the kiosk put away when it moved: never from beta
// to production, and never at a start on beta that isn't a move. Each section goes through the same save as Settings'
// (PUT /api/devices/config/{section}), one after another, each with the version the one before answered as If-Match.
// Production's server is never asked (what is copied is the config the kiosk kept from it), so the copy needs nothing
// of the production identity: the dev server is read and written as every other call of the kiosk's is, with the
// token the Pi keeps for the dev device, or its secret (serverClient).

import type { ConfigResponse, TouchscreenConfig } from 'countdown-api';
import { getConfig, putConfigSection } from '../../../vendor/countdown-api/src/countdown_api/client';
import type { Client } from '../../../vendor/countdown-api/src/countdown_api/client';
import { cacheDeviceConfig, serverClient } from './config';
import {
  clearSeedFromProdPending,
  isSeedFromProdPending,
  PRODUCTION_API,
  productionConfigSnapshot
} from './registration';
import { countdownApi } from './server';

/** Every section of a touchscreen's config its owner saves (countdown-api's ConfigSection, a touchscreen's). */
const SEED_SECTIONS = [
  'clock_format',
  'language',
  'style',
  'display',
  'lyrics',
  'holidays',
  'podcasts',
  'lights',
  'bikes',
  'parcels',
  'arrivals',
  'weather',
  'notice_board'
] as const;
type SeedSection = (typeof SEED_SECTIONS)[number];

function isTouchscreen(config: ConfigResponse | null | undefined): config is TouchscreenConfig {
  return config?.type === 'touchscreen';
}

/**
 * Whether a section is left as the server has it: production's config is from before the section was added, has no
 * place for the weather or no postcode for the notice board (which the server won't take), or is the same already.
 */
function isSkipped(section: SeedSection, production: TouchscreenConfig, current: TouchscreenConfig): boolean {
  const value = production[section];
  if (value === undefined) return true;
  if (section === 'weather' && production.weather.key === null) return true;
  if (section === 'notice_board' && production.notice_board.postcode === null) return true;
  return JSON.stringify(value) === JSON.stringify(current[section]);
}

/** The config as the server has it now, and its version; null when it can't be read. */
async function readConfig(client: Client): Promise<{ config: TouchscreenConfig; version: string } | null> {
  try {
    const { data, response } = await getConfig(client);
    const version = response.headers.get('ETag');
    return version && response.ok && isTouchscreen(data) ? { config: data, version } : null;
  } catch {
    return null;
  }
}

async function seed(): Promise<TouchscreenConfig | null> {
  if (!isSeedFromProdPending() || countdownApi() === PRODUCTION_API) return null;
  // Not paired on this server yet: the copy waits until it is (the setup wizard's, after the account).
  const client = serverClient();
  if (!client) return null;
  const production = productionConfigSnapshot();
  if (!production) {
    clearSeedFromProdPending();
    return null;
  }
  const read = await readConfig(client);
  // The server can't be reached: the copy is still to be made, at the next start.
  if (!read) return null;
  let { config: current, version } = read;
  for (const section of SEED_SECTIONS) {
    if (isSkipped(section, production, current)) continue;
    try {
      // Each save is made to the version the one before answered, so they go one at a time.
      // eslint-disable-next-line no-await-in-loop
      const { data, response } = await putConfigSection(client, { section }, {}, production[section] as never, {
        headers: { 'If-Match': version }
      });
      if (response.ok && isTouchscreen(data)) {
        current = data;
        version = response.headers.get('ETag') ?? version;
      } else if (response.status === 409) {
        // Saved since from elsewhere: the rest go on from the config as it is now.
        console.warn(`The config changed while production's ${section} was copied`);
        // eslint-disable-next-line no-await-in-loop
        const again = await readConfig(client);
        if (again) ({ config: current, version } = again);
      } else {
        // One section the server won't take (a place it can't find, a schema it has moved on from) leaves the rest.
        console.warn(`The server refused production's ${section} (${response.status})`);
      }
    } catch (error) {
      console.warn(`The server did not answer production's ${section}`, error);
    }
  }
  cacheDeviceConfig(current);
  clearSeedFromProdPending();
  return current;
}

let inFlight: Promise<TouchscreenConfig | null> | null = null;

/**
 * Copies production's config to this server, once the kiosk has moved here from production and is paired here, and
 * answers the config as this server then has it; null when there is nothing to copy now. A section the server refuses
 * is left as it was. When this server can't be reached, the copy is left for the next start. Calls made while one is
 * under way share it.
 */
export function seedConfigFromProduction(): Promise<TouchscreenConfig | null> {
  inFlight ??= seed().finally(() => {
    inFlight = null;
  });
  return inFlight;
}
