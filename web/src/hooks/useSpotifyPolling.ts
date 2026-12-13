import { useSyncExternalStore } from 'react';
import { isSpotifyQuotaExceeded, subscribeSpotifyQuota } from '../spotify/http';
import { getPollSpotifyNow, subscribePollSpotify } from '../spotify/polling';

/**
 * Whether the app should read Spotify's queue on a timer (the setting says so), and whether Spotify's quota is used up,
 * when nothing is read until its next try (spotify/http.ts).
 */
export function useSpotifyPolling(): { enabled: boolean; quotaExceeded: boolean } {
  const enabled = useSyncExternalStore(subscribePollSpotify, getPollSpotifyNow, getPollSpotifyNow);
  const quotaExceeded = useSyncExternalStore(subscribeSpotifyQuota, isSpotifyQuotaExceeded, isSpotifyQuotaExceeded);
  return { enabled, quotaExceeded };
}
