import { useEffect, useState } from 'react';
import type { OAuthClientAnswer } from '../../countdown/registration';
import {
  askForOAuthClient,
  deviceSecret,
  giveOAuthClient,
  keepDeviceId,
  kioskScreen,
  pairingState,
  registerScreen,
  sendSetupReport,
  setupStart
} from '../../countdown/registration';

/** How often the kiosk asks whether someone owns it yet, while its QR code is showing. */
export const PAIRING_POLL_MS = 2000;
/**
 * How long it waits before trying again when the Pi can't say what its screen is, the server can't be reached, or the
 * Pi couldn't take the kiosk's client or get a token with it.
 */
export const REGISTER_RETRY_MS = 10_000;
/** The longest it waits, at the server's word (Retry-After), before asking again for a client that couldn't be made. */
export const UNAVAILABLE_RETRY_MAX_MS = 60_000;

/**
 * While `isRunning`: registers the kiosk with countdown-server as a touchscreen nobody owns yet (with its screen as the
 * Pi reports it), then asks every couple of seconds for its OAuth client, which the server makes once someone owns the
 * kiosk: once they have scanned its QR code and signed in on their phone. It hands the client to the Pi, checks that
 * the Pi gets a token with it, keeps its device ID and calls `onPaired`. Until then neither the kiosk nor the phone
 * goes on: the server tells the phone it is paired only once the client is made.
 *
 * - Nobody owns it yet (409): it asks again.
 * - The client couldn't be made (503), or the Pi couldn't take it or got no token with it: the hook answers true, for
 *   the wizard to say that pairing couldn't be finished, and tries again.
 * - The server makes no clients (404), or can't be asked for one (it can't be reached, or is one from before the
 *   clients, whose answer the browser keeps from the page): it asks whether someone owns the kiosk as it did before
 *   them (pairingState), and the kiosk goes on with its secret. So does one whose Pi keeps no client for this server.
 * - The server doesn't know the secret (401: an unpaired screen is dropped after a day): it registers again.
 *
 * As soon as it is registered, before anyone owns it, the kiosk also sends its first setup report (setupStart): the
 * challenge of the Spotify sign-in its owner's phone goes on to, which the server makes itself.
 * A report that got no answer is sent again with the next ask.
 */
export function useRegistration(isRunning: boolean, onPaired: () => void): boolean {
  const [isUnfinished, setIsUnfinished] = useState(false);
  useEffect(() => {
    if (!isRunning) return;
    let stopped = false;
    // Read through a call, so each step sees whether it has been stopped while it waited.
    const gone = () => stopped;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let deviceId: string | null = null;
    let isReported = false;
    // Once the server has said it makes no clients, it isn't asked for one again.
    let hasOAuth = true;
    const secret = deviceSecret();
    const later = (ms: number) => {
      timer = setTimeout(() => void step(), ms);
    };
    const paired = (id: string) => {
      if (keepDeviceId(id)) onPaired();
    };
    // Whether someone owns the kiosk, as a server with no clients says it: the way before them.
    const askAsBefore = async (id: string): Promise<void> => {
      const state = await pairingState(secret);
      if (gone()) return;
      if (state === 'paired') {
        paired(id);
        return;
      }
      if (state === 'unregistered') deviceId = null;
      if (state !== 'unknown') setIsUnfinished(false);
      later(PAIRING_POLL_MS);
    };
    // Registers (again, when the server can't be reached or has forgotten the screen), then asks for its client, until
    // someone owns it and the client is there.
    const step = async (): Promise<void> => {
      if (!deviceId) {
        const screen = await kioskScreen();
        if (gone()) return;
        deviceId = screen && (await registerScreen(secret, screen));
        if (gone()) return;
        if (!deviceId) {
          later(REGISTER_RETRY_MS);
          return;
        }
        isReported = false;
      }
      if (!isReported) {
        isReported = (await sendSetupReport(await setupStart())) !== null;
        if (gone()) return;
      }
      const answer: OAuthClientAnswer = hasOAuth ? await askForOAuthClient(secret) : { state: 'no-oauth' };
      if (gone()) return;
      switch (answer.state) {
        case 'created': {
          const given = await giveOAuthClient({ api: answer.api, deviceId, clientId: answer.clientId, secret });
          if (gone()) return;
          if (given === 'failed') {
            setIsUnfinished(true);
            later(REGISTER_RETRY_MS);
          } else paired(deviceId);
          break;
        }
        case 'unavailable': {
          setIsUnfinished(true);
          later(Math.min(Math.max(answer.retryAfterMs ?? 0, PAIRING_POLL_MS), UNAVAILABLE_RETRY_MAX_MS));
          break;
        }
        case 'no-oauth':
        case 'unknown': {
          if (answer.state === 'no-oauth') hasOAuth = false;
          await askAsBefore(deviceId);
          break;
        }
        default: {
          // Nobody owns it yet, or the server has forgotten it.
          if (answer.state === 'unregistered') deviceId = null;
          setIsUnfinished(false);
          later(PAIRING_POLL_MS);
        }
      }
    };
    void step();
    return () => {
      stopped = true;
      clearTimeout(timer);
      setIsUnfinished(false);
    };
  }, [isRunning, onPaired]);
  return isUnfinished;
}
