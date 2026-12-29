// The Raspberry Pi kiosk opens the app with ?kiosk=1. The flag is remembered in the browser's storage so it survives the
// Spotify sign-in redirect, which returns to the plain redirect address without the query. Storage can be unavailable
// (private windows, blocked site data): every access tolerates that.

import { KIOSK_SERVICE, kioskPost } from './kioskService';

const KIOSK_KEY = 'maxmix.kiosk';

/**
 * The name of the Wi-Fi network the kiosk is on (null when it is on none) and the Pi's IPv4 address on its network (null
 * when it has none, or its service is too old to say), or undefined when the kiosk could not say at all (its service
 * did not answer, or is older than this question).
 */
export async function currentWifi(
  signal: AbortSignal | null = null
): Promise<{ ssid: string | null; address: string | null } | undefined> {
  try {
    const response = await fetch(`${KIOSK_SERVICE}/wifi/status`, { signal });
    if (!response.ok) return undefined;
    const body: unknown = await response.json();
    if (typeof body !== 'object' || body === null) return undefined;
    const ssid = 'ssid' in body ? body.ssid : undefined;
    // An older kiosk service doesn't say its address.
    const address = 'address' in body && typeof body.address === 'string' ? body.address : null;
    return typeof ssid === 'string' || ssid === null ? { ssid, address } : undefined;
  } catch {
    return undefined;
  }
}

/** Whether the Pi is on the owner's tailnet (server/src/tailscale.ts): "waiting" for the admin's approval. */
export type TailscaleState = 'off' | 'not-joined' | 'waiting' | 'joined' | 'unknown';

const TAILSCALE_STATES = new Set<string>(['off', 'not-joined', 'waiting', 'joined']);

/** What the kiosk says of Tailscale; "unknown" when it could not say, or its service is older than this question. */
export async function tailscaleState(signal: AbortSignal | null = null): Promise<TailscaleState> {
  try {
    const response = await fetch(`${KIOSK_SERVICE}/tailscale/status`, { signal });
    if (!response.ok) return 'unknown';
    const state = ((await response.json()) as { state?: unknown } | null)?.state;
    return typeof state === 'string' && TAILSCALE_STATES.has(state) ? (state as TailscaleState) : 'unknown';
  } catch {
    return 'unknown';
  }
}

function read(key: string): boolean {
  try {
    return localStorage.getItem(key) === 'true';
  } catch {
    return false;
  }
}

function write(key: string, on: boolean): void {
  try {
    if (on) localStorage.setItem(key, 'true');
    else localStorage.removeItem(key);
  } catch {
    // Storage is unavailable; the flag then lasts only until the page reloads.
  }
}

/** True on the Pi kiosk. ?kiosk=1 in the address remembers that, ?kiosk=0 forgets it; any other address changes nothing. */
export function isKiosk(): boolean {
  const flag = new URLSearchParams(location.search).get('kiosk');
  if (flag === '1') write(KIOSK_KEY, true);
  else if (flag === '0') write(KIOSK_KEY, false);
  return flag === '1' || (flag !== '0' && read(KIOSK_KEY));
}

/** Asks the kiosk to restart the kiosk (labwc and Chromium), which applies an update that waits for a restart. */
export function restartKiosk(): void {
  kioskPost('/power/restart');
}

/**
 * The setup wizard's Done: asks the kiosk to keep that this device finished its setup (kioskSetupDoneFor), set the
 * Pi's time zone to the config's (none: leave it), then restart the session once. Setting the zone restarts the session
 * anyway when it is new (server/src/timezone.ts), so it happens here, with the setup's own restart, rather than over the
 * dashboard as it first opens. False when the kiosk refused or did not answer (as off the Pi), so the wizard opens the
 * app itself.
 */
export async function finishKioskSetup(timezone: string | null, deviceId: string | null): Promise<boolean> {
  try {
    const response = await fetch(`${KIOSK_SERVICE}/setup/finish`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...(timezone && { timezone }), ...(deviceId && { deviceId }) }),
      signal: AbortSignal.timeout(5000)
    });
    return response.ok;
  } catch {
    return false;
  }
}

/**
 * The device that finished its setup on this Pi, as the kiosk keeps it (server/src/setup-done.ts), or null when none
 * has or the kiosk doesn't answer. Chromium can lose the app's own record of it when the session restarts at Done.
 */
export async function kioskSetupDoneFor(): Promise<string | null> {
  try {
    const response = await fetch(`${KIOSK_SERVICE}/setup`, { signal: AbortSignal.timeout(2000) });
    if (!response.ok) return null;
    const { deviceId } = (await response.json()) as { deviceId?: unknown };
    return typeof deviceId === 'string' ? deviceId : null;
  } catch {
    return null;
  }
}

/** Asks the kiosk to reboot the Pi. */
export function rebootPi(): void {
  kioskPost('/power/reboot');
}

/**
 * Asks an image-based kiosk for a factory reset (kiosk-reset): Tailscale logs out, everything the Pi keeps but its name
 * and settings is wiped (Wi-Fi, people, Spotify logins, pairings, the device ID), and it reboots into its first start.
 */
export function factoryReset(): void {
  kioskPost('/power/reset');
}

/**
 * What the Pi runs, at the kiosk's last start: the release tag (v1.2.3, v1.2.3-beta) its image was built for, or the
 * name of a build that is no release, and the commit it was built from (kiosk-session puts both in the app's address).
 */
export interface PiVersion {
  ref: string;
  commit: string;
}

const PI_VERSION_KEY = 'maxmix.piVersion';
const REF_PATTERN = /^[\w.-]+(?:\/[\w.-]+)*$/;
const COMMIT_PATTERN = /^[0-9a-f]{7,40}$/;

function parsePiVersion(ref: string | null, commit: string | null): PiVersion | null {
  const valid = ref && commit && ref.length <= 100 && REF_PATTERN.test(ref) && COMMIT_PATTERN.test(commit);
  return valid ? { ref, commit } : null;
}

/**
 * The Pi's version from ?pi_ref= and ?pi_commit=, which the kiosk adds to its address. An address with ?kiosk=1 replaces
 * the remembered version (or forgets it, when it has none); any other address keeps it, like the Spotify sign-in redirect.
 */
export function piVersion(): PiVersion | null {
  const params = new URLSearchParams(location.search);
  if (params.get('kiosk') === '1') {
    const version = parsePiVersion(params.get('pi_ref'), params.get('pi_commit'));
    try {
      if (version) {
        localStorage.setItem(PI_VERSION_KEY, `${version.ref} ${version.commit}`);
      } else {
        localStorage.removeItem(PI_VERSION_KEY);
      }
    } catch {
      // Storage is unavailable; the version then lasts only until the page reloads.
    }
    return version;
  }
  try {
    const [ref = null, commit = null] = localStorage.getItem(PI_VERSION_KEY)?.split(' ') ?? [];
    return parsePiVersion(ref, commit);
  } catch {
    return null;
  }
}

const DISMISSED_OFFER_KEY = 'maxmix.updateOfferDismissed';

/** When the restart into an installed update that the person last said "Not now" to was offered, or null. */
export function getDismissedOffer(): number | null {
  try {
    const stored = Number(localStorage.getItem(DISMISSED_OFFER_KEY) ?? NaN);
    return Number.isFinite(stored) ? stored : null;
  } catch {
    return null;
  }
}

export function setDismissedOffer(offeredAt: number): void {
  try {
    localStorage.setItem(DISMISSED_OFFER_KEY, String(offeredAt));
  } catch {
    // Storage is unavailable; the restart is then offered again after the next reload.
  }
}

const RELEASE_PATTERN = /^v[0-9A-Za-z][0-9A-Za-z._-]*$/;

/** True when the Pi's ref is a release tag (v1.2.3), so a newer version is a newer release rather than a newer commit. */
export function isRelease(ref: string): boolean {
  return RELEASE_PATTERN.test(ref);
}
