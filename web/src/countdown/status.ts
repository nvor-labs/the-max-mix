// What the kiosk is doing, for its health report (health.ts) and the debug console's status, which TabletView draws from
// the same one: it shares its status here while it is mounted. The setup wizard has none, and neither does an app that
// failed to draw.

import { useEffect } from 'react';
import type { KioskStatus } from 'countdown-api';

/**
 * The app's half of countdown-api's KioskStatus; the Pi's service knows the rest, its Tailscale state. It leaves the
 * tablet, so it never names what plays: `problem` is in the app's own words (spotify/http.ts's SpotifyApiError).
 */
export type AppStatus = Omit<KioskStatus, 'tailscale'>;

let current: AppStatus | null = null;
const listeners = new Set<() => void>();

/** Whether two statuses say the same. Each is made in one place, so their fields come in the same order. */
export const isSameStatus = (a: AppStatus | null, b: AppStatus | null): boolean =>
  JSON.stringify(a) === JSON.stringify(b);

/** The status now, or null while the app has none. */
export const getAppStatus = (): AppStatus | null => current;

/** Shares a new status, or null for none; the same one again changes nothing. */
export function shareStatus(status: AppStatus | null): void {
  if (isSameStatus(status, current)) return;
  current = status;
  for (const listener of listeners) listener();
}

/** Calls `listener` after every change; returns the function that stops it. */
export function subscribeAppStatus(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Shares `status` as it changes, until the caller goes. */
export function useShareStatus(status: AppStatus): void {
  useEffect(() => {
    shareStatus(status);
  });
  useEffect(
    () => () => {
      shareStatus(null);
    },
    []
  );
}
