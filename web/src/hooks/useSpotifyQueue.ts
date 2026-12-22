import { useEffect, useState } from 'react';
import { getQueue } from '../spotify/api';
import { getSpotifyRetryDelay, recordSpotifyRetryAfter, screenMessage, SpotifyApiError } from '../spotify/http';
import type { Track } from '../types';
import { errorMessage } from '../utils/errorMessage';
import { useLogChanges } from './useLogChanges';
import { useSpotifyCooldown } from './useSpotifyCooldown';
import { useSpotifyPolling } from './useSpotifyPolling';

/** Where reading the queue stands: `waiting` is for Spotify to take requests again. */
export type QueueStatus = 'idle' | 'loading' | 'ready' | 'waiting' | 'error';

// While the kiosk's player is active and lists its queue itself the Web API is not asked at all; while it is active
// without a list, the queue is re-read when it says the queue changed, and this is only a safety net.
const PLAYER_QUEUE_POLL_MS = 20_000;
// While another device plays, Soloist passes on its song changes but not its queue, so the Web API's is read at each new
// song, when the queue is opened, and otherwise this seldom: a change made in the middle of a song on that device shows
// within this.
const QUEUE_POLL_MS = 30_000;
const isPageHidden = () => document.visibilityState === 'hidden';

interface SpotifyQueueOptions {
  /** Whether Spotify's queue is what plays next, and can be read. */
  canPoll: boolean;
  /** The queue as the kiosk's player lists it (useSpotifyPlayer's kioskQueue); null while it lists none. */
  playerQueue: Track[] | null;
  isPlayerActive: boolean;
  /** Changes whenever the kiosk's player says its queue changed. */
  version: number;
  trackId: string | undefined;
  isPlaying: boolean;
  /** Whether the queue is in view: coming into view reads it at once. */
  shown: boolean;
  /** Whether the screen sleeps, when nothing is read. */
  asleep: boolean;
  /** Told the song the Web API says plays, with each read. */
  onCurrentTrack: (track: Track | null) => void;
}

/** The songs Spotify plays next: the kiosk's player's own list while it has one, else the Web API's, read on a timer. */
export function useSpotifyQueue({
  canPoll,
  playerQueue,
  isPlayerActive,
  version,
  trackId,
  isPlaying,
  shown,
  asleep,
  onCurrentTrack
}: Readonly<SpotifyQueueOptions>) {
  // While the kiosk's player (Soloist) is signed in and the active device, it lists the whole queue itself, at every
  // change; the Web API is only polled without that list. Soloist's queue is its own, not the playing device's, so while
  // another device plays the Web API's is used.
  const kioskQueue = canPoll ? playerQueue : null;
  const hasKioskQueue = Boolean(kioskQueue);
  const waitingForSpotify = useSpotifyCooldown() > 0;
  const { enabled: pollEnabled, quotaExceeded } = useSpotifyPolling();
  const [queue, setQueue] = useState<Track[]>([]);
  const [queueStatus, setQueueStatus] = useState<QueueStatus>(canPoll ? 'loading' : 'idle');
  const [queueRequestVersion, setQueueRequestVersion] = useState(0);
  // A hidden page shows no queue, so it is not read meanwhile.
  const [pageHidden, setPageHidden] = useState(isPageHidden);
  useEffect(() => {
    const follow = () => setPageHidden(isPageHidden());
    document.addEventListener('visibilitychange', follow);
    return () => document.removeEventListener('visibilitychange', follow);
  }, []);
  // The screen says all of it; the log, which leaves the tablet, only what the app itself says (SpotifyApiError).
  const [queueError, setQueueError] = useState<{ shown: string; logged: string } | null>(null);
  useLogChanges(queueError?.logged, 'queue');
  // Opening the queue reads it at once, as the timer behind it is slow while another device plays (adjusted during
  // render, not in an effect).
  const [wasShown, setWasShown] = useState(shown);
  if (wasShown !== shown) {
    setWasShown(shown);
    if (shown) setQueueRequestVersion(request => request + 1);
  }

  // Drop the queue and its error as soon as polling stops (adjusted during render, not in an effect).
  const [couldPollQueue, setCouldPollQueue] = useState(canPoll);
  if (couldPollQueue !== canPoll) {
    setCouldPollQueue(canPoll);
    setQueueStatus(canPoll ? 'loading' : 'idle');
    if (!canPoll) {
      setQueue([]);
      setQueueError(null);
    }
  }

  useEffect(() => {
    // The queue is not shown while the screen sleeps or the page is hidden; waking it reads the queue again at once.
    if (quotaExceeded || pageHidden || hasKioskQueue || !canPoll || asleep) return;
    let cancelled = false;
    // Read through a function: TypeScript narrows the flag to `false` and cannot see the cleanup flip it mid-await.
    const isCancelled = () => cancelled;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let failures = 0;
    const base = isPlayerActive ? PLAYER_QUEUE_POLL_MS : QUEUE_POLL_MS;
    const poll = async () => {
      const retryWait = getSpotifyRetryDelay();
      if (retryWait > 0) {
        timer = setTimeout(() => void poll(), retryWait);
        return;
      }
      setQueueStatus('loading');
      let delay = base;
      try {
        const data = await getQueue();
        if (isCancelled()) return;
        setQueue(data.queue);
        // The reply names the song that plays too, which the kiosk's player can leave without its name.
        onCurrentTrack(data.currently_playing ?? null);
        setQueueStatus('ready');
        setQueueError(null);
        failures = 0;
      } catch (caught) {
        if (isCancelled()) return;
        setQueueError({ shown: screenMessage(caught), logged: errorMessage(caught) });
        setQueueStatus('error');
        if (caught instanceof SpotifyApiError) recordSpotifyRetryAfter(caught);
        delay = Math.max(Math.min(60_000, base * 2 ** ++failures), getSpotifyRetryDelay());
      }
      // Nothing playing means nothing moves through the queue; playing again or a new track reads it at once.
      if (isPlaying && pollEnabled && !isCancelled()) timer = setTimeout(() => void poll(), delay);
    };
    void poll();
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [
    trackId,
    canPoll,
    hasKioskQueue,
    asleep,
    pageHidden,
    quotaExceeded,
    pollEnabled,
    isPlayerActive,
    isPlaying,
    version,
    queueRequestVersion,
    onCurrentTrack
  ]);

  // The kiosk player's queue does not wait for the Web API.
  const status: QueueStatus = waitingForSpotify ? 'waiting' : queueStatus;
  return {
    tracks: kioskQueue ?? queue,
    status: kioskQueue ? ('ready' as const) : status,
    error: kioskQueue ? null : (queueError?.shown ?? null),
    /** Reads the queue again at once. */
    reload: () => setQueueRequestVersion(request => request + 1),
    /** The queue as it is now: the kiosk player's, or else a fresh read of Spotify's (the last one, if that fails). */
    readNow: async (): Promise<Track[]> =>
      kioskQueue ??
      (await getQueue()
        .then(reply => reply.queue)
        .catch(() => queue))
  };
}
