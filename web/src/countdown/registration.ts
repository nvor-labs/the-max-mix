// The kiosk's identity on countdown-server. The kiosk makes up its own secret and keeps it, with the device ID the
// server gives it, in localStorage. A new kiosk registers itself through the screens' API (POST /api/devices/register,
// with the secret and the screen as the Pi reports it: its size, and whether its brightness can be set), which makes
// it a device nobody owns yet. It then shows a QR code of the settings site's pairing page with its pairing token (a
// hash of its secret's hash, so nothing secret is in it); whoever scans it signs in on their phone and becomes its
// owner. The kiosk asks the server every few seconds whether it has an owner, and keeps its device ID once it has.
// Nothing signs in on the kiosk itself, so no sign-in is left waiting on its screen for someone to come by.
//
// The first-time setup is followed on the server too (GET and PUT /api/devices/setup), so the kiosk and its owner's
// phone show the same step. The kiosk tells the server what only it knows: as soon as it is registered, what its first
// person's Spotify sign-in asks for, with the challenge of a PKCE verifier it keeps here until that sign-in is done
// (the server makes the sign-in from it when the phone gets there, and the kiosk exchanges Spotify's code itself), and
// the name its Soloist goes by in Spotify, which is the kiosk's own; later, whether Soloist is signed in, and whether
// the phone is paired.
//
// Once someone owns the kiosk, the server makes it an OAuth client in its Pocket ID, in the request the kiosk asks for it
// with (POST /api/devices/oauth-client, with the secret, which is the client's secret too). The kiosk hands the client
// to the Pi (POST /oauth/client), which keeps it beside the identity and gets its short-lived tokens with it; the app
// asks the Pi for one before each of its calls to the server (kioskAccessToken). A kiosk with no client there, or on a
// server that makes none, sends its secret, as before. The server deletes the client when the screen is unlinked, and
// makes it again when the screen asks once it is owned again: a kiosk whose Pi says Pocket ID refuses its client asks
// the server for it and hands it over again (renewOAuthClient).

import type {
  ConfigResponse,
  DeviceRegistration,
  SetupReport,
  SetupStatus,
  TouchscreenConfig,
  TouchscreenRegistration
} from 'countdown-api';
import {
  createDeviceOAuthClient,
  getAccount,
  getSetup,
  registerDevice,
  reportSetup
} from '../../../vendor/countdown-api/src/countdown_api/client';
import type { Client } from '../../../vendor/countdown-api/src/countdown_api/client';
import { BRAND_NAME, OWN_NAME } from '../brand';
import { challengeFor, newVerifier, peopleOnKiosk, SCOPES } from '../spotify/auth';
import { getClientId } from '../spotify/settings';
import { isLocalCopy } from '../utils/handover';
import { isKiosk, kioskSetupDoneFor } from '../utils/kiosk';
import { KIOSK_SERVICE } from '../utils/kioskService';
import { appVersion } from '../config/runtimeConfig';
import { countdownApi, countdownServer } from './server';

const SECRET_KEY = 'maxmix.deviceSecret';
const DEVICE_ID_KEY = 'maxmix.deviceId';
const DEVICE_ID_PATTERN = /^[\w-]{1,64}$/;
// '1' once the first-time setup wizard is done (components/setup/SetupWizard.tsx), SETUP_AGAIN while a finished one is
// gone through again from one of its steps (setUpAgain.ts).
const SETUP_DONE_KEY = 'maxmix.setupDone';
const SETUP_AGAIN = 'again';
// The PKCE verifier of the first person's Spotify sign-in, from the kiosk's first setup report until they are signed
// in: pairing reloads the page in between.
const SETUP_VERIFIER_KEY = 'maxmix.setupVerifier';
// The screens' API the items below belong to, and where another API's are put away (matchIdentityToApi).
const IDENTITY_API_KEY = 'maxmix.deviceApi';
const PUT_AWAY_PREFIX = 'maxmix.identityFor:';
const DEVICE_CONFIG_KEY = 'maxmix.deviceConfig';
/** What is the kiosk's on one countdown-server: its identity, its setup there and the config it last read. */
const PER_SERVER_KEYS = [SECRET_KEY, DEVICE_ID_KEY, SETUP_DONE_KEY, SETUP_VERIFIER_KEY, DEVICE_CONFIG_KEY];
/** The production screens' API, the one stable builds name (server/src/registry.ts's REGISTRY_API). */
export const PRODUCTION_API = 'https://api.countdown.run';
// Set when the kiosk moves from the production API to another (stable to beta), until the production config it put
// away has been copied to that one (countdown/seedConfig.ts). The kiosk's, not one server's, so not in PER_SERVER_KEYS.
const SEED_FROM_PROD_PENDING_KEY = 'maxmix.seedFromProdPending';

/** The kiosk's secret and the device ID the server gave it, once it is registered. */
export interface DeviceCredentials {
  deviceId: string;
  secret: string;
}

function read(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function canStore(): boolean {
  try {
    localStorage.setItem('maxmix.storageCheck', '1');
    localStorage.removeItem('maxmix.storageCheck');
    return true;
  } catch {
    return false;
  }
}

/** The kiosk's credentials, or null until it is registered and someone owns it. */
export function deviceCredentials(): DeviceCredentials | null {
  const deviceId = read(DEVICE_ID_KEY);
  const secret = read(SECRET_KEY);
  return deviceId && secret ? { deviceId, secret } : null;
}

/** How long the kiosk leaves it before it asks the server again for a client the Pi still has no token with. */
export const CLIENT_RENEWAL_INTERVAL_MS = 60_000;

// When the server was last asked for each API's client on the Pi's behalf (renewOAuthClient), and that asking. Each
// of the app's calls reads the token, so without it a client Pocket ID refuses would have every call ask the server.
const renewals = new Map<string, { at: number; done: Promise<void> }>();

/**
 * Forgets the device ID and the secret, so the next start is a new screen to the server and goes through the setup
 * wizard again (Set up again from Account in the debug console).
 */
export function forgetRegistration(): void {
  renewals.clear();
  try {
    localStorage.removeItem(IDENTITY_API_KEY);
    localStorage.removeItem(DEVICE_ID_KEY);
    localStorage.removeItem(SECRET_KEY);
    localStorage.removeItem(SETUP_DONE_KEY);
    localStorage.removeItem(SETUP_VERIFIER_KEY);
    localStorage.removeItem(SEED_FROM_PROD_PENDING_KEY);
  } catch {
    // Storage is unavailable, so there was nothing kept to forget.
  }
}

/**
 * Makes the kiosk's identity the one for the screens' API its config.json names, before anything reads it. A Pi moved
 * between stable (countdown.run) and beta (countdown.build) keeps the same storage, since the Pi serves both from one
 * origin, but is a different device on each server: the other server's secret, device ID, setup and config are put
 * away, and this server's come back when it had some, so a Pi back on stable is its old device there again. A kiosk
 * whose identity names no server yet (from before this) keeps it for this one.
 *
 * A move from production to another server (stable to beta) marks the production config as to be copied there
 * (seedConfigFromProduction); a move back to production drops that mark. A start on the same server changes neither.
 */
export function matchIdentityToApi(): void {
  const api = countdownApi();
  if (!api) return;
  try {
    const owner = localStorage.getItem(IDENTITY_API_KEY);
    if (owner !== null && owner !== api) {
      const items = Object.fromEntries(
        PER_SERVER_KEYS.flatMap(key => {
          const value = localStorage.getItem(key);
          return value === null ? [] : [[key, value]];
        })
      );
      localStorage.setItem(`${PUT_AWAY_PREFIX}${owner}`, JSON.stringify(items));
      for (const key of PER_SERVER_KEYS) localStorage.removeItem(key);
      const kept = localStorage.getItem(`${PUT_AWAY_PREFIX}${api}`);
      if (kept !== null) {
        const keptItems = Object.entries(JSON.parse(kept) as Record<string, unknown>);
        for (const [key, value] of keptItems) {
          if (typeof value === 'string' && PER_SERVER_KEYS.includes(key)) localStorage.setItem(key, value);
        }
        localStorage.removeItem(`${PUT_AWAY_PREFIX}${api}`);
      }
      if (owner === PRODUCTION_API) localStorage.setItem(SEED_FROM_PROD_PENDING_KEY, '1');
      else if (api === PRODUCTION_API) localStorage.removeItem(SEED_FROM_PROD_PENDING_KEY);
    }
    localStorage.setItem(IDENTITY_API_KEY, api);
  } catch {
    // Storage is unavailable, so there is no identity to match.
  }
}

/** A device of the kiosk's on one server, with the config it last had from it (countdown/testSetup.ts). */
export interface KeptDevice extends DeviceCredentials {
  config: string | null;
}

/** The device in one server's items, once it is registered there; its config only once its setup is finished. */
function deviceOf(items: Record<string, unknown>): KeptDevice | null {
  const deviceId = items[DEVICE_ID_KEY];
  const secret = items[SECRET_KEY];
  if (typeof deviceId !== 'string' || !deviceId || typeof secret !== 'string' || !secret) return null;
  const config = items[SETUP_DONE_KEY] === '1' ? items[DEVICE_CONFIG_KEY] : null;
  return { deviceId, secret, config: typeof config === 'string' ? config : null };
}

/** The kiosk's device on every server it has one on, by its API: this server's, and those put away. */
export function kioskDevices(): Record<string, KeptDevice> {
  const devices: Record<string, KeptDevice> = {};
  const keep = (api: string | null, items: Record<string, unknown>) => {
    const device = deviceOf(items);
    if (api && device) devices[api] = device;
  };
  try {
    keep(countdownApi(), Object.fromEntries(PER_SERVER_KEYS.map(key => [key, read(key)])));
    for (let index = 0; index < localStorage.length; index++) {
      const key = localStorage.key(index);
      if (!key?.startsWith(PUT_AWAY_PREFIX)) continue;
      const items = JSON.parse(read(key) ?? 'null') as Record<string, unknown> | null;
      if (items) keep(key.slice(PUT_AWAY_PREFIX.length), items);
    }
  } catch {
    // Storage is unavailable, or holds something that is no identity: those found so far are all there is.
  }
  return devices;
}

/** The longest a kept device waits for the server to say whether someone has just linked the one the kiosk is. */
const ADOPT_TIMEOUT_MS = 5000;

/**
 * Goes back to a device the kiosk was, on `api`. On another server than this one it is put away, for when the kiosk is
 * back there. On this one the kiosk takes its secret and registers with it as with its own (useRegistration), which
 * says whether it still has an owner; but not when the kiosk has a device here already, or its owner has just linked
 * the one it shows the code of.
 */
export async function adoptDevice(api: string, device: KeptDevice): Promise<void> {
  if (api === countdownApi()) {
    const current = read(SECRET_KEY);
    if (current === device.secret || deviceCredentials()) return;
    if (current !== null) {
      const state = await Promise.race([
        pairingState(current),
        new Promise(resolve => setTimeout(resolve, ADOPT_TIMEOUT_MS))
      ]);
      if (state === 'paired' || deviceCredentials()) return;
    }
    localStorage.setItem(SECRET_KEY, device.secret);
  } else if (read(`${PUT_AWAY_PREFIX}${api}`) === null) {
    const items = {
      [SECRET_KEY]: device.secret,
      [DEVICE_ID_KEY]: device.deviceId,
      ...(device.config !== null && { [SETUP_DONE_KEY]: '1', [DEVICE_CONFIG_KEY]: device.config })
    };
    localStorage.setItem(`${PUT_AWAY_PREFIX}${api}`, JSON.stringify(items));
  }
}

/** What the kiosk put away of its identity on production, while it is on another server; null when there is none. */
function productionItems(): Record<string, unknown> | null {
  if (countdownApi() === PRODUCTION_API) return null;
  const kept = read(`${PUT_AWAY_PREFIX}${PRODUCTION_API}`);
  if (kept === null) return null;
  try {
    const items = JSON.parse(kept) as unknown;
    return typeof items === 'object' && items !== null ? (items as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** Whether the kiosk, on another server, is a device on production too: a Pi moved from stable to beta. */
export function hasProductionIdentity(): boolean {
  const deviceId = productionItems()?.[DEVICE_ID_KEY];
  return typeof deviceId === 'string' && deviceId.length > 0;
}

/** The credentials the kiosk put away of its device on production, while it is on another server; null with none. */
function productionCredentials(): DeviceCredentials | null {
  const items = productionItems();
  const deviceId = items?.[DEVICE_ID_KEY];
  const secret = items?.[SECRET_KEY];
  return typeof deviceId === 'string' && deviceId && typeof secret === 'string' && secret ? { deviceId, secret } : null;
}

/**
 * The config the kiosk last got from production, as it put it away when it moved to another server; null on production
 * itself (the copy only ever goes from production), or when there is none.
 */
export function productionConfigSnapshot(): TouchscreenConfig | null {
  const stored = productionItems()?.[DEVICE_CONFIG_KEY];
  if (typeof stored !== 'string') return null;
  try {
    const config = JSON.parse(stored) as ConfigResponse | null;
    return config?.type === 'touchscreen' ? config : null;
  } catch {
    return null;
  }
}

/** Whether production's config is still to be copied to the server the kiosk moved to from it. */
export function isSeedFromProdPending(): boolean {
  return countdownApi() !== PRODUCTION_API && read(SEED_FROM_PROD_PENDING_KEY) === '1';
}

/** Production's config has been copied (or there was none to copy). */
export function clearSeedFromProdPending(): void {
  try {
    localStorage.removeItem(SEED_FROM_PROD_PENDING_KEY);
  } catch {
    // Storage is unavailable, so there was no mark kept.
  }
}

/** The kiosk's secret, made up (32 random bytes, as hex) the first time. */
export function deviceSecret(): string {
  const kept = read(SECRET_KEY);
  if (kept) return kept;
  const secret = toHex(crypto.getRandomValues(new Uint8Array(32)));
  localStorage.setItem(SECRET_KEY, secret);
  return secret;
}

function toHex(bytes: Uint8Array): string {
  return Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
}

async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return toHex(new Uint8Array(digest));
}

/** The secret's SHA-256 hash, as lowercase hex: what the server keeps of it. */
export function secretHash(secret: string): Promise<string> {
  return sha256Hex(secret);
}

/**
 * The pairing token the settings site's pairing page takes for this secret: the hex SHA-256 of "pairing:" and the
 * secret's hash, as countdown-server derives it (services/pairing.token_for). One-way from the secret.
 */
export async function pairingToken(secret: string): Promise<string> {
  return sha256Hex(`pairing:${await secretHash(secret)}`);
}

/** A release's tag (v1.2.3, v1.2.3-beta, v1.2.3-beta.2), which is what a build's version starts with, before its commit. */
const RELEASE_VERSION = /^v\d+\.\d+\.\d+(-beta(\.\d+)?)?(\+|$)/;

/**
 * The settings site's pairing page for a token, behind its sign-in: the address the kiosk's QR code holds. It says
 * which release the kiosk runs too (`v`, config.json's version), so that countdown-server takes the owner's phone
 * through that release's half of the setup (web/src/wizard). A build that is no release (dev) names none, and the
 * server shows the phone its own pages.
 */
export function pairingPageUrl(server: string, token: string, version = appVersion()): string {
  const url = new URL('/pair/add', server);
  if (RELEASE_VERSION.test(version)) url.searchParams.set('v', version);
  url.searchParams.set('t', token);
  return url.href;
}

/**
 * Whether the kiosk still has to go through its first-time setup (components/setup/SetupWizard.tsx) before anything
 * else: on the kiosk, with the server's settings site and API named in this build, the wizard not yet finished, and
 * storage that can keep the secret (without it, every start would be a new screen).
 */
export function needsSetup(): boolean {
  return (
    isKiosk() && countdownServer() !== null && countdownApi() !== null && read(SETUP_DONE_KEY) !== '1' && canStore()
  );
}

/**
 * Takes the kiosk's word that this device finished its setup, when the app's own record of it is missing. Done restarts
 * the session a second after it is written, and Chromium can stop before it has written its storage out; without this,
 * the browser that came back showed the wizard until countdown-server said the setup was done. Resolves once the
 * kiosk has answered (or not), before the app is drawn. Not while the setup is gone through again: it finished before.
 */
export async function restoreSetupDone(): Promise<void> {
  const credentials = deviceCredentials();
  if (!credentials || !needsSetup() || isSetupAgain()) return;
  if ((await kioskSetupDoneFor()) === credentials.deviceId) finishSetup();
}

/** The wizard is done: the next start opens the app. */
export function finishSetup(): void {
  try {
    localStorage.setItem(SETUP_DONE_KEY, '1');
  } catch {
    // Storage is unavailable: the wizard comes back at the next start, with every chapter ticked.
  }
}

/** Whether a setup that was finished before is being gone through again (setUpAgain.ts). */
export function isSetupAgain(): boolean {
  return read(SETUP_DONE_KEY) === SETUP_AGAIN;
}

/** Has the next start open the wizard on a setup that was finished, until it is again. */
export function reopenSetup(): void {
  try {
    localStorage.setItem(SETUP_DONE_KEY, SETUP_AGAIN);
  } catch {
    // Storage is unavailable, so the kiosk has no setup to go through (needsSetup).
  }
}

/** The verifier the kiosk keeps for its first person's Spotify sign-in, or null when there is none. */
export function setupVerifier(): string | null {
  return read(SETUP_VERIFIER_KEY);
}

/** The first person is signed in (or the kiosk is being forgotten): the verifier has done its work. */
export function forgetSetupVerifier(): void {
  try {
    localStorage.removeItem(SETUP_VERIFIER_KEY);
  } catch {
    // Storage is unavailable, so there was no verifier kept.
  }
}

/**
 * What the first person's Spotify sign-in asks for, with the challenge of the verifier the kiosk keeps for it: a new one
 * the first time, the same one after.
 */
export async function setupSignInRequest(): Promise<NonNullable<SetupReport['spotify']>> {
  let verifier = read(SETUP_VERIFIER_KEY);
  let challenge: string;
  if (verifier) {
    challenge = await challengeFor(verifier);
  } else {
    ({ verifier, challenge } = await newVerifier());
    try {
      localStorage.setItem(SETUP_VERIFIER_KEY, verifier);
    } catch {
      // Storage is unavailable: the sign-in can't be finished after a reload, and the phone is asked to try again.
    }
  }
  return { client_id: getClientId(), code_challenge: challenge, scope: SCOPES };
}

/**
 * The kiosk's first setup report: the name its Soloist goes by in Spotify (the kiosk's own, server/src/kiosk-name.ts),
 * so the owner's phone has it from the start; and what its first person's Spotify sign-in asks for
 * (setupSignInRequest), so the server can make that sign-in when the phone gets there. Once someone is active on the kiosk (as on a Pi moved from stable to beta, whose people stay), no
 * sign-in but that Spotify is signed in, and that their phone is paired when it is, so the phone skips those steps.
 * People who are signed in with nobody active (after Set up again from Account) skip nothing.
 */
export async function setupStart(): Promise<SetupReport> {
  const facts: SetupReport = { soloist_device: BRAND_NAME };
  const person = peopleOnKiosk().find(someone => someone.active);
  if (person) {
    return {
      ...facts,
      spotify_signed_in: true,
      ...(person.phoneAddress !== '' && { phone_paired: true })
    };
  }
  return { ...facts, spotify: await setupSignInRequest() };
}

/**
 * The screens' API for the setup routes, which take the kiosk's secret alone before anyone owns it; null with no
 * secret. Once someone owns it, they take its token, as its other calls do (config.ts's serverClient): a kiosk nobody
 * owns has no client of its own, and is never sent the token of one the Pi may still keep from before.
 */
function setupClient(): Client | null {
  const api = countdownApi();
  const secret = read(SECRET_KEY);
  if (!api || !secret) return null;
  return read(DEVICE_ID_KEY) ? kioskClient(api, secret) : { baseUrl: api, secret };
}

/**
 * Tells the server something of the kiosk's setup (PUT /api/devices/setup). Answers where the setup then stands, or
 * null when it can't be told now (the server can't be reached, or doesn't know the kiosk yet).
 */
export async function sendSetupReport(report: SetupReport, signal?: AbortSignal): Promise<SetupStatus | null> {
  const client = setupClient();
  if (!client) return null;
  try {
    const { data } = await reportSetup(client, report, { ...(signal && { signal }) });
    return data ?? null;
  } catch {
    return null;
  }
}

/**
 * Where the kiosk's setup stands (GET /api/devices/setup): `unreported` when the server has none for it (404: the
 * kiosk has never reported), or null when it can't be told now.
 */
export async function setupStatus(signal?: AbortSignal): Promise<SetupStatus | 'unreported' | null> {
  const client = setupClient();
  if (!client) return null;
  try {
    const { data, response } = await getSetup(client, {}, { ...(signal && { signal }) });
    return response.status === 404 ? 'unreported' : (data ?? null);
  } catch {
    return null;
  }
}

/**
 * The Pi's screen, as the kiosk's service reads it from the kernel (server/src/screen.ts), and which Pi it is
 * (server/src/serial.ts), so that a kiosk set up again can replace its earlier registration; none when it can't say.
 */
export type KioskScreen = Pick<TouchscreenRegistration, 'width' | 'height' | 'brightness_control'> &
  Pick<DeviceRegistration, 'serial'>;

/** The screen as the Pi reports it (GET /screen), or null when the Pi cannot say. */
export async function kioskScreen(): Promise<KioskScreen | null> {
  try {
    const response = await fetch(`${KIOSK_SERVICE}/screen`);
    if (!response.ok) return null;
    const { width, height, brightness_control, serial } = (await response.json()) as Record<string, unknown>;
    const isSize = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) > 0;
    return typeof brightness_control === 'boolean' && isSize(width) && isSize(height)
      ? { width, height, brightness_control, ...(typeof serial === 'string' && { serial }) }
      : null;
  } catch {
    return null;
  }
}

/**
 * Registers the kiosk with the screens' API as a touchscreen nobody owns yet (a repeat is fine: the same secret is
 * the same device). The kiosk says its name (`name`, web/src/brand.ts), which the server starts it with, so the other
 * kiosks' messages and the settings site call it that. Answers its device ID, or null when the server can't
 * be reached or refuses for now.
 */
export async function registerScreen(
  secret: string,
  screen: KioskScreen,
  name: string | undefined = OWN_NAME
): Promise<string | null> {
  const api = countdownApi();
  if (!api) return null;
  try {
    const { data } = await registerDevice(
      { baseUrl: api },
      { secret, type: 'touchscreen', ...screen, ...(name !== undefined && { name }) }
    );
    const deviceId = data?.device_id;
    return deviceId && DEVICE_ID_PATTERN.test(deviceId) ? deviceId : null;
  } catch {
    return null;
  }
}

/**
 * Whether someone owns the kiosk yet, by asking for its owner's account's links (GET /api/devices/account): `paired`,
 * `waiting` while nobody does (409), `unregistered` when the server doesn't know the secret (401: an unpaired screen
 * is dropped after a day), or `unknown` when the server can't be reached.
 */
export async function pairingState(secret: string): Promise<'paired' | 'waiting' | 'unregistered' | 'unknown'> {
  const api = countdownApi();
  if (!api) return 'unknown';
  try {
    const { response } = await getAccount({ baseUrl: api, secret });
    if (response.ok) return 'paired';
    if (response.status === 409) return 'waiting';
    if (response.status === 401) return 'unregistered';
    return 'unknown';
  } catch {
    return 'unknown';
  }
}

/** Keeps the device ID beside the secret, once someone owns the kiosk; false when storage can't keep it. */
export function keepDeviceId(deviceId: string): boolean {
  try {
    localStorage.setItem(DEVICE_ID_KEY, deviceId);
  } catch {
    return false;
  }
  void shareIdentity();
  return true;
}

/**
 * Hands the kiosk's identity on countdown-server to the Pi (POST /registry), on every start and once it is paired. The
 * Pi keeps it for its updater only when that server is the production one, the registry of every Pi's update channel
 * (server/src/registry.ts); a beta app's, on the dev server, is turned away. Only the copy the Pi serves itself hands it
 * over, and nothing comes of a failure: the next start tries again.
 */
export async function shareIdentity(origin = location.origin): Promise<void> {
  const credentials = deviceCredentials();
  const api = countdownApi();
  if (!credentials || !api || !isKiosk() || !isLocalCopy(origin)) return;
  try {
    await fetch(`${KIOSK_SERVICE}/registry`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ api, ...credentials })
    });
  } catch {
    // The Pi's service is down: the next start hands it over.
  }
}

/** What the server answered a kiosk that asked for its OAuth client (POST /api/devices/oauth-client). */
export type OAuthClientAnswer =
  /** Someone owns the kiosk, and its client is there (made now, or before): its ID, and the API it is for. */
  | { state: 'created'; api: string; clientId: string }
  /**
   * `waiting` while nobody owns it (409), `unregistered` when the server doesn't know the secret (401), `no-oauth` on
   * a server that makes no clients (404), `unknown` when it can't be told: the server can't be reached, or is one from
   * before this route, whose preflight the browser fails.
   */
  | { state: 'waiting' | 'unregistered' | 'no-oauth' | 'unknown' }
  /** Pocket ID couldn't make the client (503): how long the server asks the kiosk to wait, when the page may read it. */
  | { state: 'unavailable'; retryAfterMs: number | null };

/** An OAuth client's ID as the Pi keeps one (server/src/oauth-client.ts): the server's are `screen-<device id>`. */
const CLIENT_ID_PATTERN = /^[\w-]{1,128}$/;

/** A 503's Retry-After in milliseconds, or null when it has none in seconds (or CORS keeps it from the page). */
function retryAfterMs(response: Response): number | null {
  const seconds = Number(response.headers.get('Retry-After') ?? '');
  return Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : null;
}

/**
 * Asks the server for the OAuth client of the device with this secret on `api` (the kiosk's own server by default),
 * which it makes once someone owns the device, and answers the same one every time after. Always with the secret: it
 * is the one route of an owned device that takes no token.
 */
export async function askForOAuthClient(
  secret: string,
  api: string | null = countdownApi()
): Promise<OAuthClientAnswer> {
  if (!api) return { state: 'unknown' };
  try {
    const { data, response } = await createDeviceOAuthClient({ baseUrl: api, secret });
    if (response.ok) {
      const clientId = data?.client_id;
      return typeof clientId === 'string' && CLIENT_ID_PATTERN.test(clientId)
        ? { state: 'created', api, clientId }
        : { state: 'unknown' };
    }
    if (response.status === 409) return { state: 'waiting' };
    if (response.status === 401) return { state: 'unregistered' };
    if (response.status === 404) return { state: 'no-oauth' };
    if (response.status === 503) return { state: 'unavailable', retryAfterMs: retryAfterMs(response) };
    return { state: 'unknown' };
  } catch {
    return { state: 'unknown' };
  }
}

/** The kiosk's OAuth client on one screens' API, as the Pi keeps it (server/src/oauth-client.ts). */
export interface KioskOAuthClient extends DeviceCredentials {
  /** The screens' API the client is for, which its tokens name as their audience. */
  api: string;
  clientId: string;
}

/**
 * How long a call to the Pi's OAuth routes may take. The Pi itself waits 10 s for Pocket ID, so this is past that: a
 * token that is slow to come is still had, and a service that hangs doesn't hold the app's calls for good.
 */
const KIOSK_OAUTH_TIMEOUT_MS = 15_000;

/**
 * Hands a client to the Pi (POST /oauth/client): `kept` once it has it, `unwanted` when it keeps none for this API or
 * is a service from before these routes (any 4xx), so the kiosk carries on with its secret, and `failed` when it
 * couldn't take it now (it is down, or answered an error of its own).
 */
async function handOverOAuthClient(client: KioskOAuthClient): Promise<'kept' | 'unwanted' | 'failed'> {
  if (!isKiosk()) return 'unwanted';
  try {
    const response = await fetch(`${KIOSK_SERVICE}/oauth/client`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        api: client.api,
        deviceId: client.deviceId,
        clientId: client.clientId,
        secret: client.secret
      }),
      signal: AbortSignal.timeout(KIOSK_OAUTH_TIMEOUT_MS)
    });
    if (response.ok) return 'kept';
    return response.status >= 400 && response.status < 500 ? 'unwanted' : 'failed';
  } catch {
    return 'failed';
  }
}

/**
 * What the Pi answered a read of a token: the token; `no-client` when it has no client for the API (404); `refused`
 * when Pocket ID won't have the client it has (502), which the server deletes when the screen is unlinked and makes
 * again, the same, when the screen asks for it once it is owned again; `unavailable` for anything else, such as a
 * Pocket ID that can't be reached now (503), an API the Pi doesn't know (400), or no answer at all.
 */
type TokenRead = 'no-client' | 'refused' | 'unavailable' | { token: string };

// The reads under way, by their address: calls made while one is under way share its answer, so the app's first calls
// at a start, or a map's tiles all refused at once, ask the Pi (and through it Pocket ID) once.
const tokenReads = new Map<string, Promise<TokenRead>>();

async function fetchKioskToken(url: string): Promise<TokenRead> {
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(KIOSK_OAUTH_TIMEOUT_MS) });
    if (response.status === 404) return 'no-client';
    if (response.status === 502) return 'refused';
    if (response.status !== 200) return 'unavailable';
    const { accessToken } = (await response.json()) as { accessToken?: unknown };
    return typeof accessToken === 'string' && accessToken !== '' ? { token: accessToken } : 'unavailable';
  } catch {
    return 'unavailable';
  }
}

/** Asks the Pi for the token of its client for `api` (GET /oauth/token), past the one it keeps with `refresh`. */
function readKioskToken(api: string, refresh: boolean): Promise<TokenRead> {
  const url = new URL('/oauth/token', KIOSK_SERVICE);
  url.searchParams.set('api', api);
  if (refresh) url.searchParams.set('refresh', '1');
  let reading = tokenReads.get(url.href);
  if (!reading) {
    reading = fetchKioskToken(url.href).finally(() => tokenReads.delete(url.href));
    tokenReads.set(url.href, reading);
  }
  return reading;
}

/** The identity the kiosk has on `api`: its own on the server it is on, or the production one a beta app put away. */
function credentialsOn(api: string): DeviceCredentials | null {
  if (api === countdownApi()) return deviceCredentials();
  return api === PRODUCTION_API ? productionCredentials() : null;
}

/**
 * Gets the Pi the client of the kiosk's device on `api` from the server: asks the server for it, which makes it when
 * it has none (or no longer has it), and hands the answer to the Pi, which keeps it in place of any it had and drops
 * that one's token. For a Pi with no client for the API, or one whose client Pocket ID refuses or the server doesn't
 * know. The server is asked at most once in CLIENT_RENEWAL_INTERVAL_MS for an API, and calls in that time share the one
 * asking. Nothing comes of a failure (nobody owns the screen, the server or the Pi can't be reached): the kiosk carries
 * on with its secret, and the next call after the interval, or the next start, asks again.
 */
function renewOAuthClient(api: string): Promise<void> {
  const last = renewals.get(api);
  if (last && Date.now() - last.at < CLIENT_RENEWAL_INTERVAL_MS) return last.done;
  const credentials = credentialsOn(api);
  if (!credentials) return Promise.resolve();
  const done = askForOAuthClient(credentials.secret, api).then(async answer => {
    if (answer.state === 'created') await handOverOAuthClient({ api, ...credentials, clientId: answer.clientId });
  });
  renewals.set(api, { at: Date.now(), done });
  return done;
}

/**
 * The kiosk's access token for the screens' API, which the Pi gets from Pocket ID with the kiosk's client and keeps
 * until it is about to run out (GET /oauth/token); with `refresh`, a new one, for a caller whose last was refused
 * (401). An empty string when there is none: off the kiosk, the Pi has no client for the API, its service is one from
 * before these routes or is down, or Pocket ID can't be reached or refuses the client. The call then goes with the
 * device secret, as countdown-api's client sends it when its `token` answers nothing. A client Pocket ID refuses is
 * also asked for again, beside the call and not in its way (renewOAuthClient), so a later call has a token. For the
 * kiosk's own server unless `api` names another.
 */
export async function kioskAccessToken({
  refresh = false,
  api = countdownApi()
}: { refresh?: boolean; api?: string | null } = {}): Promise<string> {
  if (!api || !isKiosk()) return '';
  const answer = await readKioskToken(api, refresh);
  if (answer === 'refused') void renewOAuthClient(api);
  return typeof answer === 'object' ? answer.token : '';
}

/**
 * The screens' API as a kiosk someone owns: each call goes with its access token, and with its secret while it has
 * none. A call refused with a token (401) goes once more with a new one, as the server may have stopped taking the one
 * the Pi kept, and then with the secret, as the Pi's own calls do (server/src/device-auth.ts), so that a server that
 * takes no tokens still has the kiosk. The server is then asked for the client again too (renewOAuthClient).
 */
export function kioskClient(api: string, secret: string): Client {
  return {
    baseUrl: api,
    secret,
    token: kioskAccessToken,
    fetch: async (input, init) => {
      const first = await fetch(input, init);
      const sent = new Headers(init?.headers).get('Authorization');
      if (sent === null || first.status !== 401 || sent === `Bearer ${secret}`) return first;
      const askAgain = async (bearer: string, refusal: Response) => {
        await refusal.body?.cancel();
        const headers = new Headers(init?.headers);
        headers.set('Authorization', `Bearer ${bearer}`);
        return fetch(input, { ...init, headers });
      };
      const token = await kioskAccessToken({ refresh: true, api });
      if (!token) return askAgain(secret, first);
      const second = await askAgain(token, first);
      if (second.status !== 401) return second;
      // Pocket ID has the client and the server doesn't know it, as after its database was put back: it makes it again.
      void renewOAuthClient(api);
      return askAgain(secret, second);
    }
  };
}

/**
 * Hands the kiosk's client to the Pi and checks that the Pi gets a token with it, a new one from Pocket ID: `ready`
 * once it has, `unwanted` when the Pi keeps no client for this API (the kiosk then carries on with its secret), and
 * `failed` when the Pi couldn't take the client or got no token with it, so it is to be tried again.
 */
export async function giveOAuthClient(client: KioskOAuthClient): Promise<'ready' | 'unwanted' | 'failed'> {
  const handed = await handOverOAuthClient(client);
  if (handed !== 'kept') return handed;
  return (await kioskAccessToken({ api: client.api, refresh: true })) ? 'ready' : 'failed';
}

/**
 * Gets a kiosk that is paired already its OAuth client, at every start until the Pi has one it gets tokens with: every
 * Pi from before the clients, one whose pairing ended before the Pi had taken it, and one whose client the server has
 * deleted since (the screen was unlinked, and is owned again). When the Pi has no client for the kiosk's API, or
 * Pocket ID refuses the one it has, the kiosk asks the server for its client and hands the answer over
 * (renewOAuthClient); a Pocket ID that only can't be reached asks for nothing. A beta app does the same for the
 * production identity it put away (matchIdentityToApi), as the Pi's updater asks production for its channel as that
 * device, whatever server the app uses.
 */
export async function shareOAuthClients(): Promise<void> {
  if (!isKiosk()) return;
  const apis = new Set([countdownApi(), PRODUCTION_API]);
  await Promise.all(
    Array.from(apis, async api => {
      if (!api || !credentialsOn(api)) return;
      const answer = await readKioskToken(api, false);
      if (answer === 'no-client' || answer === 'refused') await renewOAuthClient(api);
    })
  );
}

/** How long Set up again from Account waits for the Pi to forget the client before it starts again anyway. */
const RESET_TIMEOUT_MS = 3000;

/**
 * Has the Pi forget the OAuth client it keeps for the kiosk's API (POST /oauth/reset), as the kiosk forgets its
 * identity there (Set up again from Account in the debug console): the screen it registers as next is another device,
 * which must not be sent the old one's tokens. Resolves once the Pi has answered, or hasn't in RESET_TIMEOUT_MS: nothing comes of
 * a failure, as the next pairing hands the Pi the new client over the old.
 */
export async function resetOAuthClient(): Promise<void> {
  const api = countdownApi();
  if (!api || !isKiosk()) return;
  try {
    await fetch(`${KIOSK_SERVICE}/oauth/reset`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ api }),
      signal: AbortSignal.timeout(RESET_TIMEOUT_MS)
    });
  } catch {
    // The Pi's service is down or one from before these routes: there is no client there to forget.
  }
}
