// The owner's setup, kept on the Pi for testing the setup wizard ("Keep my setup for testing" in the debug console), and
// put back by holding the logo in the wizard (components/setup/SetupWizard.tsx). The Pi keeps it all in one file, which
// a factory reset leaves (server/src/test-setup.ts), and sees to its own part: the Wi-Fi, the phones, Soloist. This is
// the app's: the people with their Spotify sign-ins, and the kiosk's device on each countdown-server with its config.
//
// While it is kept, the app sends its part whenever it has changed, a device from the moment it is linked: a wizard
// that is wiped halfway has then still left the device that replaced the one before.
//
// A restore goes over reloads, and over the session's restart at its end, in which Chromium can lose what was stored
// just before. So the Pi remembers it is restoring until an app that has finished the setup has been up for a while,
// and every start until then puts back what is missing.
import type { ConfigResponse, TouchscreenConfig } from 'countdown-api';
import { adoptPeople, storedPeople } from '../spotify/auth';
import { isLocalCopy } from '../utils/handover';
import { isKiosk } from '../utils/kiosk';
import { KIOSK_SERVICE } from '../utils/kioskService';
import type { KeptDevice } from './registration';
import { adoptDevice, kioskDevices, needsSetup, PRODUCTION_API } from './registration';
import { copyConfig } from './seedConfig';
import { countdownApi } from './server';

/** How often the app looks whether its part has changed. */
export const SAVE_EVERY_MS = 5000;
/** How often it is sent unchanged, for the Pi to keep what has changed of its own (the network, the phones). */
export const SAVE_ANYWAY_MS = 5 * 60_000;
/** How long the app has been up, the setup finished, when a restore is over: Chromium has long written its storage. */
export const CONFIRM_AFTER_MS = 60_000;
/** The longest a start waits for the Pi to say what is kept, as the app is not drawn until then. */
const STATE_TIMEOUT_MS = 3000;

/** What the Pi says (GET /test-setup). */
interface KeptSetup {
  on: boolean;
  restoring: boolean;
  joining: boolean;
  people: string | null;
  devices: Record<string, KeptDevice>;
}

let kept: KeptSetup | null = null;

async function readKept(): Promise<KeptSetup | null> {
  try {
    const response = await fetch(`${KIOSK_SERVICE}/test-setup`, { signal: AbortSignal.timeout(STATE_TIMEOUT_MS) });
    return response.ok ? ((await response.json()) as KeptSetup) : null;
  } catch {
    // The Pi's service is down, or one from before this.
    return null;
  }
}

async function post(path: string, body: string): Promise<boolean> {
  try {
    const response = await fetch(`${KIOSK_SERVICE}/test-setup${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body
    });
    return response.ok;
  } catch {
    return false;
  }
}

/** Whether a setup can be kept here: on the kiosk, in the copy of the app the Pi serves, the only one it tells. */
export function canKeepSetup(origin = location.origin): boolean {
  return isKiosk() && isLocalCopy(origin);
}

export function isSetupKept(): boolean {
  return kept?.on === true;
}

/** Whether a restore is under way, as of this start. */
export function isRestoringSetup(): boolean {
  return kept?.restoring === true;
}

/** Whether the Pi was joining the kept network, as of this start. */
export function wasJoiningKeptWifi(): boolean {
  return kept?.joining === true;
}

/** Whether the Pi is joining the kept network now. */
export async function isJoiningKeptWifi(): Promise<boolean> {
  const now = await readKept();
  return now?.joining === true;
}

/** Puts back the app's part, as far as this run has none of its own. */
async function adopt({ people, devices }: KeptSetup): Promise<void> {
  try {
    if (people !== null) adoptPeople(people);
    await Promise.all(Object.entries(devices).map(([api, device]) => adoptDevice(api, device)));
  } catch (error) {
    // Storage is unavailable: the wizard asks for the rest.
    console.warn('The kept setup could not be stored', error);
  }
}

/** The save under way or last made, by what it held, and when. */
let sent = { body: '', at: 0 };

async function save(): Promise<void> {
  if (!isSetupKept()) return;
  // A setup that isn't finished may not have paired the phone yet: the one kept stays until it has.
  const people = storedPeople(needsSetup() ? kept?.people : null);
  const body = JSON.stringify({ people, devices: kioskDevices() });
  const now = Date.now();
  if (body === sent.body && now - sent.at < SAVE_ANYWAY_MS) return;
  const before = sent;
  sent = { body, at: now };
  if (!(await post('/save', body))) sent = before;
  else if (kept && people !== null) kept = { ...kept, people };
}

/** Ends a restore that is under way, so the next start puts nothing back; false when the Pi did not hear it. */
export async function endRestore(): Promise<boolean> {
  if (!kept?.restoring) return true;
  if (!(await post('/done', '{}'))) return false;
  kept = { ...kept, restoring: false };
  return true;
}

/**
 * At every start on the kiosk, once it has its identity on the server config.json names (matchIdentityToApi) and before
 * anything reads it: hears what the Pi keeps, goes on with a restore, and from then on keeps the app's part.
 */
export async function startTestSetup(origin = location.origin): Promise<void> {
  if (!canKeepSetup(origin)) return;
  const startedAt = Date.now();
  kept = await readKept();
  if (kept?.restoring) await adopt(kept);
  const tick = async () => {
    if (Date.now() - startedAt >= CONFIRM_AFTER_MS && !needsSetup()) await endRestore();
    await save();
  };
  setInterval(() => void tick(), SAVE_EVERY_MS);
}

/** Keeps the setup from now on, or deletes what is kept; false when the Pi did not do it. */
export async function setSetupKept(isOn: boolean): Promise<boolean> {
  if (!(await post('', JSON.stringify({ on: isOn })))) return false;
  kept = isOn ? await readKept() : null;
  sent = { body: '', at: 0 };
  await save();
  return true;
}

/**
 * Holding the logo: has the Pi put back its part and puts back the app's. True once the page is to be loaded again, to
 * go on with it all; false with nothing kept, or when the Pi does not answer.
 */
export async function restoreSetup(): Promise<boolean> {
  if (!isSetupKept() || !(await post('/restore', '{}'))) return false;
  const setup = await readKept();
  if (!setup) return false;
  await adopt(setup);
  return true;
}

/** The config kept from this server, or else from production, as a move to beta copies it (seedConfig.ts). */
function keptConfig(): TouchscreenConfig | null {
  const own = kept?.devices[countdownApi() ?? '']?.config;
  const stored = own ?? kept?.devices[PRODUCTION_API]?.config;
  if (typeof stored !== 'string') return null;
  try {
    const config = JSON.parse(stored) as ConfigResponse | null;
    return config?.type === 'touchscreen' ? config : null;
  } catch {
    return null;
  }
}

/**
 * Saves the kept config to the server for the device the kiosk now is; with `keepsPlace` (this run is past Location),
 * not over a place set in this run. False when the server can't be reached, or not for all of it, for another try.
 */
export async function restoreConfig(keepsPlace: boolean): Promise<boolean> {
  const config = keptConfig();
  if (config === null) return true;
  const copied = await copyConfig(config, 'the kept', keepsPlace);
  return copied?.isWhole === true;
}
