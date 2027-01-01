// What the guided setup keeps while its page loads again, as it does once the kiosk is paired and once someone has signed
// in to Spotify: what Claude knew was done, so that she hears of what came since, and how it stands with their phone.
// It lasts as long as the browser's tab, and the conversation on the Pi goes on for as long as it is there.
import type { SetupPart, SetupPhoneRequest } from 'countdown-api';

const KEY = 'maxmix.guide';

interface Memory {
  done: SetupPart[];
  /** What the phone is asked for, until it has answered. */
  asked: SetupPhoneRequest | null;
  /** Whether their phone has been heard from in this setup, and so has the setup page. */
  isPhoneHere: boolean;
}

/** What was kept, or null when this setup starts now. */
export function recall(): Memory | null {
  try {
    return JSON.parse(sessionStorage.getItem(KEY) ?? 'null') as Memory | null;
  } catch {
    return null;
  }
}

const NOTHING: Memory = { done: [], asked: null, isPhoneHere: false };

/** Keeps what has changed, and the rest as it was. */
export function remember(change: Partial<Memory>): void {
  try {
    sessionStorage.setItem(KEY, JSON.stringify({ ...NOTHING, ...recall(), ...change }));
  } catch {
    // Storage is unavailable: after a reload she goes by the state alone.
  }
}

/** The setup is over: the next one is a new conversation. */
export function forgetGuide(): void {
  try {
    sessionStorage.removeItem(KEY);
  } catch {
    // Storage is unavailable, so there was nothing kept.
  }
}
