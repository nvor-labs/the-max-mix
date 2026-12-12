// The Dashboard as the visual tests draw it: an owned kiosk's, from what countdown-server's live feed sends (the e2e
// tests' fake feed, e2e/fake-countdown.ts), laid out by the app's CSS on the tablet as TabletView puts it there.
import type { StoredBikes } from 'countdown-api';
import { DASHBOARD_NOW, feedAt } from '../../../e2e/fake-countdown';
import { fakeAccount, PIXEL_GIF } from '../../../e2e/fake-spotify-account';
import { bikesBoard } from '../bikes/board';
import type { MapTiles } from '../bikes/mapTiles';
import Dashboard from '../components/Dashboard';
import { dashboardProps } from '../dashboard/dashboardProps';
import type { FeedEvent } from '../dashboard/feed';
import { EMPTY_SNAPSHOT, withEvent } from '../dashboard/live';
import { nowPlayingCard } from '../dashboard/nowPlaying';
import { Tab } from './visual';

/** What the fake feed sends instead of its usual weather, departures and notices (feedAt's options). */
export type FeedOptions = NonNullable<Parameters<typeof feedAt>[1]>;

const noop = () => {};
/** The feed as the e2e tests' fake sends it by default. */
const USUAL: FeedOptions = {};

/**
 * The Dashboard tab of an owned kiosk at `now` (the e2e tests' fixed time unless given), with what the live feed sends
 * then (`feed` changes it as it does the e2e tests'), and the fake Spotify account's song playing in the card under the
 * clock. `groupByRoute` gives each board a row per route, as the config's arrivals can; `bikes` adds the scooters card
 * after the stops' boards, as read at `now`, its map reading `bikeTiles` (without, its dots on the plain ground).
 */
export function OwnedDashboard({
  now = DASHBOARD_NOW,
  feed = USUAL,
  groupByRoute = false,
  bikes = null,
  bikeTiles = null
}: Readonly<{
  now?: Date;
  feed?: FeedOptions;
  groupByRoute?: boolean;
  bikes?: StoredBikes | null;
  bikeTiles?: MapTiles | null;
}>) {
  const { weather, arrivals, notices } = feedAt(now, feed);
  const events = [
    { event: 'weather', data: weather },
    { event: 'arrivals', data: arrivals },
    { event: 'notices', data: notices }
  ] as FeedEvent[];
  let snapshot = EMPTY_SNAPSHOT;
  for (const event of events) snapshot = withEvent(snapshot, event);
  const { playback } = fakeAccount(() => `data:image/gif;base64,${PIXEL_GIF}`);
  const props = dashboardProps(snapshot, now, '24h');
  const stops = groupByRoute ? props.boards.map(board => ({ ...board, groupByRoute })) : props.boards;
  const bikesCard = bikes && bikesBoard(bikes, now);
  // As on a kiosk with the Bikes tab, whose card opens it.
  const boards = bikesCard ? [...stops, { ...bikesCard, tiles: bikeTiles, onOpen: () => {} }] : stops;
  return (
    <Tab onPhoto={false}>
      <Dashboard
        tabBar={{
          active: 'dashboard',
          onSelect: noop,
          person: { name: 'max', pictureUrl: null },
          onSearch: null,
          now,
          clockFormat: '24h',
          nowPlaying: nowPlayingCard(playback, { controlsEnabled: true, onPlayPause: noop, onNext: noop })
        }}
        {...props}
        boards={boards}
      />
    </Tab>
  );
}

/** The boards along the bottom of the Dashboard drawn in `container`. */
export function departuresIn(container: HTMLElement): HTMLElement {
  const departures = container.querySelector<HTMLElement>('.dashboard-departures');
  if (!departures) throw new Error('no departures');
  return departures;
}

/** Waits two frames, for what the page measures as it lays out (its resize observers) to have settled. */
export async function laidOut(): Promise<void> {
  await new Promise(resolve => {
    requestAnimationFrame(() => requestAnimationFrame(resolve));
  });
}
