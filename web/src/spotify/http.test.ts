import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { deferred } from '../test/deferred';
import {
  checkSpotifyRetryWindow,
  fetchSpotify,
  getSpotifyRetryAt,
  getSpotifyRetryDelay,
  recordSpotifyRetryAfter,
  spotifyRetryAfter,
  SpotifyApiError,
  subscribeSpotifyRetryAt
} from './http';

const response = (seconds: string) => Response.json({}, { status: 429, headers: { 'Retry-After': seconds } });

describe('shared Spotify Web API cooldown', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('keeps the maximum deadline from concurrent responses and notifies once at expiry', async () => {
    const longer = deferred<Response>();
    const shorter = deferred<Response>();
    const fetchMock = vi.fn().mockReturnValueOnce(longer.promise).mockReturnValueOnce(shorter.promise);
    vi.stubGlobal('fetch', fetchMock);
    const listener = vi.fn();
    const unsubscribe = subscribeSpotifyRetryAt(listener);
    try {
      const playback = fetchSpotify('https://api.spotify.com/v1/me/player', {});
      const devices = fetchSpotify('https://api.spotify.com/v1/me/player/devices', {});
      longer.resolve(response('40'));
      await playback;
      const retryAt = getSpotifyRetryAt();
      shorter.resolve(response('10'));
      await devices;
      expect(getSpotifyRetryAt()).toBe(retryAt);
      expect(listener).toHaveBeenCalledOnce();
      await vi.advanceTimersByTimeAsync(39_999);
      expect(getSpotifyRetryAt()).toBe(retryAt);
      await vi.advanceTimersByTimeAsync(1);
      expect(getSpotifyRetryAt()).toBe(0);
      expect(listener).toHaveBeenCalledTimes(2);
      expect(fetchMock).toHaveBeenCalledTimes(2);
    } finally {
      unsubscribe();
    }
  });

  it('does not extend the deadline when a rounded remaining wait is recorded again', async () => {
    recordSpotifyRetryAfter(new SpotifyApiError('Rate limited', 429, 30));
    const retryAt = getSpotifyRetryAt();
    for (let count = 0; count < 5; count++) {
      vi.setSystemTime(Date.now() + 101);
      try {
        checkSpotifyRetryWindow();
      } catch (error) {
        if (!(error instanceof SpotifyApiError)) throw error;
        recordSpotifyRetryAfter(error);
      }
      expect(getSpotifyRetryAt()).toBe(retryAt);
    }
    await vi.advanceTimersByTimeAsync(retryAt - Date.now());
    expect(() => checkSpotifyRetryWindow()).not.toThrow();
  });

  it('checks expiry even if a background timer has not fired', () => {
    recordSpotifyRetryAfter(new SpotifyApiError('Rate limited', 429, 30));
    vi.setSystemTime(getSpotifyRetryAt());
    expect(() => checkSpotifyRetryWindow()).not.toThrow();
    expect(getSpotifyRetryAt()).toBe(0);
  });

  it('does not restore an already-expired error deadline', async () => {
    const error = new SpotifyApiError('Rate limited', 429, 30);
    recordSpotifyRetryAfter(error);
    await vi.advanceTimersByTimeAsync(30_000);
    recordSpotifyRetryAfter(error);
    expect(getSpotifyRetryAt()).toBe(0);
  });

  it('handles deadlines longer than the browser timer limit without expiring early', async () => {
    recordSpotifyRetryAfter(new SpotifyApiError('Rate limited', 429, 3_000_000));
    const retryAt = getSpotifyRetryAt();
    expect(getSpotifyRetryDelay()).toBe(2_147_483_647);
    await vi.advanceTimersByTimeAsync(2_147_483_647);
    expect(getSpotifyRetryAt()).toBe(retryAt);
    expect(() => checkSpotifyRetryWindow()).toThrow(SpotifyApiError);
    await vi.advanceTimersByTimeAsync(retryAt - Date.now());
    expect(getSpotifyRetryAt()).toBe(0);
  });

  it('does not block OAuth token requests or share their separate retry headers', async () => {
    recordSpotifyRetryAfter(new SpotifyApiError('Rate limited', 429, 30));
    const retryAt = getSpotifyRetryAt();
    const fetchMock = vi.fn().mockResolvedValue(response('90'));
    vi.stubGlobal('fetch', fetchMock);
    await fetchSpotify('https://accounts.spotify.com/api/token', { method: 'POST' });
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(getSpotifyRetryAt()).toBe(retryAt);
    await expect(fetchSpotify('https://api.spotify.com/v1/me/player', {})).rejects.toMatchObject({
      status: 429,
      retryAt,
      message: 'Spotify asked this app to wait before retrying.'
    });
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it('accepts an HTTP-date Retry-After without rounding its absolute deadline', async () => {
    const retryAt = Math.floor(Date.now() / 1000) * 1000 + 30_000;
    const reply = response(new Date(retryAt).toUTCString());
    expect(spotifyRetryAfter(reply)).toBe(Math.ceil((retryAt - Date.now()) / 1000));
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(reply));
    await fetchSpotify('https://api.spotify.com/v1/me/player', {});
    expect(getSpotifyRetryAt()).toBe(retryAt);
  });

  it.each(['', ' ', 'soon', '-3', '0', 'Infinity', '1e308'])('ignores invalid or expired Retry-After %s', header => {
    expect(spotifyRetryAfter(response(header))).toBe(0);
  });
});

describe('the cooldown and the quota across reloads', () => {
  const quotaResponse = () => Response.json({ error: { reason: 'QUOTA_EXCEEDED' } }, { status: 429 });
  /** The module as a freshly loaded page has it. */
  const reload = async () => {
    vi.resetModules();
    return import('./http');
  };

  beforeEach(() => {
    vi.useFakeTimers();
    localStorage.clear();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
    localStorage.clear();
  });

  it('keeps a cooldown through a reload, and ends it on time', async () => {
    let http = await reload();
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({}, { status: 429 })));
    await http.fetchSpotify('https://api.spotify.com/v1/me/player', {});
    expect(http.getSpotifyRetryDelay()).toBe(30_000);

    vi.advanceTimersByTime(10_000);
    http = await reload();
    expect(http.getSpotifyRetryDelay()).toBe(20_000);
    vi.advanceTimersByTime(20_000);
    expect(http.getSpotifyRetryAt()).toBe(0);
    expect(localStorage).toHaveLength(1);
  });

  it('keeps the 429 streak through a reload and a good reply, and lets it wind down over time', async () => {
    let http = await reload();
    const fetchMock = vi.fn().mockResolvedValue(Response.json({}, { status: 429 }));
    vi.stubGlobal('fetch', fetchMock);
    await http.fetchSpotify('https://api.spotify.com/v1/me/player', {});
    vi.advanceTimersByTime(http.getSpotifyRetryDelay());
    fetchMock.mockResolvedValueOnce(Response.json({}));
    await http.fetchSpotify('https://api.spotify.com/v1/me/player', {});

    http = await reload();
    await http.fetchSpotify('https://api.spotify.com/v1/me/player', {});
    expect(http.getSpotifyRetryDelay()).toBe(60_000);
    vi.advanceTimersByTime(http.getSpotifyRetryDelay() + 2 * http.STREAK_DECAY_MS);
    await http.fetchSpotify('https://api.spotify.com/v1/me/player', {});
    expect(http.getSpotifyRetryDelay()).toBe(30_000);
  });

  it('keeps a used-up quota through a reload, and tries again after 15 minutes, then an hour, then four', async () => {
    let http = await reload();
    const fetchMock = vi.fn().mockResolvedValue(quotaResponse());
    vi.stubGlobal('fetch', fetchMock);
    await http.fetchSpotify('https://api.spotify.com/v1/me/player', {});
    expect(http.isSpotifyQuotaExceeded()).toBe(true);
    // A cooldown is not what lifts a quota: commands may still go through.
    expect(http.getSpotifyRetryAt()).toBe(0);

    // Restarted ten minutes later, it still waits, five more minutes.
    vi.advanceTimersByTime(10 * 60_000);
    http = await reload();
    expect(http.isSpotifyQuotaExceeded()).toBe(true);
    vi.advanceTimersByTime(5 * 60_000);
    expect(http.isSpotifyQuotaExceeded()).toBe(false);

    // The try finds it used up still: an hour.
    await http.fetchSpotify('https://api.spotify.com/v1/me/player', {});
    vi.advanceTimersByTime(60 * 60_000 - 1);
    expect(http.isSpotifyQuotaExceeded()).toBe(true);
    vi.advanceTimersByTime(1);
    expect(http.isSpotifyQuotaExceeded()).toBe(false);

    // A page that loads after the wait passed tries at once; still used up, four hours.
    await http.fetchSpotify('https://api.spotify.com/v1/me/player', {});
    vi.advanceTimersByTime(4 * 60 * 60_000);
    http = await reload();
    expect(http.isSpotifyQuotaExceeded()).toBe(false);
    await http.fetchSpotify('https://api.spotify.com/v1/me/player', {});
    vi.advanceTimersByTime(4 * 60 * 60_000 - 1);
    expect(http.isSpotifyQuotaExceeded()).toBe(true);

    // A reply that works ends it, and the next time starts at 15 minutes again.
    fetchMock.mockResolvedValueOnce(Response.json({}));
    await http.fetchSpotify('https://api.spotify.com/v1/me/player/play', { method: 'PUT' });
    expect(http.isSpotifyQuotaExceeded()).toBe(false);
    await http.fetchSpotify('https://api.spotify.com/v1/me/player', {});
    vi.advanceTimersByTime(15 * 60_000);
    expect(http.isSpotifyQuotaExceeded()).toBe(false);
  });

  it('copies a new cooldown and a used-up quota to the journal as errors, once each', async () => {
    const http = await reload();
    const { getDebugEntries, clearDebugLog } = await import('../utils/debugLog');
    clearDebugLog();
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({}, { status: 429 })));
    await Promise.all([
      http.fetchSpotify('https://api.spotify.com/v1/me/player', {}),
      http.fetchSpotify('https://api.spotify.com/v1/me/player/queue', {})
    ]);
    vi.advanceTimersByTime(http.getSpotifyRetryDelay());
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(quotaResponse()));
    await http.fetchSpotify('https://api.spotify.com/v1/me/player', {});
    await http.fetchSpotify('https://api.spotify.com/v1/me/player', {});
    const errors = getDebugEntries()
      .filter(entry => entry.level === 'error')
      .map(entry => entry.message);
    expect(errors).toEqual([
      'Rate limited (429): no Spotify requests for 30 s',
      'Quota exceeded (QUOTA_EXCEEDED): no more polling for 15 min (time 1)'
    ]);
  });
});
