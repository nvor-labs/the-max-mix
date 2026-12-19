// What is wrong with the Dashboard's departures, for the warning in the tab bar (problems.ts): the boards dim themselves
// when their data is old (dashboardProps.ts), and this says so in words, on every tab, with the same thresholds. Old
// weather only dims the hourly trend: it changes slowly, so it isn't worth a warning. The check runs on a clock of its
// own, as the Dashboard's clock stops while another tab shows.

import { useEffect, useState, useSyncExternalStore } from 'react';
import { useT } from '../i18n/translate';
import { useReportProblem } from '../problems/problems';
import { DEPARTURES_STALE_MS, STALE_AFTER_MS } from './dashboardProps';
import { liveDashboard } from './live';
import type { LiveDashboard, LiveSnapshot } from './live';

/** How often the check runs; the shortest threshold is 30 s, so a problem shows within a quarter of a minute of it. */
const CHECK_MS = 15_000;

export type DashboardTrouble = 'feed' | 'departures';

const olderThan = (time: string | undefined, ms: number, now: number) =>
  time !== undefined && now - Date.parse(time) > ms;

/** The worst thing wrong with `snapshot` at `now`: the feed down (so everything is old), or old departures. */
export function dashboardTrouble(snapshot: LiveSnapshot, now: number): DashboardTrouble | null {
  if (snapshot.downSince !== null && now - snapshot.downSince >= STALE_AFTER_MS) return 'feed';
  const oldDepartures = (snapshot.arrivals?.stops ?? []).some(
    stop => snapshot.heldStops.has(stop.id) || olderThan(stop.departures?.fetched_at, DEPARTURES_STALE_MS, now)
  );
  return oldDepartures ? 'departures' : null;
}

/**
 * Reports what is wrong with the Dashboard's data while it lasts. The check stops while the screen is `asleep`, and runs
 * at once on waking; the hook draws again only when what is wrong changes.
 */
export function useDashboardProblem({
  source = liveDashboard(),
  asleep = false
}: { source?: LiveDashboard; asleep?: boolean } = {}): void {
  const t = useT();
  const snapshot = useSyncExternalStore(source.subscribe, source.getSnapshot);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    // The clock moves on only when that changes what is wrong, so nothing draws again while all stays as it was.
    const check = () => {
      const later = Date.now();
      if (dashboardTrouble(snapshot, later) !== dashboardTrouble(snapshot, now)) setNow(later);
    };
    const first = window.setTimeout(check, 0);
    const timer = asleep ? undefined : window.setInterval(check, CHECK_MS);
    return () => {
      window.clearTimeout(first);
      window.clearInterval(timer);
    };
  }, [snapshot, now, asleep]);
  const trouble = dashboardTrouble(snapshot, now);
  const titles: Record<DashboardTrouble, string> = {
    feed: t('problems.dashboard'),
    departures: t('problems.departures')
  };
  useReportProblem('dashboard', trouble && { title: titles[trouble] });
}
