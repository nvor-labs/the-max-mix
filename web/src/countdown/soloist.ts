// Who Spotify Soloist plays for. Soloist (Spotify's headless Spotify Connect player) runs on the Pi for the active
// person, with the kiosk's one API key, which its owner saved on their phone. That key is answered only to the Pi's
// service, never to this page, so this only says who is active, with the device secret: the service
// (POST /soloist/person, server/src/soloist.ts) fetches the key and runs Soloist for them, in their own data folder.
// With nobody active, it stops Soloist (POST /soloist/stop). Switching person reloads the page, which says it again.

import type { Client } from '../../../vendor/countdown-api/src/countdown_api/client';
import { getActivePersonId, peopleOnKiosk } from '../spotify/auth';
import { KIOSK_SERVICE } from '../utils/kioskService';
import { serverClient } from './config';

/**
 * How often the page says it again: a key saved since, or a restarted service, then takes effect. Saying the same
 * person again changes nothing while Soloist plays for them.
 */
const SOLOIST_PERSON_MS = 10 * 60_000;

/** What the service said Soloist is doing (server/src/soloist.ts's SoloistState), or null when it did not answer. */
type SoloistState = string | null;

let lastState: SoloistState = null;

/** What the service said Soloist was doing the last time it was told, or null before it answered. */
export function lastSoloistState(): SoloistState {
  return lastState;
}

async function postToKiosk(path: string, body?: unknown, signal: AbortSignal | null = null): Promise<Response> {
  return fetch(`${KIOSK_SERVICE}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    signal,
    ...(body !== undefined && { body: JSON.stringify(body) })
  });
}

/** Tells the kiosk's service who Soloist plays for now; resolves with its state. */
export async function tellSoloistPerson(client: Client | null = serverClient()): Promise<SoloistState> {
  const state = await askSoloistPerson(client);
  lastState = state;
  return state;
}

async function askSoloistPerson(client: Client | null): Promise<SoloistState> {
  try {
    if (peopleOnKiosk().every(person => !person.active)) {
      await postToKiosk('/soloist/stop');
      return 'stopped';
    }
    const person = getActivePersonId();
    if (!client || !person) return null;
    const response = await postToKiosk('/soloist/person', {
      person,
      server: client.baseUrl,
      secret: client.secret
    });
    if (!response.ok) return null;
    const { state } = (await response.json()) as { state?: unknown };
    return typeof state === 'string' ? state : null;
  } catch {
    return null;
  }
}

/** How long the page waits for the kiosk to forget someone's session: it finishes by itself once it has been asked. */
const FORGET_TIMEOUT_MS = 3000;

/** Has the kiosk's service delete the Spotify session Soloist keeps for `person`, who it then no longer plays for. */
export async function forgetSoloistPerson(person: string): Promise<void> {
  try {
    await postToKiosk('/soloist/forget', { person }, AbortSignal.timeout(FORGET_TIMEOUT_MS));
  } catch {
    // The service is down or slow. Nothing on the page depends on it.
  }
}

/** Says who is active now, then again on a timer. Returns the function that stops it. */
export function startSoloistPerson(): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;
  const run = async () => {
    await tellSoloistPerson();
    if (!stopped) timer = setTimeout(() => void run(), SOLOIST_PERSON_MS);
  };
  void run();
  return () => {
    stopped = true;
    clearTimeout(timer);
  };
}
