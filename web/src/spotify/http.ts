// Shared HTTP errors and timeouts; a known Web API cooldown does not block the separate OAuth token endpoint.
import { debugLog } from '../utils/debugLog';
import { errorMessage } from '../utils/errorMessage';

/** Error with the HTTP status of the failing Spotify call; `retryAfter` is in seconds (0 when none was given). */
export class SpotifyApiError extends Error {
  /**
   * Spotify's own explanation, or ''. It isn't in the message, which is logged, and the log leaves the tablet in its health
   * report: this app can't vouch that it names no song or search. screenMessage puts it on the screen.
   */
  spotifySays: string;
  status: number;
  retryAfter: number;
  retryAt: number;

  constructor(
    message: string,
    status = 502,
    retryAfter = 0,
    retryAt = Date.now() + retryAfter * 1000,
    spotifySays = ''
  ) {
    super(message);
    this.name = 'SpotifyApiError';
    this.spotifySays = spotifySays;
    this.status = status;
    this.retryAfter = retryAfter;
    this.retryAt = retryAt;
  }
}

/** What went wrong, for the screen only: errorMessage, with Spotify's own explanation when it gave one. */
export const screenMessage = (thrown: unknown): string =>
  thrown instanceof SpotifyApiError && thrown.spotifySays
    ? `${thrown.message} Spotify says: ${thrown.spotifySays}`
    : errorMessage(thrown);

const MAX_TIMER_DELAY = 2_147_483_647;

// The cooldown, the 429 streak and a used-up quota are kept in localStorage, so the 04:30 update restart, a person
// switch, a Wi-Fi reconnect or Restart kiosk do not start the page asking at full rate again (every kiosk shares one
// Spotify client ID, so that adds up). Storage can be unavailable: every access tolerates that.
const STORAGE_KEY = 'maxmix.spotifyCooldown';

interface StoredCooldown {
  /** The end of the cooldown (ms since the epoch), 0 for none. */
  retryAt: number;
  /** 429s without a Retry-After in a row, and when the last of them came (it decays, see decayedStreak). */
  streak: number;
  streakAt: number;
  /** While the quota is used up: when to try Spotify again; 0 for not used up. */
  quotaProbeAt: number;
  /** How many times in a row the quota was found used up; each makes the next try wait longer. */
  quotaStep: number;
}

const finite = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0);

function loadCooldown(): StoredCooldown {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : null;
    if (typeof parsed === 'object' && parsed !== null) {
      const stored = parsed as Partial<Record<keyof StoredCooldown, unknown>>;
      return {
        retryAt: finite(stored.retryAt),
        streak: finite(stored.streak),
        streakAt: finite(stored.streakAt),
        quotaProbeAt: finite(stored.quotaProbeAt),
        quotaStep: finite(stored.quotaStep)
      };
    }
  } catch {
    // Unreadable or unavailable: start without a cooldown.
  }
  return { retryAt: 0, streak: 0, streakAt: 0, quotaProbeAt: 0, quotaStep: 0 };
}

const stored = loadCooldown();

function saveCooldown(): void {
  try {
    if (stored.retryAt || stored.streak || stored.quotaProbeAt || stored.quotaStep) {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(stored));
    } else localStorage.removeItem(STORAGE_KEY);
  } catch {
    // Storage is unavailable; the cooldown then lasts only until the page reloads.
  }
}

let spotifyRetryAt = stored.retryAt > Date.now() ? stored.retryAt : 0;
let retryTimer: ReturnType<typeof setTimeout> | undefined;
const retryListeners = new Set<() => void>();

export const getSpotifyRetryAt = () => spotifyRetryAt;

export function subscribeSpotifyRetryAt(listener: () => void): () => void {
  retryListeners.add(listener);
  return () => {
    retryListeners.delete(listener);
  };
}

export const getSpotifyRetryDelay = () => Math.min(MAX_TIMER_DELAY, Math.max(0, spotifyRetryAt - Date.now()));

function expireRetryWindow() {
  const delay = getSpotifyRetryDelay();
  if (delay > 0) {
    retryTimer = setTimeout(expireRetryWindow, delay);
    return;
  }
  setRetryAt(0);
}

function setRetryAt(at: number) {
  if (at === spotifyRetryAt) return;
  clearTimeout(retryTimer);
  spotifyRetryAt = at;
  stored.retryAt = at;
  saveCooldown();
  retryTimer = at > 0 ? setTimeout(expireRetryWindow, getSpotifyRetryDelay()) : undefined;
  for (const listener of retryListeners) listener();
}

// A cooldown restored from storage ends on time too.
if (spotifyRetryAt > 0) retryTimer = setTimeout(expireRetryWindow, getSpotifyRetryDelay());
else if (stored.retryAt) {
  stored.retryAt = 0;
  saveCooldown();
}

/**
 * Starts (or lengthens) the cooldown. A new one is logged at error level, so it reaches the Pi's journal (only errors
 * are copied there, see utils/kioskWatch); a cooldown lasts at least DEFAULT_RETRY_MS, so this stays well inside the
 * kiosk service's cap on log lines.
 */
function startCooldown(at: number, status: number) {
  const fresh = spotifyRetryAt <= Date.now();
  setRetryAt(Math.max(spotifyRetryAt, at));
  if (fresh && spotifyRetryAt > Date.now()) {
    debugLog(
      'error',
      'spotify',
      `Rate limited (${status}): no Spotify requests for ${Math.round((spotifyRetryAt - Date.now()) / 1000)} s`
    );
  }
}

/** Preserve absolute provider deadlines, so blocked retries cannot extend the wait through rounding. */
export function recordSpotifyRetryAfter(error: SpotifyApiError): void {
  if (error.retryAfter > 0 && Number.isSafeInteger(error.retryAt) && error.retryAt > Date.now()) {
    setRetryAt(Math.max(spotifyRetryAt, error.retryAt));
  }
}

export function checkSpotifyRetryWindow(): void {
  const remaining = spotifyRetryAt - Date.now();
  if (remaining > 0) {
    throw new SpotifyApiError(
      'Spotify asked this app to wait before retrying.',
      429,
      Math.ceil(remaining / 1000),
      spotifyRetryAt
    );
  }
  if (spotifyRetryAt !== 0) setRetryAt(0);
}

// Spotify does not let the browser read Retry-After (its CORS headers do not expose it), so a 429 usually says nothing
// about how long to wait. The app then waits this long, doubling for every 429 in a row up to the maximum. One reply
// that worked does not start it over (a page asking too often gets some through between its 429s): the streak drops by
// one for every STREAK_DECAY_MS without a 429.
const DEFAULT_RETRY_MS = 30_000;
const MAX_DEFAULT_RETRY_MS = 5 * 60_000;
export const STREAK_DECAY_MS = 10 * 60_000;

function decayedStreak(now: number): number {
  return stored.streak ? Math.max(0, stored.streak - Math.floor((now - stored.streakAt) / STREAK_DECAY_MS)) : 0;
}

const MAX_LOGGED_BODY = 2000;

// Spotify's quota (as opposed to its short rate limit) is not lifted by waiting a while: its 429 says so in the body's
// "reason". Once it is hit the app stops reading Spotify by itself, and tries again once after each of these waits,
// longer every time it finds the quota still used up (also across reloads), until a reply works.
const QUOTA_PROBE_MS = [15 * 60_000, 60 * 60_000, 4 * 60 * 60_000] as const;
let quotaExceeded = stored.quotaProbeAt > Date.now();
let quotaTimer: ReturnType<typeof setTimeout> | undefined;
const quotaListeners = new Set<() => void>();
const QUOTA_EXCEEDED = /"reason"\s*:\s*"QUOTA_EXCEEDED"/;

export const isSpotifyQuotaExceeded = () => quotaExceeded;

export function subscribeSpotifyQuota(listener: () => void): () => void {
  quotaListeners.add(listener);
  return () => {
    quotaListeners.delete(listener);
  };
}

function setQuotaExceeded(exceeded: boolean) {
  if (quotaExceeded === exceeded) return;
  quotaExceeded = exceeded;
  for (const listener of quotaListeners) listener();
}

/** Lifts the quota flag at the stored time to try Spotify once more; the step is kept until a reply works. */
function scheduleQuotaProbe() {
  clearTimeout(quotaTimer);
  if (!stored.quotaProbeAt) return;
  const delay = Math.min(MAX_TIMER_DELAY, Math.max(0, stored.quotaProbeAt - Date.now()));
  quotaTimer = setTimeout(probeQuota, delay);
}

function probeQuota() {
  if (Date.now() < stored.quotaProbeAt) {
    scheduleQuotaProbe();
    return;
  }
  stored.quotaProbeAt = 0;
  saveCooldown();
  debugLog('info', 'spotify', 'Trying Spotify again after its quota was used up');
  setQuotaExceeded(false);
}

if (quotaExceeded) scheduleQuotaProbe();
else if (stored.quotaProbeAt) {
  // The wait passed while the page was closed: the next read is the try.
  stored.quotaProbeAt = 0;
  saveCooldown();
}

function quotaHit() {
  // A request that was already in flight when the quota was found gets its own 429; that is the same event.
  if (quotaExceeded) return;
  const wait = QUOTA_PROBE_MS[Math.min(stored.quotaStep, QUOTA_PROBE_MS.length - 1)] ?? QUOTA_PROBE_MS[0];
  stored.quotaStep++;
  stored.quotaProbeAt = Date.now() + wait;
  saveCooldown();
  debugLog(
    'error',
    'spotify',
    `Quota exceeded (QUOTA_EXCEEDED): no more polling for ${Math.round(wait / 60_000)} min (time ${stored.quotaStep})`
  );
  scheduleQuotaProbe();
  setQuotaExceeded(true);
}

/** A Web API reply that worked: the quota is not used up (any more). */
function quotaLifted() {
  if (!stored.quotaStep && !stored.quotaProbeAt) return;
  clearTimeout(quotaTimer);
  stored.quotaStep = 0;
  stored.quotaProbeAt = 0;
  saveCooldown();
  setQuotaExceeded(false);
}

/**
 * Writes a 429's headers and body to the debug console, to find out what Spotify says about the limit. Resolves to
 * whether the body says the quota is exceeded.
 */
async function logRateLimit(url: string, response: Response): Promise<boolean> {
  // Only the headers Spotify's CORS policy exposes to the page are readable here.
  const headers = [...response.headers].map(([name, value]) => `${name}: ${value}`).join('\n') || '(none readable)';
  let body: string;
  let quota = false;
  try {
    const text = await response.clone().text();
    quota = QUOTA_EXCEEDED.test(text);
    body = text.slice(0, MAX_LOGGED_BODY);
  } catch {
    body = '(unreadable)';
  }
  debugLog('warn', 'spotify', `429 from ${new URL(url).pathname}\nHeaders:\n${headers}\nBody: ${body || '(empty)'}`);
  return quota;
}

/** Forgets the cooldown, the 429 streak and the quota, here and in storage; for tests, which share this state. */
export function resetSpotifyRateLimit(): void {
  clearTimeout(quotaTimer);
  stored.streak = 0;
  stored.streakAt = 0;
  stored.quotaProbeAt = 0;
  stored.quotaStep = 0;
  setQuotaExceeded(false);
  setRetryAt(0);
  saveCooldown();
}

/** The cooldown for a 429 that gave no wait time: records it, and logs it so the debug console shows the retries. */
function assumeRetryWindow(status: number): void {
  // A request that was already in flight when the cooldown began gets its own 429; that is the same event, not another.
  if (spotifyRetryAt > Date.now()) return;
  const now = Date.now();
  const streak = decayedStreak(now);
  const wait = Math.min(MAX_DEFAULT_RETRY_MS, DEFAULT_RETRY_MS * 2 ** streak);
  stored.streak = streak + 1;
  stored.streakAt = now;
  debugLog(
    'warn',
    'spotify',
    `Rate limited (${status}) with no Retry-After to read: waiting ${Math.round(wait / 1000)} s`
  );
  startCooldown(now + wait, status);
}

/** Retry-After accepts seconds or an HTTP date; absent, invalid and expired values impose no known deadline. */
function responseRetryAt(response: Response): number {
  const raw = response.headers.get('retry-after');
  if (!raw?.trim()) return 0;
  const seconds = Number(raw);
  const at = Number.isFinite(seconds) ? Date.now() + Math.ceil(seconds) * 1000 : Date.parse(raw);
  return Number.isSafeInteger(at) && at > Date.now() ? at : 0;
}

export const spotifyRetryAfter = (response: Response): number =>
  Math.ceil(Math.max(0, responseRetryAt(response) - Date.now()) / 1000);

/** Shown when fetch itself fails, which is how a lost internet connection looks. */
export const NETWORK_ERROR_MESSAGE = 'Could not reach Spotify. Check the network connection.';

/** JSON.parse and Response.json return any; parsed data is untrusted until checked, so it is typed unknown. */
export const parseJson = (text: string): unknown => JSON.parse(text);

/** The JSON body of a reply, or null when there is none or it is not JSON. */
export const readJson = (response: Response): Promise<unknown> => response.json().catch(() => null);

/** fetch with a 15 second timeout. Network failures and timeouts become a SpotifyApiError with a readable message. */
export async function fetchSpotify(url: string, init: RequestInit): Promise<Response> {
  const webApi = url.startsWith('https://api.spotify.com/');
  if (webApi) checkSpotifyRetryWindow();
  let response: Response;
  try {
    response = await fetch(url, { ...init, signal: AbortSignal.timeout(15_000) });
  } catch (error) {
    if (typeof error === 'object' && error !== null && 'name' in error && error.name === 'TimeoutError') {
      throw new SpotifyApiError('Spotify did not answer in time. Try again.', 504);
    }
    throw new SpotifyApiError(NETWORK_ERROR_MESSAGE, 502);
  }
  if (webApi && response.ok) quotaLifted();
  if (webApi && !response.ok) {
    const retryAt = responseRetryAt(response);
    const quota = response.status === 429 && (await logRateLimit(url, response));
    if (quota) quotaHit();
    // A quota does not lift after a wait, so no cooldown is assumed for it.
    else if (retryAt === 0 && response.status === 429) assumeRetryWindow(response.status);
    if (retryAt > 0) {
      const error = new SpotifyApiError(
        'Spotify asked this app to wait before retrying.',
        response.status,
        Math.ceil((retryAt - Date.now()) / 1000),
        retryAt
      );
      if (response.status === 429) startCooldown(error.retryAt, response.status);
      else recordSpotifyRetryAfter(error);
    }
  }
  return response;
}
