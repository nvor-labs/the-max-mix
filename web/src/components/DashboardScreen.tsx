import { useEffect, useState } from 'react';
import type { StoredBikes, TouchscreenHolidays } from 'countdown-api';
import { bikesBoard } from '../bikes/board';
import type { MapTiles } from '../bikes/mapTiles';
import type { TabBarProps } from '../dashboard/props';
import { useDashboardProblem } from '../dashboard/useDashboardProblem';
import { usePosition } from '../hooks/positionStore';
import type { PositionStore } from '../hooks/positionStore';
import { useLiveDashboard } from '../dashboard/useLiveDashboard';
import Dashboard from './Dashboard';

/** How often the boards' clock moves on: often enough that a departure reaches "Due" on its minute. */
const TICK_MS = 1000;

const stopNothing = () => {};
const NO_SONG: PositionStore = { get: () => 0, subscribe: () => stopNothing };

/** The time now, moving on every TICK_MS while `running`, and at once when it starts running again. */
function useNow(running: boolean): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    if (!running) return;
    const tick = () => {
      setNow(new Date());
    };
    const first = window.setTimeout(tick, 0);
    const timer = window.setInterval(tick, TICK_MS);
    return () => {
      window.clearTimeout(first);
      window.clearInterval(timer);
    };
  }, [running]);
  return now;
}

/**
 * The Dashboard tab's content: countdown-server's live feed (useLiveDashboard), counted down on a clock of its own, so
 * its ticks redraw only the Dashboard. The Dashboard stays mounted behind the other tabs, so the feed stays open and
 * it shows the latest at once, but its clock only runs while it shows and the screen is not `asleep`: hidden, or on a
 * sleeping screen all night, it isn't redrawn every second. What is wrong with its data goes under the tab bar's
 * warning, hidden or not. `groupByRoute` (the config's arrivals) gives the boards a row per route, and
 * `holidayDaysAhead` (the config's holidays) how soon the next holiday shows. `bikes`, the bikes and scooters near the
 * kiosk, adds the scooters card after the stops' boards while a scooter is near, which opens the Bikes tab; its map
 * reads `bikeTiles`, the map extract. The song card's progress is read from `song` on the Dashboard's own clock.
 */
export default function DashboardScreen({
  tabBar,
  groupByRoute = false,
  holidayDaysAhead,
  bikes = null,
  bikeTiles = null,
  asleep = false,
  song = null
}: Readonly<{
  tabBar: TabBarProps;
  groupByRoute?: boolean;
  holidayDaysAhead?: TouchscreenHolidays['days_ahead'] | undefined;
  bikes?: StoredBikes | null;
  bikeTiles?: MapTiles | null;
  asleep?: boolean;
  /** Where the song in the tab bar's card is, and how long it is. */
  song?: { position: PositionStore; durationMs: number } | null;
}>) {
  const now = useNow(tabBar.active === 'dashboard' && !asleep);
  useDashboardProblem({ asleep });
  const live = useLiveDashboard(now, tabBar.clockFormat, undefined, holidayDaysAhead);
  const stops = groupByRoute ? live.boards.map(board => ({ ...board, groupByRoute })) : live.boards;
  const bikesCard = bikes && bikesBoard(bikes, now);
  const openBikes = tabBar.hasBikes ? () => tabBar.onSelect('bikes') : null;
  const boards = bikesCard ? [...stops, { ...bikesCard, tiles: bikeTiles, onOpen: openBikes }] : stops;
  // Not followed: the clock draws the Dashboard each second while it shows, and then the song is read where it is.
  const songMs = usePosition(song?.position ?? NO_SONG, false);
  const card = tabBar.nowPlaying ?? null;
  const nowPlaying =
    card && song && song.durationMs > 0 ? { ...card, progress: Math.min(1, songMs / song.durationMs) } : card;
  return <Dashboard tabBar={{ ...tabBar, nowPlaying }} {...live} boards={boards} />;
}
