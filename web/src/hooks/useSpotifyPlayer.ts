import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { MusicChoice, PlaybackState, RepeatMode, SpotifyDevice, Track } from '../types';
import * as spotify from '../spotify/api';
import { lastSoloistState } from '../countdown/soloist';
import { isSignedIn } from '../spotify/auth';
import {
  checkSpotifyRetryWindow,
  NETWORK_ERROR_MESSAGE,
  recordSpotifyRetryAfter,
  SpotifyApiError
} from '../spotify/http';
import { createLatestSender } from '../spotify/latestSender';
import type { LatestSender } from '../spotify/latestSender';
import { SoloistPlayer } from '../spotify/soloistPlayer';
import type { KioskPlaybackState } from '../spotify/soloistPlayer';
import { errorMessage } from '../utils/errorMessage';
import { debugLog } from '../utils/debugLog';
import type { PositionStore } from './positionStore';
import { createPositionStore, useMovingPosition } from './positionStore';

// Spotify's playback state lags a play/pause command by a second or more, so a read right after one still reports the
// old state. For this long after a command the button keeps the state the command asked for.
const EXPECTED_PLAYING_MS = 5000;
// The same for the device: right after playback is started on, or moved to, the kiosk's player, a read still names the
// device that played before. For this long the page keeps showing the kiosk as the device (and reads again once to check).
const EXPECTED_DEVICE_MS = 8000;
const DEVICE_CHECK_MS = 3000;
// The same for shuffle and repeat: a tap shows its result at once and keeps it this long against reads that predate it.
const EXPECTED_SETTING_MS = 5000;
// The kiosk plays through its own player, Spotify Soloist, and nothing else: while it is signed in, its events carry
// every change, whichever device plays, and the playback is read from the Web API only after a command sent there and to
// learn which device took over from the kiosk (Soloist does not name it). Without a ready Soloist nothing is read: the
// page says what is wrong instead. Reading the Web API on a timer without it used up Spotify's quota, shared by every
// kiosk on one client ID.
/** The page coming back (visible, focused, online, touched after a while) asks Soloist again, but not twice within this. */
const WAKE_MIN_GAP_MS = 5000;
/** Untouched this long, the screen counts as unwatched, and a touch counts as coming back. */
const IDLE_AFTER_MS = 2 * 60_000;
/** A slider's commands (seek, volume) are sent at most this often while it is dragged. */
const DRAG_SEND_MS = 300;
/** After the last of them, the state is read once, this long after. */
const DRAG_SETTLE_READ_MS = 1000;
// Soloist starts with the page (countdown/soloist.ts) and signs in; a player that has not come up by then is reported,
// and keeps trying.
const PLAYER_START_MS = 20_000;
// Soloist reports itself signed out for a moment while it restores a session; asking for a pick waits this long first.
const SIGN_IN_GRACE_MS = 5000;
// Spotify can take a moment to answer for a player it has just listed again; one more try waits this.
const REREGISTER_RETRY_MS = 1500;
const NEXT_REPEAT: Record<RepeatMode, RepeatMode> = { off: 'context', context: 'track', track: 'off' };

type PlaybackOrNull = PlaybackState | null;

export interface PlaybackProblem {
  message: string;
  /** For pick-on-phone: the name the kiosk's Soloist goes by in Spotify Connect, as it reported it. */
  device?: string;
  recovery:
    | 'sign-in'
    | 'choose-speaker'
    | 'settings'
    | 'soloist-key'
    | 'pick-on-phone'
    | 'reconnect'
    | 'refresh'
    | 'wait'
    | 'quota';
}

/** Spotify's answer when it does not know the device a command named. */
const isDeviceUnknown = (error: unknown) => error instanceof SpotifyApiError && error.status === 404;

const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

const isPageHidden = () => typeof document !== 'undefined' && document.visibilityState === 'hidden';

function apiProblem(error: unknown): PlaybackProblem {
  let recovery: PlaybackProblem['recovery'] = 'refresh';
  if (error instanceof SpotifyApiError) {
    switch (error.status) {
      case 401: {
        recovery = 'sign-in';
        break;
      }
      case 403: {
        recovery = 'settings';
        break;
      }
      case 404: {
        recovery = 'choose-speaker';
        break;
      }
      case 429: {
        recovery = 'wait';
        break;
      }
      default:
    }
    if (error instanceof SpotifyApiError && error.retryAfter > 0) recovery = 'wait';
  }
  return { message: errorMessage(error), recovery };
}

/** What the hook gives the components. */
export interface UseSpotifyPlayer {
  /** The playback as last reported; its progress is as of then, and `position` moves on from it. */
  playbackState: PlaybackOrNull;
  /** Where the song is now, in ms, moving on each second while it plays without drawing the hook again. */
  position: PositionStore;
  browserDeviceId: string | null;
  isAuthenticated: boolean;
  /** Whether the kiosk's player is on its way: not ready yet, and with no problem to report. */
  isConnecting: boolean;
  /** Whether the kiosk's own player is the active device, and so reports every change itself. */
  isPlayerActive: boolean;
  queueVersion: number;
  /**
   * The song Spotify's Web API says plays, as a read of the queue brings it: it gives the song on screen its name and
   * cover when the kiosk's player reported it without them, and changes nothing otherwise.
   */
  describeCurrentTrack: (track: Track | null) => void;
  /**
   * Every song coming up, as the kiosk's player (Soloist) lists it, while it is the active device and has a list to show;
   * null otherwise, when the queue is read from the Web API.
   */
  kioskQueue: Track[] | null;
  error: string | null;
  problem: PlaybackProblem | null;
  clearError: () => void;
  togglePlay: () => Promise<boolean>;
  nextTrack: () => Promise<boolean>;
  /** Skips forward this many songs, one after the other, stopping at the first that fails. */
  skipAhead: (steps: number) => Promise<boolean>;
  previousTrack: () => Promise<boolean>;
  seek: (position: number) => Promise<boolean>;
  setVolume: (volume: number) => Promise<boolean>;
  toggleShuffle: () => Promise<boolean>;
  cycleRepeat: () => Promise<boolean>;
  transferPlayback: (deviceId: string) => Promise<boolean>;
  /** Playback was moved off the kiosk outside Spotify Connect (a Sonos started the song itself): follow it remotely. */
  handOff: () => Promise<void>;
  /** Starts a playlist, Liked Songs or a track: on the device that is playing, otherwise on the kiosk's player. */
  playMusic: (choice: MusicChoice) => Promise<boolean>;
  refreshPlayback: () => Promise<void>;
  retryPlayback: () => Promise<boolean>;
  reconnectPlayer: () => void;
}

/**
 * Where `state`'s song is at `now`: while playing, the progress keeps growing between events without any request.
 * `at` is when `state` was received.
 */
function progressAt(state: PlaybackOrNull, at: number, now: number): number {
  const reported = state?.progress_ms ?? state?.position ?? 0;
  if (!state?.is_playing) return reported;
  const progress = reported + Math.max(0, now - at);
  const duration = state.item?.duration_ms ?? state.duration;
  return duration ? Math.min(duration, progress) : progress;
}

/** A playback state moved on to `now`. */
function project(state: PlaybackOrNull, at: number, now: number): PlaybackOrNull {
  return state?.is_playing ? { ...state, progress_ms: progressAt(state, at, now) } : state;
}

/**
 * `state` with a new playing flag. Spotify's `actions.disallows` says "resuming" while playing and "pausing" while
 * paused, so after the flag is changed here (by a press or a player event) those two are out of date and are dropped;
 * left in, they would keep the Play button disabled until the next read from Spotify.
 */
function withPlaying(state: PlaybackState, playing: boolean): PlaybackState {
  const disallows = Object.fromEntries(
    Object.entries(state.actions?.disallows ?? {}).filter(([action]) => action !== 'pausing' && action !== 'resuming')
  );
  return { ...state, is_playing: playing, actions: { ...state.actions, disallows } };
}

/**
 * The device to show with a report from the kiosk's player, which names no other device: the kiosk (by the name its
 * Soloist reports) while it is the active device, otherwise the one last known, unless that was the kiosk.
 */
function deviceFor(
  state: NonNullable<KioskPlaybackState>,
  kioskId: string | null,
  kioskName: string | null,
  known: SpotifyDevice | undefined
): SpotifyDevice | undefined {
  if (!kioskId) return known;
  if (state.isActive) {
    return {
      id: kioskId,
      name: kioskName ?? known?.name ?? '',
      type: 'Speaker',
      is_active: true,
      ...(state.volume !== undefined && { volume_percent: state.volume })
    };
  }
  return known?.id === kioskId ? undefined : known;
}

/** The device Spotify says plays, if any. */
async function playingDevice(): Promise<SpotifyDevice | null> {
  checkSpotifyRetryWindow();
  const state = await spotify.getPlaybackState();
  return state?.device ?? null;
}

export function useSpotifyPlayer(): UseSpotifyPlayer {
  const [isAuthenticated, setIsAuthenticated] = useState(isSignedIn);
  const [snapshot, setSnapshot] = useState<{ state: PlaybackOrNull; at: number }>({ state: null, at: 0 });
  const [browserDeviceId, setBrowserDeviceId] = useState<string | null>(null);
  const [connectionError, setConnectionError] = useState<PlaybackProblem | null>(null);
  const [actionError, setActionError] = useState<PlaybackProblem | null>(null);
  const [playerError, setPlayerError] = useState<PlaybackProblem | null>(null);
  const [connectionVersion, setConnectionVersion] = useState(0);
  // True while the kiosk's player reports itself as the active device (it reports null once another device takes over).
  const [playerActive, setPlayerActive] = useState(false);
  // True once a different device was picked under Speakers: play/pause then go to that device through the Web API.
  const [remoteSelected, setRemoteSelected] = useState(false);
  // Counts the moments the queue is likely to have changed, so the queue view re-reads it.
  const [queueVersion, setQueueVersion] = useState(0);
  // The queue as the kiosk's player last listed it (see kioskQueue).
  const [playerQueue, setPlayerQueue] = useState<Track[] | null>(null);
  const playbackRequestRef = useRef(0);
  const expectedPlayingRef = useRef<{ playing: boolean; until: number } | null>(null);
  const expectedDeviceRef = useRef<{ device: SpotifyDevice; until: number } | null>(null);
  const deviceCheckRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const playPauseInFlightRef = useRef(false);
  // The kiosk's own player (Spotify Soloist on the Pi).
  const playerRef = useRef<SoloistPlayer | null>(null);
  const deviceIdRef = useRef<string | null>(null);
  // When the screen was last touched, and when the page last came back.
  const [mountedAt] = useState(Date.now);
  const lastTouchRef = useRef(mountedAt);
  const lastWakeRef = useRef(0);

  const problemForApi = useCallback((error: unknown) => {
    if (error instanceof SpotifyApiError) recordSpotifyRetryAfter(error);
    return apiProblem(error);
  }, []);
  const checkRetryWindow = checkSpotifyRetryWindow;

  const setPlayback = useCallback((next: PlaybackOrNull | ((current: PlaybackOrNull) => PlaybackOrNull)) => {
    const at = Date.now();
    setSnapshot(previous => {
      const current = project(previous.state, previous.at, at);
      return { state: typeof next === 'function' ? next(current) : next, at };
    });
  }, []);

  const playbackState = snapshot.state;
  // Moves the progress bar between events; it makes no request.
  const [positionStore] = useState(createPositionStore);
  const positionAt = useCallback((now: number) => progressAt(snapshot.state, snapshot.at, now), [snapshot]);
  useMovingPosition(positionStore, positionAt, Boolean(snapshot.state?.is_playing));

  const describeCurrentTrack = useCallback((track: Track | null) => {
    if (!track?.id || track.name === undefined) return;
    setSnapshot(previous => {
      const shown = previous.state?.item;
      // Only the song on screen, and only while it has no name: the kiosk's player otherwise has the last word.
      return shown !== undefined && shown.id === track.id && shown.name === undefined
        ? { ...previous, state: { ...previous.state, item: track } }
        : previous;
    });
  }, []);

  const bumpQueue = useCallback(() => setQueueVersion(version => version + 1), []);

  // Keeps the button on `playing` against reads that predate it, until Spotify agrees or the hold runs out.
  const holdPlaying = useCallback((playing: boolean) => {
    expectedPlayingRef.current = { playing, until: Date.now() + EXPECTED_PLAYING_MS };
    playbackRequestRef.current++;
  }, []);

  // The shuffle and repeat a tap asked for, held against reads that predate it until Spotify agrees or the hold runs out.
  const expectedSettingsRef = useRef<{
    shuffle?: { on: boolean; until: number } | undefined;
    repeat?: { mode: RepeatMode; until: number } | undefined;
  }>({});
  const heldShuffle = useCallback((reported: boolean) => {
    const held = expectedSettingsRef.current.shuffle;
    if (!held) return reported;
    if (reported === held.on || Date.now() > held.until) {
      expectedSettingsRef.current = { ...expectedSettingsRef.current, shuffle: undefined };
      return reported;
    }
    return held.on;
  }, []);
  const heldRepeat = useCallback((reported: RepeatMode) => {
    const held = expectedSettingsRef.current.repeat;
    if (!held) return reported;
    if (reported === held.mode || Date.now() > held.until) {
      expectedSettingsRef.current = { ...expectedSettingsRef.current, repeat: undefined };
      return reported;
    }
    return held.mode;
  }, []);

  // The device a read should show: while playback is settling onto the kiosk's player, a read that still names the
  // previous device is shown as the kiosk instead. Spotify agreeing, or the window passing, ends the hold.
  const heldDevice = useCallback((state: PlaybackOrNull): PlaybackOrNull => {
    const held = expectedDeviceRef.current;
    if (!held || !state) return state;
    if (state.device?.id === held.device.id || Date.now() > held.until) {
      expectedDeviceRef.current = null;
      return state;
    }
    return { ...state, device: held.device };
  }, []);

  const refreshPlayback = useCallback(async (): Promise<PlaybackOrNull | undefined> => {
    const requestId = ++playbackRequestRef.current;
    checkRetryWindow();
    const read = await spotify.getPlaybackState();
    if (requestId !== playbackRequestRef.current) return undefined;
    const state = heldDevice(
      read && {
        ...read,
        ...(read.shuffle_state !== undefined && { shuffle_state: heldShuffle(read.shuffle_state) }),
        ...(read.repeat_state !== undefined && { repeat_state: heldRepeat(read.repeat_state) })
      }
    );
    setConnectionError(null);
    setActionError(current =>
      current?.message === NETWORK_ERROR_MESSAGE || current?.recovery === 'wait' ? null : current
    );
    const expected = expectedPlayingRef.current;
    if (expected && state) {
      // Spotify agreeing, or the window passing, ends the hold; until then a stale read must not flip the button back.
      if (state.is_playing === expected.playing || Date.now() > expected.until) expectedPlayingRef.current = null;
      else {
        const held = withPlaying(state, expected.playing);
        setPlayback(held);
        return held;
      }
    }
    setPlayback(state);
    return state;
  }, [setPlayback, checkRetryWindow, heldShuffle, heldRepeat, heldDevice]);

  const reportConnectionError = useCallback(
    (error: unknown) => {
      setConnectionError(problemForApi(error));
      if (error instanceof SpotifyApiError && error.status === 401 && !isSignedIn()) {
        setIsAuthenticated(false);
        setPlayback(null);
      }
    },
    [setPlayback, problemForApi]
  );

  // Refreshing confirms state only: resending a skip after an uncertain reply could skip a second track.
  const retryPlayback = async () => {
    try {
      await refreshPlayback();
      setConnectionError(null);
      setActionError(null);
      bumpQueue();
      return true;
    } catch (error) {
      reportConnectionError(error);
      return false;
    }
  };

  const readDeviceId = snapshot.state?.device?.id;
  const playerDriven =
    playerActive && !remoteSelected && (!readDeviceId || !browserDeviceId || readDeviceId === browserDeviceId);
  // A background tab's timers are throttled and its connections can drop, so when the page comes back to the front (or
  // online, or is touched after a while untouched) it asks the kiosk's player for its state again at once, and the queue
  // view reads its list. The events come in bunches (visible and focus together), so they make one ask.
  useEffect(() => {
    if (!isAuthenticated) return;
    const wake = () => {
      if (isPageHidden()) return;
      const at = Date.now();
      if (at - lastWakeRef.current < WAKE_MIN_GAP_MS) return;
      lastWakeRef.current = at;
      bumpQueue();
      playerRef.current?.refresh();
    };
    const touched = () => {
      const wasIdle = Date.now() - lastTouchRef.current >= IDLE_AFTER_MS;
      lastTouchRef.current = Date.now();
      if (wasIdle) wake();
    };
    document.addEventListener('visibilitychange', wake);
    window.addEventListener('focus', wake);
    window.addEventListener('online', wake);
    window.addEventListener('pointerdown', touched, { capture: true, passive: true });
    window.addEventListener('keydown', touched, { capture: true, passive: true });
    return () => {
      document.removeEventListener('visibilitychange', wake);
      window.removeEventListener('focus', wake);
      window.removeEventListener('online', wake);
      window.removeEventListener('pointerdown', touched, { capture: true });
      window.removeEventListener('keydown', touched, { capture: true });
    };
  }, [isAuthenticated, bumpQueue]);

  // The kiosk's own player: Spotify Soloist, which the Pi's service runs for the active person. While it is signed in it
  // reports the account's playback, whichever device plays, the moment it changes.
  useEffect(() => {
    if (!isAuthenticated) return;
    // Set once this player is let go (a reconnect, a sign-out, the page closing), so a late answer changes nothing.
    let cancelled = false;
    // Whether the ready player last said it is the active device; null until it said either.
    let wasActive: boolean | null = null;
    // Soloist never names the device that plays, so once another one takes over, Spotify is asked which (and its
    // volume): once, and once more if that fails.
    const readPlayingDevice = async () => {
      let device: SpotifyDevice | null;
      try {
        device = await playingDevice();
      } catch {
        device = await playingDevice().catch(() => null);
      }
      // Not once the kiosk took over again meanwhile or the player was let go, nor while Spotify still names the kiosk.
      if (cancelled || wasActive !== false || !device || device.id === deviceIdRef.current) return;
      setPlayback(current => current && { ...current, device });
    };
    const applyPlayerState = (state: KioskPlaybackState) => {
      const isActive = Boolean(state?.isActive);
      if (deviceIdRef.current) {
        if (!isActive && wasActive !== false) void readPlayingDevice();
        wasActive = isActive;
      }
      setPlayerActive(isActive);
      // While another device plays (or none) the queue comes from the Web API, and Soloist's list is stale by the time
      // it is the active device again.
      if (!state?.isActive) setPlayerQueue(null);
      if (!state) return;
      holdPlaying(!state.paused);
      const { track } = state;
      const kioskId = deviceIdRef.current;
      const kioskName = playerRef.current?.deviceName ?? null;
      setPlayback(current => {
        const { device, ...rest } = withPlaying(current ?? {}, !state.paused);
        const shown = deviceFor(state, kioskId, kioskName, device);
        return {
          ...rest,
          ...(shown && { device: shown }),
          progress_ms: state.position,
          ...(state.duration !== undefined && { duration: state.duration }),
          ...(state.shuffle !== undefined && { shuffle_state: heldShuffle(state.shuffle) }),
          ...(state.repeat && { repeat_state: heldRepeat(state.repeat) }),
          // A new song shows at once, without its name until that arrives; a song reported again without its details
          // keeps those already shown.
          ...(track &&
            (current?.item?.id !== track.id || (current?.item?.name === undefined && track.name !== undefined)) && {
              item: track
            })
        };
      });
    };

    let signInTimer: ReturnType<typeof setTimeout> | undefined;
    const startTimer = setTimeout(() => {
      setPlayerError(
        lastSoloistState() === 'no-key'
          ? {
              message:
                'To play on the kiosk, its owner adds its Soloist key on their phone, from the code that Add key shows.',
              recovery: 'soloist-key'
            }
          : { message: 'The kiosk player did not start. Try reconnecting.', recovery: 'reconnect' }
      );
    }, PLAYER_START_MS);
    const player = new SoloistPlayer({
      onReady: deviceId => {
        clearTimeout(startTimer);
        clearTimeout(signInTimer);
        debugLog('info', 'soloist', `Kiosk player ready as device ${deviceId}`);
        deviceIdRef.current = deviceId;
        setBrowserDeviceId(deviceId);
        setPlayerError(null);
        // Its state came before its id was known: asked for again, it can show the kiosk as the device.
        playerRef.current?.refresh();
        bumpQueue();
      },
      onNotReady: () => {
        debugLog('warn', 'soloist', 'Kiosk player went offline');
        deviceIdRef.current = null;
        wasActive = null;
        setBrowserDeviceId(null);
        // Without the kiosk's player nothing follows the playback, so what it last said is not shown as if it still held.
        setPlayback(null);
        setPlayerError({
          message: 'The tablet player disconnected. Check the connection or select another speaker.',
          recovery: 'reconnect'
        });
      },
      onSignedOut: () => {
        clearTimeout(startTimer);
        clearTimeout(signInTimer);
        debugLog('info', 'soloist', 'Kiosk player waits to be signed in');
        // Soloist says it is signed out for a moment as it starts, before it restores the person's session, so neither
        // that nor the disconnect it causes is reported unless it lasts. What it last said is not shown meanwhile.
        setPlayback(null);
        setPlayerError(null);
        signInTimer = setTimeout(() => {
          // The name Soloist reported, which kiosk-server picks for each kiosk (server/src/soloist.ts).
          const device = playerRef.current?.deviceName ?? undefined;
          setPlayerError({
            message: `To sign the kiosk in, pick ${device ?? 'it'} in Spotify on your phone.`,
            recovery: 'pick-on-phone',
            ...(device && { device })
          });
        }, SIGN_IN_GRACE_MS);
      },
      onState: applyPlayerState,
      onQueue: upcoming => {
        setPlayerQueue(upcoming);
        // Without Soloist's list, the queue view reads the Web API's.
        if (!upcoming) bumpQueue();
      }
    });
    playerRef.current = player;
    debugLog('info', 'soloist', 'Connecting the kiosk player');
    player.connect();
    return () => {
      cancelled = true;
      clearTimeout(startTimer);
      clearTimeout(signInTimer);
      player.disconnect();
      playerRef.current = null;
      deviceIdRef.current = null;
      setPlayerActive(false);
      setPlayerQueue(null);
      setBrowserDeviceId(null);
    };
  }, [isAuthenticated, holdPlaying, setPlayback, bumpQueue, heldShuffle, heldRepeat, connectionVersion]);

  const runCommand = useCallback(
    async (command: () => Promise<unknown>) => {
      try {
        checkRetryWindow();
        await command();
        await refreshPlayback();
        setActionError(null);
        return true;
      } catch (error) {
        setActionError(problemForApi(error));
        return false;
      }
    },
    [refreshPlayback, checkRetryWindow, problemForApi]
  );

  // Seek and volume come from sliders, which give a value for every step of a drag. Through the Web API each is sent at
  // most every DRAG_SEND_MS, one at a time and always the last, and the state is read once after the drag, not after
  // every step (that was well over 100 requests a second while dragging).
  const refreshRef = useRef(refreshPlayback);
  useLayoutEffect(() => {
    refreshRef.current = refreshPlayback;
  });
  const settleTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  // The kiosk's player takes drags the same way, though it answers at once: a step per command would flood its socket.
  const [dragSenders] = useState(() => {
    const sendDrag = (command: () => Promise<unknown>) => async () => {
      try {
        checkSpotifyRetryWindow();
        await command();
        setActionError(null);
        return true;
      } catch (error) {
        if (error instanceof SpotifyApiError) recordSpotifyRetryAfter(error);
        setActionError(apiProblem(error));
        return false;
      }
    };
    const sendToPlayer = async (command: (player: SoloistPlayer) => Promise<void>) => {
      const player = playerRef.current;
      if (!player?.isActive) return false;
      try {
        await command(player);
        setActionError(null);
        return true;
      } catch (error) {
        if (error instanceof SpotifyApiError) recordSpotifyRetryAfter(error);
        setActionError(apiProblem(error));
        player.refresh();
        return false;
      }
    };
    const settle = () => {
      clearTimeout(settleTimerRef.current);
      settleTimerRef.current = setTimeout(() => {
        refreshRef.current().catch(() => {});
      }, DRAG_SETTLE_READ_MS);
    };
    return {
      seek: createLatestSender((position: number) => sendDrag(() => spotify.seek(position))(), DRAG_SEND_MS, settle),
      volume: createLatestSender(
        (percent: number) => sendDrag(() => spotify.setVolume(percent))(),
        DRAG_SEND_MS,
        settle
      ),
      playerSeek: createLatestSender((ms: number) => sendToPlayer(player => player.seek(ms)), DRAG_SEND_MS),
      playerVolume: createLatestSender(
        (percent: number) => sendToPlayer(player => player.setVolume(percent)),
        DRAG_SEND_MS
      )
    };
  });
  useEffect(
    () => () => {
      clearTimeout(settleTimerRef.current);
      for (const sender of Object.values(dragSenders)) sender.cancel();
    },
    [dragSenders]
  );
  const sendDragged = (sender: LatestSender<number>, value: number) => {
    // A newer step is on its way: the read after the drag waits for it.
    clearTimeout(settleTimerRef.current);
    return sender.push(value);
  };

  // The kiosk's player is the one to drive unless another device was picked under Speakers. Soloist's commands act on
  // whichever device is active, so they only go to it while it reports itself active; otherwise commands go to the
  // active device through the Web API.
  const kioskPlayer = () => (remoteSelected ? null : playerRef.current);

  /** Runs a command on the kiosk's player; its state change arrives as an event. Null when the player is not active. */
  const runPlayerCommand = async (command: (player: SoloistPlayer) => Promise<void>) => {
    const player = kioskPlayer();
    if (!player?.isActive) return null;
    try {
      await command(player);
      setActionError(null);
      return true;
    } catch (error) {
      setActionError(problemForApi(error));
      // The player may have dropped; read where it really is.
      player.refresh();
      return false;
    }
  };

  useEffect(() => () => clearTimeout(deviceCheckRef.current), []);

  /**
   * Playback is being started on, or moved to, the kiosk's player: show it as the device until Spotify says so too
   * (its state lags by seconds and would name the previous device), and read once more shortly to check.
   */
  const holdThisDevice = useCallback(() => {
    const id = deviceIdRef.current ?? browserDeviceId;
    // Its id was found by this name, so it is there whenever the id is.
    const name = playerRef.current?.deviceName;
    if (!id || !name) return;
    const device: SpotifyDevice = { id, name, type: 'Speaker', is_active: true };
    expectedDeviceRef.current = { device, until: Date.now() + EXPECTED_DEVICE_MS };
    clearTimeout(deviceCheckRef.current);
    deviceCheckRef.current = setTimeout(() => {
      refreshPlayback().catch(() => {});
    }, DEVICE_CHECK_MS);
  }, [browserDeviceId, refreshPlayback]);
  const releaseDevice = useCallback(() => {
    expectedDeviceRef.current = null;
    clearTimeout(deviceCheckRef.current);
  }, []);

  /**
   * Spotify can answer 404 for the kiosk's player under the id it was listed with (Soloist started again, or Spotify
   * listed it anew). The player is looked up in Spotify's device list again, and this resolves with its id, or null
   * when Spotify does not list it.
   */
  const reregister = useCallback(async (): Promise<string | null> => {
    debugLog('warn', 'soloist', 'Spotify does not know the kiosk player under its id any more; looking it up again');
    return (await playerRef.current?.refreshDevice()) ?? null;
  }, []);

  /**
   * Runs a command that names the kiosk's player. When Spotify answers that it does not know the player, it is looked
   * up again and the command runs once more on its id (and once after a short wait, while Spotify catches up).
   */
  const onThisPlayer = useCallback(
    async <T>(deviceId: string, run: (id: string) => Promise<T>): Promise<T> => {
      try {
        return await run(deviceId);
      } catch (error) {
        if (!isDeviceUnknown(error)) throw error;
        const fresh = await reregister();
        if (!fresh) throw error;
        let result: T;
        try {
          result = await run(fresh);
        } catch (again) {
          if (!isDeviceUnknown(again)) throw again;
          await pause(REREGISTER_RETRY_MS);
          result = await run(fresh);
        }
        // The device shown while Spotify catches up is the player under its new id.
        holdThisDevice();
        return result;
      }
    },
    [reregister, holdThisDevice]
  );

  /** Moves playback to a device through the Web API and brings the state up to date. */
  const transferTo = useCallback(
    async (deviceId: string, play: boolean) => {
      checkRetryWindow();
      const toThisPage = deviceId === browserDeviceId;
      // Starting on the kiosk's player can raise its volume a step; it sets the volume it had again once it plays.
      if (toThisPage && play) playerRef.current?.expectStart();
      if (toThisPage) await onThisPlayer(deviceId, id => spotify.transferPlayback(id, play));
      else await spotify.transferPlayback(deviceId, play);
      setRemoteSelected(!toThisPage);
      // The kiosk's player is now the active device: later presses go to it, not into another transfer.
      if (toThisPage) {
        holdThisDevice();
        setPlayerActive(true);
      } else {
        releaseDevice();
      }
      await refreshPlayback();
      bumpQueue();
      setActionError(null);
    },
    [browserDeviceId, refreshPlayback, bumpQueue, checkRetryWindow, holdThisDevice, releaseDevice, onThisPlayer]
  );

  // Flips the button at once and holds that state against stale reads; a second press while the first command is still
  // in flight is ignored (it would otherwise send the same command twice and Spotify refuses the second).
  const togglePlay = async () => {
    if (playPauseInFlightRef.current) return false;
    playPauseInFlightRef.current = true;
    const playing = !playbackState?.is_playing;
    const previous = playbackState;
    holdPlaying(playing);
    setPlayback(current => (current ? withPlaying(current, playing) : current));
    try {
      const player = kioskPlayer();
      let ok: boolean;
      if (player?.isActive) {
        ok = (await runPlayerCommand(active => (playing ? active.play() : active.pause()))) === true;
      } else if (player && playing && browserDeviceId) {
        // Not the active device yet: the first Play makes the kiosk the player (on a press, so loading the page
        // never takes over what is playing elsewhere).
        try {
          await transferTo(browserDeviceId, true);
          ok = true;
        } catch (error) {
          setActionError(problemForApi(error));
          ok = false;
        }
      } else ok = await runCommand(() => (playing ? spotify.play() : spotify.pause()));
      if (!ok) {
        expectedPlayingRef.current = null;
        setPlayback(previous);
      }
      return ok;
    } finally {
      playPauseInFlightRef.current = false;
    }
  };

  const transport = async (command: (player: SoloistPlayer) => Promise<void>, apiCommand: () => Promise<unknown>) =>
    (await runPlayerCommand(command)) ?? runCommand(apiCommand);

  /**
   * Sends a shuffle or repeat change. The button shows the new setting at once and keeps it against reads that predate
   * the change, until Spotify reports the same (or EXPECTED_SETTING_MS has passed); a change that fails puts it back.
   */
  const runSetting = async (apiCommand: () => Promise<unknown>, change: { shuffle?: boolean; repeat?: RepeatMode }) => {
    const before = { shuffle: playbackState?.shuffle_state, repeat: playbackState?.repeat_state };
    const until = Date.now() + EXPECTED_SETTING_MS;
    expectedSettingsRef.current = {
      ...expectedSettingsRef.current,
      ...(change.shuffle !== undefined && { shuffle: { on: change.shuffle, until } }),
      ...(change.repeat && { repeat: { mode: change.repeat, until } })
    };
    setPlayback(
      current =>
        current && {
          ...current,
          ...(change.shuffle !== undefined && { shuffle_state: change.shuffle }),
          ...(change.repeat && { repeat_state: change.repeat })
        }
    );
    try {
      checkRetryWindow();
      await apiCommand();
      setActionError(null);
      return true;
    } catch (error) {
      // Back to what it was, and no longer held.
      expectedSettingsRef.current = {
        ...expectedSettingsRef.current,
        ...(change.shuffle !== undefined && { shuffle: undefined }),
        ...(change.repeat && { repeat: undefined })
      };
      setPlayback(
        current =>
          current && {
            ...current,
            ...(change.shuffle !== undefined && before.shuffle !== undefined && { shuffle_state: before.shuffle }),
            ...(change.repeat && before.repeat && { repeat_state: before.repeat })
          }
      );
      setActionError(problemForApi(error));
      return false;
    }
  };

  const transferPlayback = async (deviceId: string) => {
    try {
      await transferTo(deviceId, false);
      return true;
    } catch (error) {
      setActionError(problemForApi(error));
      throw error;
    }
  };

  // The account now plays somewhere this page did not send it through Spotify (a Sonos playing the song itself). The
  // page stops treating the kiosk's player as the active one and sends its commands through the Web API, as after moving
  // to a Connect speaker, so the kiosk going quiet is not reported as a problem.
  const handOff = async () => {
    setRemoteSelected(true);
    setPlayerActive(false);
    releaseDevice();
    expectedPlayingRef.current = null;
    setActionError(null);
    try {
      await refreshPlayback();
    } catch {
      // Soloist's events still follow the playback, whichever device plays.
    }
    bumpQueue();
  };

  const nextTrack = () =>
    transport(
      player => player.nextTrack(),
      () => spotify.next()
    );

  const playMusic = async (choice: MusicChoice) => {
    const activeId = playbackState?.device?.id ?? null;
    const deviceId = remoteSelected && activeId ? activeId : (browserDeviceId ?? activeId);
    const toThisPage = Boolean(deviceId) && deviceId === browserDeviceId;
    // Held before the command: the read that follows it already predates the change.
    if (toThisPage) holdThisDevice();
    else releaseDevice();
    const ok = await runCommand(() =>
      toThisPage && deviceId
        ? onThisPlayer(deviceId, id => spotify.playChoice(choice, id))
        : spotify.playChoice(choice, deviceId)
    );
    if (ok) {
      if (toThisPage) {
        setRemoteSelected(false);
        setPlayerActive(true);
      }
      bumpQueue();
    } else {
      releaseDevice();
    }
    return ok;
  };

  const problem = actionError ?? connectionError ?? playerError;
  // The kiosk's player is on its way until it is ready or has a problem to report.
  const isConnecting = isAuthenticated && !browserDeviceId && !playerError;
  return {
    playbackState,
    position: positionStore,
    browserDeviceId,
    isAuthenticated,
    isConnecting,
    isPlayerActive: playerDriven,
    queueVersion,
    describeCurrentTrack,
    kioskQueue: playerDriven ? playerQueue : null,
    error: problem?.message ?? null,
    problem,
    clearError: () => setActionError(null),
    togglePlay,
    nextTrack,
    skipAhead: async (steps: number) => {
      for (let step = 0; step < steps; step++) {
        // Each skip must land before the next, so the loop waits on every one.
        // eslint-disable-next-line no-await-in-loop
        if (!(await nextTrack())) return false;
      }
      return true;
    },
    previousTrack: () =>
      transport(
        player => player.previousTrack(),
        () => spotify.previous()
      ),
    seek: async (position: number) => {
      const ms = Math.round(position);
      if (kioskPlayer()?.isActive) return dragSenders.playerSeek.push(ms);
      // Shown at once; Spotify's state lags the seek.
      setPlayback(current => current && { ...current, progress_ms: ms });
      return sendDragged(dragSenders.seek, ms);
    },
    setVolume: async (volume: number) => {
      const percent = Math.round(volume * 100);
      if (kioskPlayer()?.isActive) return dragSenders.playerVolume.push(percent);
      setPlayback(current =>
        current?.device ? { ...current, device: { ...current.device, volume_percent: percent } } : current
      );
      return sendDragged(dragSenders.volume, percent);
    },
    toggleShuffle: () => {
      const on = !playbackState?.shuffle_state;
      return runSetting(() => spotify.setShuffle(on), { shuffle: on });
    },
    cycleRepeat: () => {
      const mode = NEXT_REPEAT[playbackState?.repeat_state ?? 'off'];
      return runSetting(() => spotify.setRepeat(mode), { repeat: mode });
    },
    transferPlayback,
    handOff,
    playMusic,
    refreshPlayback: async () => {
      await refreshPlayback();
    },
    retryPlayback,
    reconnectPlayer: () => {
      setPlayerError(null);
      setConnectionVersion(version => version + 1);
    }
  };
}
