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
 * Whether a section is left as the server has it: the config copied is from before the section was added, has no
 * place for the weather or no postcode for the notice board (which the server won't take), or is the same already.
 */
function isSkipped(section: SeedSection, config: TouchscreenConfig, current: TouchscreenConfig): boolean {
  const value = config[section];
  if (value === undefined) return true;
  if (section === 'weather' && config.weather.key === null) return true;
  if (section === 'notice_board' && config.notice_board.postcode === null) return true;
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

/** The sections Location sets in the setup wizard. */
const PLACE_SECTIONS = new Set<SeedSection>(['arrivals', 'weather', 'notice_board']);

/**
 * Saves `config`'s sections to this server as the kiosk's own, and answers the config as the server then has it, and
 * whether it answered every save (`isWhole`); null when it can't be read, so nothing was saved. A section the server
 * refuses is left as it was. With `keepsPlace`, a
 * server that has the kiosk's postcode keeps it, and the weather's place and the stops with it. `whose` names the
 * config in the log.
 */
export async function copyConfig(
  config: TouchscreenConfig,
  whose: string,
  keepsPlace = false
): Promise<{ config: TouchscreenConfig; isWhole: boolean } | null> {
  const client = serverClient();
  const read = client && (await readConfig(client));
  if (!read) return null;
  let { config: current, version } = read;
  let isWhole = true;
  const isPlaceKept = keepsPlace && current.notice_board.postcode !== null;
  for (const section of SEED_SECTIONS) {
    if (isSkipped(section, config, current) || (isPlaceKept && PLACE_SECTIONS.has(section))) continue;
    try {
      // Each save is made to the version the one before answered, so they go one at a time.
      // eslint-disable-next-line no-await-in-loop
      const { data, response } = await putConfigSection(client, { section }, {}, config[section] as never, {
        headers: { 'If-Match': version }
      });
      if (response.ok && isTouchscreen(data)) {
        current = data;
        version = response.headers.get('ETag') ?? version;
      } else if (response.status === 409) {
        // Saved since from elsewhere: the rest go on from the config as it is now.
        console.warn(`The config changed while ${whose} ${section} was copied`);
        // eslint-disable-next-line no-await-in-loop
        const again = await readConfig(client);
        if (again) ({ config: current, version } = again);
      } else {
        // One section the server won't take (a place it can't find, a schema it has moved on from) leaves the rest.
        console.warn(`The server refused ${whose} ${section} (${response.status})`);
      }
    } catch (error) {
      isWhole = false;
      console.warn(`The server did not answer ${whose} ${section}`, error);
    }
  }
  cacheDeviceConfig(current);
  return { config: current, isWhole };
}

async function seed(): Promise<TouchscreenConfig | null> {
  // Not paired on this server yet: the copy waits until it is (the setup wizard's, after the account).
  if (!isSeedFromProdPending() || countdownApi() === PRODUCTION_API || !serverClient()) return null;
  const production = productionConfigSnapshot();
  if (!production) {
    clearSeedFromProdPending();
    return null;
  }
  const copied = await copyConfig(production, 'production’s');
  // The server can't be reached: the copy is still to be made, at the next start.
  if (copied) clearSeedFromProdPending();
  return copied?.config ?? null;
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
