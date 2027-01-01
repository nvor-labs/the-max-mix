// countdown-server's routes for the phone's half of a touchscreen's setup, on the settings site the wizard is served
// from: the same origin, behind the owner's login, whose cookie every call carries. A call the login turns away (a
// 401, or a redirect to the sign-in) sends the phone to the setup's own address, which goes through the login and
// comes back to the wizard. The routes under /device/<id>/setup/api, and what they take and answer, are the
// countdown-api contract's (vendor/countdown-api), called through its generated client.
import type {
  BikePosition,
  DepartureStop,
  NearbyPostcode,
  NearPostcodesRequest,
  Postcode,
  SetupError,
  SetupPostcodeAnswer,
  SetupSaved,
  SetupStatus
} from 'countdown-api';
import {
  depositSpotifyLoginCode,
  depositSpotifyLoginEmail,
  findSetupPostcode,
  getSetupLocation,
  saveSetupLocation,
  saveSetupPosition,
  saveSetupSoloistKey,
  setupPostcodesNear,
  setupSpotifySignIn,
  skipSetupLocation
} from '../../../vendor/countdown-api/src/countdown_api/client';
import type { Client, Result } from '../../../vendor/countdown-api/src/countdown_api/client';
import { goTo } from './browser';

const JSON_TYPE = 'application/json';
const UNAUTHORIZED = 401;
const NO_CONTENT = 204;
const CONFLICT = 409;
const UNPROCESSABLE = 422;
/** How many stops a save takes (SetupSaveRequest's `stops`). */
const MOST_STOPS = 10;

/** The setup's one address on the settings site, which sends a phone wherever is next: back to this wizard. */
export function setupAddress(deviceId: string): string {
  return `/device/${encodeURIComponent(deviceId)}/setup`;
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;

/**
 * fetch as each of the wizard's calls goes: with the login's cookie, never from a cache, and never following a
 * redirect, which is the login's (followed, it would end on another site's sign-in page, which reads as no answer).
 * A call the login turns away sends the phone to the setup's address and is no answer: it throws, as fetch does when
 * the server can't be reached.
 */
async function fetchAsOwner(deviceId: string, input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const headers = new Headers(init?.headers);
  headers.set('Accept', JSON_TYPE);
  const response = await fetch(input, {
    ...init,
    headers,
    credentials: 'same-origin',
    cache: 'no-store',
    redirect: 'manual'
  });
  const { status } = response;
  if (status === UNAUTHORIZED || response.type === 'opaqueredirect' || (status >= 300 && status < 400)) {
    goTo(setupAddress(deviceId));
    throw new Error('The login turned the call away');
  }
  return response;
}

/** The contract's client for a touchscreen's setup: this site, as its owner. */
const clientFor = (deviceId: string): Client => ({
  baseUrl: location.origin,
  fetch: (input, init) => fetchAsOwner(deviceId, input, init)
});

/**
 * Makes one of the contract's calls (vendor/countdown-api's client.ts): its outcome, whatever the status; null when
 * the server didn't answer, answered what isn't the JSON it said it was, or the login turned the call away (the phone
 * is then leaving).
 */
async function ask<T>(deviceId: string, call: (client: Client) => Promise<Result<T>>): Promise<Result<T> | null> {
  try {
    return await call(clientFor(deviceId));
  } catch {
    return null;
  }
}

/** Where the setup stands (GET /api/devices/setup, with the owner's login); null when the server didn't say. */
export async function readStatus(deviceId: string): Promise<SetupStatus | null> {
  // Not the contract's getSetup, which is the touchscreen's call and goes with its secret.
  try {
    const response = await fetchAsOwner(deviceId, `/api/devices/setup?device_id=${encodeURIComponent(deviceId)}`, {
      method: 'GET'
    });
    const body: unknown = response.status === 200 ? await response.json() : null;
    return isRecord(body) && typeof body['step'] === 'string' ? (body as unknown as SetupStatus) : null;
  } catch {
    // No answer, or one that isn't JSON.
    return null;
  }
}

/** The Spotify sign-in for the phone, on this site, and the email its owner is signed in here with, if the login says. */
export interface SpotifyTarget {
  url: string;
  email?: string;
}

/** Asks for the Spotify sign-in: the server's answer as it came, empty when there was none. */
async function askSpotifyTarget(deviceId: string): Promise<{ url?: unknown; email?: unknown }> {
  const answer = await ask(deviceId, client => setupSpotifySignIn(client, { device_id: deviceId }, {}));
  return isRecord(answer?.data) ? answer.data : {};
}

/**
 * The Spotify sign-in to send the phone to at the `spotify` step; null when there is none yet (the touchscreen has reported nothing to sign in with, or the phone is just back from Spotify and the
 * touchscreen is catching up), which the next ask may change.
 */
export async function spotifySignIn(deviceId: string): Promise<SpotifyTarget | null> {
  const { url, email } = await askSpotifyTarget(deviceId);
  // Only a path on this site: the wizard goes nowhere else on the server's word.
  return typeof url !== 'string' || !url.startsWith('/') || url.startsWith('//')
    ? null
    : { url, ...(typeof email === 'string' && { email }) };
}

/** The email the owner is signed in here with, whether or not there is a sign-in to go to; null when the server didn't say. */
export async function ownerEmail(deviceId: string): Promise<string | null> {
  const { email } = await askSpotifyTarget(deviceId);
  return typeof email === 'string' ? email : null;
}

/** How saving what the owner gave went: a Soloist key, or what the touchscreen signs in to Spotify with. */
export type Saved = 'saved' | 'invalid' | 'failed';

/** What a save's answer says of it. */
function savedOrNot(answer: Result<unknown> | null): Saved {
  const status = answer?.response.status;
  if (status === NO_CONTENT) return 'saved';
  if (status === UNPROCESSABLE) return 'invalid';
  return 'failed';
}

/** What a touchscreen that signs in to Spotify on its own screen is left. */
export type LoginKind = 'email' | 'code';

/** Leaves the owner's Spotify email, or the code Spotify sent them, for the touchscreen to sign in with. */
export async function leaveSpotifyLogin(deviceId: string, kind: LoginKind, typed: string): Promise<Saved> {
  return savedOrNot(
    await ask(deviceId, client =>
      kind === 'email'
        ? depositSpotifyLoginEmail(client, { device_id: deviceId }, { email: typed })
        : depositSpotifyLoginCode(client, { device_id: deviceId }, { code: typed })
    )
  );
}

/** Saves the touchscreen's one Soloist API key, over any it had. */
export async function saveSoloistKey(deviceId: string, key: string): Promise<Saved> {
  return savedOrNot(
    await ask(deviceId, client => saveSetupSoloistKey(client, { device_id: deviceId }, { api_key: key }))
  );
}

/** Why a postcode wasn't taken. `us` is whether it reads as a ZIP code, when the server said. */
export interface Problem {
  kind: 'problem';
  problem: 'not_a_postcode' | 'unknown' | 'unavailable';
  us?: boolean;
}

/** The setup isn't at the location step (any more): the next status says where it is. */
interface NotAtStep {
  kind: 'not_at_step';
}

const NOT_AT_STEP: NotAtStep = { kind: 'not_at_step' };
const FAILED: Problem = { kind: 'problem', problem: 'unavailable' };

/** A 422's problem, in the server's words for it (SetupError). */
function problemOf(body: unknown): Problem {
  const { error, us } = (isRecord(body) ? body : {}) as Partial<SetupError>;
  return {
    kind: 'problem',
    problem: error === 'not_a_postcode' || error === 'unknown' ? error : 'unavailable',
    ...(typeof us === 'boolean' && { us })
  };
}

/** Whether the touchscreen seems to be in the US, where a postcode is a ZIP code. False until the server says. */
export async function locationInUs(deviceId: string): Promise<boolean> {
  const answer = await ask(deviceId, client => getSetupLocation(client, { device_id: deviceId }));
  return isRecord(answer?.data) && answer.data.us;
}

/** The postcodes nearest a position, as the server found them: nearest first, none when none is near or its lookup is down. */
export type Near = NotAtStep | Problem | { kind: 'postcodes'; postcodes: NearbyPostcode[] } | { kind: 'no_position' };

/** Asks for the postcodes nearest where the browser says the phone is. The position goes in the body, never an address. */
export async function postcodesNear(deviceId: string, position: NearPostcodesRequest): Promise<Near> {
  const answer = await ask(deviceId, client => setupPostcodesNear(client, { device_id: deviceId }, position));
  const status = answer?.response.status;
  if (status === CONFLICT) return NOT_AT_STEP;
  if (status === UNPROCESSABLE) return { kind: 'no_position' };
  const postcodes: unknown = answer?.data;
  if (!Array.isArray(postcodes)) return FAILED;
  return {
    kind: 'postcodes',
    postcodes: postcodes.filter(
      (near): near is NearbyPostcode => isRecord(near) && typeof near['postcode'] === 'string'
    )
  };
}

/** A postcode's answer: the stops near it, or that it is saved already (none is near), or why it wasn't taken. */
export type Found =
  NotAtStep | Problem | { kind: 'stops'; stops: SetupPostcodeAnswer } | { kind: 'saved'; saved: SetupSaved };

/** What was saved, if `body` is that (SetupSaved). */
const savedOf = (body: unknown): SetupSaved | null =>
  isRecord(body) && typeof body['postcode'] === 'string' && typeof body['stop_count'] === 'number'
    ? (body as unknown as SetupSaved)
    : null;

/**
 * Takes the postcode picked or typed: the stops near it, or, with none near, it saved at once. `phone` is where the
 * phone found itself, only for a postcode offered near it.
 */
export async function findPostcode(
  deviceId: string,
  postcode: string,
  phone: BikePosition | null = null
): Promise<Found> {
  const answer = await ask(deviceId, client =>
    findSetupPostcode(client, { device_id: deviceId }, { postcode, ...(phone && { phone_position: phone }) })
  );
  const status = answer?.response.status;
  if (status === CONFLICT) return NOT_AT_STEP;
  if (status === UNPROCESSABLE) return problemOf(answer?.error);
  const found: unknown = answer?.data;
  if (!isRecord(found)) return FAILED;
  const saved = savedOf(found['saved']);
  if (saved) return { kind: 'saved', saved };
  // Anything else isn't the contract's answer, which the page couldn't draw.
  return isRecord(found['postcode']) && Array.isArray(found['stations']) && Array.isArray(found['bus_stops'])
    ? { kind: 'stops', stops: found as unknown as SetupPostcodeAnswer }
    : FAILED;
}

/**
 * Saves the postcode found and the stops ticked (each its result's `value`), which ends the step. `phone` is as
 * findPostcode's.
 */
export async function saveLocation(
  deviceId: string,
  postcode: Postcode,
  stops: readonly DepartureStop[],
  phone: BikePosition | null = null
): Promise<NotAtStep | Problem | { kind: 'saved'; saved: SetupSaved }> {
  const answer = await ask(deviceId, client =>
    saveSetupLocation(
      client,
      { device_id: deviceId },
      {
        postcode: postcode.postcode,
        latitude: postcode.latitude,
        longitude: postcode.longitude,
        ...(phone && { phone_position: phone }),
        stops: stops.slice(0, MOST_STOPS)
      }
    )
  );
  const status = answer?.response.status;
  if (status === CONFLICT) return NOT_AT_STEP;
  if (status === UNPROCESSABLE) return problemOf(answer?.error);
  const saved = savedOf(answer?.data);
  return saved ? { kind: 'saved', saved } : FAILED;
}

/** How saving the phone's own position went: `no_postcode` is that none is near it, outside the UK and the US, say. */
export type PositionAnswer =
  NotAtStep | Problem | { kind: 'saved'; saved: SetupSaved } | { kind: 'no_position' } | { kind: 'no_postcode' };

/** Saves where the phone is as where the touchscreen is, with the postcode nearest it and no stops. */
export async function savePosition(deviceId: string, position: NearPostcodesRequest): Promise<PositionAnswer> {
  const answer = await ask(deviceId, client => saveSetupPosition(client, { device_id: deviceId }, position));
  const status = answer?.response.status;
  if (status === CONFLICT) return NOT_AT_STEP;
  if (status === UNPROCESSABLE) {
    const { error } = (isRecord(answer?.error) ? answer.error : {}) as Partial<SetupError>;
    return error === 'no_position' || error === 'no_postcode' ? { kind: error } : problemOf(answer?.error);
  }
  const saved = savedOf(answer?.data);
  return saved ? { kind: 'saved', saved } : FAILED;
}

/** Leaves where the touchscreen is for later, in its settings. False when the server didn't take it. */
export async function skipLocation(deviceId: string): Promise<boolean> {
  const answer = await ask(deviceId, client => skipSetupLocation(client, { device_id: deviceId }, {}));
  return answer?.response.status === NO_CONTENT;
}
