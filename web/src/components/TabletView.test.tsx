// cspell:ignore nord Sofienbergparken
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { Mock } from 'vitest';
import { render, screen, fireEvent, act, within } from '@testing-library/react';
import type { StoredBikes, TouchscreenConfig } from 'countdown-api';
import { installCanvasStub } from '../test/canvas';
import { defined } from '../test/defined';
import { FakeWebSocket, fakeSocketCount, latestFakeSocket, resetFakeSockets } from '../test/fakeWebSocket';
import { clearLyricsCache } from '../hooks/useLyrics';
import { fetchSpotify, recordSpotifyRetryAfter, resetSpotifyRateLimit, SpotifyApiError } from '../spotify/http';
import bikesFixture from '../../../vendor/countdown-api/src/countdown_api/fixtures/bikes.json';
import fixture from '../../../vendor/countdown-api/src/countdown_api/fixtures/touchscreen.json';
import * as deviceConfig from '../countdown/config';
import { getAppStatus } from '../countdown/status';
import * as kioskLights from '../lights/kiosk';
import { QUIET_DIM_MS } from '../hooks/useScreenSleep';
import { clearDebugLog, getDebugEntries } from '../utils/debugLog';
import { DEFAULT_LYRICS_STYLE, getLyricsStyle, setLyricsStyle } from '../utils/lyricsStyle';
import { renderOnSpotifyTab } from '../test/onSpotifyTab';
import { createPositionStore } from '../hooks/positionStore';
import TabletView from './TabletView';

const player = vi.hoisted(() => {
  type PlayerMock = Record<string, unknown> &
    Partial<
      Record<
        | 'togglePlay'
        | 'nextTrack'
        | 'skipAhead'
        | 'previousTrack'
        | 'setVolume'
        | 'seek'
        | 'refreshPlayback'
        | 'describeCurrentTrack'
        | 'transferPlayback'
        | 'retryPlayback'
        | 'reconnectPlayer',
        Mock
      >
    >;
  const current: PlayerMock = {};
  return { current };
});
const api = vi.hoisted(() => ({
  getQueue: vi.fn(),
  getDevices: vi.fn()
}));
const palette = vi.hoisted(() => ({ extractArtColours: vi.fn() }));
const airplay = vi.hoisted(() => ({
  listAudioOutputs: vi.fn(),
  watchAudioOutputs: vi.fn(),
  routeAudio: vi.fn(),
  getChosenSpeakers: vi.fn(),
  setChosenSpeakers: vi.fn(),
  setSpeakerVolume: vi.fn()
}));
const lyrics = vi.hoisted(() => ({ kioskLyrics: vi.fn() }));
const sonos = vi.hoisted(() => {
  const current: Record<string, unknown> = {};
  return { current };
});

// What countdown-server has near the kiosk; null (bike share off) unless a test says otherwise.
const nearbyBikes = vi.hoisted(() => ({ current: null as StoredBikes | null }));
vi.mock('../bikes/useBikes', () => ({ useBikes: () => nearbyBikes.current }));

const clipInbox = vi.hoisted(() => ({ available: false, unread: 0, paused: false }));
vi.mock('../hooks/useClipInbox', () => ({
  useClipInbox: (_enabled: boolean, _open: boolean, paused = false) => {
    clipInbox.paused = paused;
    return { ...clipInbox, clips: [], refresh: vi.fn(), markHeard: vi.fn(), remove: vi.fn() };
  }
}));
vi.mock('../utils/kioskCamera', async importOriginal => ({
  ...(await importOriginal<typeof import('../utils/kioskCamera')>()),
  hasCamera: vi.fn().mockResolvedValue(true)
}));
// The Messages tab has its own tests; here it only says it records (onSound) and is busy (onBusy), or fails to draw.
const messagesView = vi.hoisted(() => ({ fails: false }));
vi.mock('./MessagesView', () => ({
  default: ({
    hasCamera,
    onSound,
    onBusy
  }: {
    hasCamera: boolean;
    onSound: () => void;
    onBusy: (busy: boolean) => void;
  }) => {
    if (messagesView.fails) throw new Error('Messages broke');
    return (
      <div>
        <p>{hasCamera ? 'With camera' : 'No camera'}</p>
        <button type="button" onClick={onSound}>
          Fake record
        </button>
        <button type="button" onClick={() => onBusy(true)}>
          Fake busy
        </button>
      </div>
    );
  }
}));
// The wizard has its own tests; here it says what it was opened for, or fails to draw.
const personWizard = vi.hoisted(() => ({ fails: false }));
vi.mock('./setup/PersonWizard', () => ({
  default: ({
    task,
    onDone,
    onClose
  }: {
    task: { kind: string; person?: { spotifyId: string } };
    onDone: () => void;
    onClose: () => void;
  }) => {
    if (personWizard.fails) throw new Error('The wizard broke');
    return (
      <div role="dialog" aria-label="Wizard" data-kind={task.kind} data-person={task.person?.spotifyId}>
        <button type="button" onClick={onDone}>
          Fake done
        </button>
        <button type="button" onClick={onClose}>
          Fake cancel
        </button>
      </div>
    );
  }
}));
vi.mock('../hooks/useSpotifyPlayer', () => ({ useSpotifyPlayer: () => player.current }));
// Counts the times the whole page draws: it asks once each time.
const pageDraws = vi.hoisted(() => ({ count: 0 }));
vi.mock('../hooks/useOnlineStatus', async importOriginal => {
  const online = await importOriginal<typeof import('../hooks/useOnlineStatus')>();
  return {
    ...online,
    useIsOffline: (error: string | null | undefined) => {
      pageDraws.count += 1;
      return online.useIsOffline(error);
    }
  };
});
vi.mock('../spotify/api', () => api);
const people = vi.hoisted(() => ({
  peopleOnKiosk: vi.fn((): unknown[] => []),
  switchPerson: vi.fn(),
  reloadSettings: vi.fn(),
  readBluetoothReport: vi.fn()
}));
vi.mock('../spotify/settings', async importOriginal => ({
  ...(await importOriginal<typeof import('../spotify/settings')>()),
  reloadSettings: people.reloadSettings
}));
vi.mock('../utils/bluetoothMonitor', () => ({
  readBluetoothReport: people.readBluetoothReport,
  pairPhone: () => Promise.resolve(),
  watchPresence: () => Promise.resolve()
}));
vi.mock('../spotify/auth', () => ({
  signOut: vi.fn(),
  peopleOnKiosk: people.peopleOnKiosk,
  PEOPLE_LIMIT: 5,
  switchPerson: people.switchPerson,
  getActivePersonId: () => 'me'
}));
vi.mock('../utils/colorExtractor', () => palette);
// The kiosk's own lyrics service is not there in a test; without this its request would be a real one.
vi.mock('../lyrics/kiosk', () => lyrics);
// The kiosk's Bluetooth service is not there in a test.
vi.mock('../audio/bluetooth', () => ({
  listBluetoothSpeakers: vi.fn().mockResolvedValue([]),
  scanBluetoothSpeakers: vi.fn().mockResolvedValue([]),
  connectBluetoothSpeaker: vi.fn().mockResolvedValue(undefined),
  forgetBluetoothSpeaker: vi.fn().mockResolvedValue(undefined)
}));
vi.mock('../audio/airplay', () => airplay);
vi.mock('../hooks/useSonosPlayer', () => ({ useSonosPlayer: () => sonos.current }));
// The Pi's Sonos service is not there in a test.
vi.mock('../sonos/kiosk', async importOriginal => ({
  ...(await importOriginal<typeof import('../sonos/kiosk')>()),
  findSonosOnPi: vi.fn().mockResolvedValue({ groups: [], ms: 0 }),
  watchSonosOnPi: vi.fn(() => vi.fn())
}));

const track = {
  id: 'tr1',
  name: 'Now Song',
  duration_ms: 1000,
  artists: [{ name: 'Art' }],
  album: { images: [{ url: 'http://art/a.jpg' }] }
};
const playing = { is_playing: true, item: track, device: { name: 'Kitchen' } };
const queued = [{ id: 'q1', name: 'Queued One', artists: [{ name: 'Q' }], duration_ms: 1000 }];

function setSonos(overrides: Record<string, unknown> = {}) {
  sonos.current = {
    active: false,
    name: null,
    playback: null,
    position: createPositionStore(),
    next: [],
    error: null,
    togglePlay: vi.fn().mockResolvedValue(true),
    nextTrack: vi.fn().mockResolvedValue(true),
    previousTrack: vi.fn().mockResolvedValue(true),
    seek: vi.fn().mockResolvedValue(true),
    setVolume: vi.fn(),
    play: vi.fn().mockResolvedValue(true),
    refresh: vi.fn(),
    leave: vi.fn().mockResolvedValue(undefined),
    describeCurrentTrack: vi.fn(),
    setSlowPolling: vi.fn(),
    ...overrides
  };
}

function setPlayer(overrides: Record<string, unknown> = {}) {
  player.current = {
    playbackState: { is_playing: false, item: track, device: { name: 'Kitchen' } },
    position: createPositionStore(),
    isAuthenticated: true,
    isConnecting: false,
    // The kiosk's player is ready, and another device (Kitchen) plays.
    browserDeviceId: 'soloist-1',
    error: null,
    problem: typeof overrides['error'] === 'string' ? { message: overrides['error'], recovery: 'refresh' } : null,
    refreshPlayback: vi.fn().mockResolvedValue(undefined),
    describeCurrentTrack: vi.fn(),
    togglePlay: vi.fn(),
    nextTrack: vi.fn(),
    skipAhead: vi.fn().mockResolvedValue(true),
    previousTrack: vi.fn(),
    seek: vi.fn(),
    setVolume: vi.fn(),
    transferPlayback: vi.fn().mockResolvedValue(undefined),
    retryPlayback: vi.fn().mockResolvedValue(true),
    reconnectPlayer: vi.fn(),
    ...overrides
  };
}

const flush = () => act(async () => {});
/** Shows the Settings tab, whose header has the person switcher. */
const showSettingsTab = () => fireEvent.click(screen.getByRole('tab', { name: 'Settings' }));

beforeEach(() => {
  localStorage.clear();
  installCanvasStub();
  for (const mock of Object.values(api)) mock.mockReset();
  api.getQueue.mockResolvedValue({ queue: queued });
  api.getDevices.mockResolvedValue({ devices: [{ id: 'dev1', name: 'Soundbar' }] });
  palette.extractArtColours.mockReset();
  palette.extractArtColours.mockResolvedValue({
    dominant: [
      [200, 40, 60],
      [30, 90, 160]
    ]
  });
  lyrics.kioskLyrics.mockReset();
  // The lyrics are looked up as each song starts, and would otherwise stay cached for the tests after.
  clearLyricsCache();
  lyrics.kioskLyrics.mockResolvedValue({ kind: 'plain', lines: ['Placeholder lyric'], source: 'LRCLIB' });
  setPlayer();
  setSonos();
});
afterEach(() => {
  vi.useRealTimers();
  nearbyBikes.current = null;
});

/** Opens the About page of the open Settings. */
function openAbout() {
  fireEvent.click(within(screen.getByRole('navigation', { name: 'Settings' })).getByRole('button', { name: 'About' }));
}

describe('TabletView', () => {
  afterEach(() => {
    // A test that hit Spotify's quota must not stop the polling in the tests after it.
    resetSpotifyRateLimit();
    vi.unstubAllGlobals();
  });

  it('allows safe manual recovery at short cooldown expiry without waiting for caller backoff', async () => {
    vi.useFakeTimers();
    setPlayer({ problem: { message: 'Rate limited', recovery: 'wait' } });
    api.getQueue.mockRejectedValueOnce(new SpotifyApiError('Rate limited', 429, 1));
    renderOnSpotifyTab(<TabletView />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(screen.getByRole('button', { name: 'Waiting to retry...' })).toBeDisabled();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
    expect(api.getQueue).toHaveBeenCalledOnce();
    expect(screen.getByRole('button', { name: 'Retry queue' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Refresh playback' })).toBeEnabled();
    expect(player.current.nextTrack).not.toHaveBeenCalled();
    expect(player.current.retryPlayback).not.toHaveBeenCalled();
  });

  it('shares waiting state across playback and a cached queue, then enables explicit commands after expiry', async () => {
    vi.useFakeTimers();
    setPlayer({ playbackState: playing });
    api.getQueue.mockResolvedValue({ queue: queued });
    renderOnSpotifyTab(<TabletView />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    const upcoming = screen.getByRole('region', { name: 'Upcoming tracks' });
    act(() => recordSpotifyRetryAfter(new SpotifyApiError('Device discovery rate limited', 429, 30)));
    fireEvent.click(screen.getByRole('button', { name: 'Problems' }));
    const problems = screen.getByRole('dialog', { name: 'Problems' });
    expect(within(problems).getByText('Waiting for Spotify')).toBeInTheDocument();
    fireEvent.click(within(problems).getByRole('button', { name: 'Close' }));
    expect(within(upcoming).getByText('Showing the last known queue.')).toBeInTheDocument();
    expect(within(upcoming).getByText('Queued One')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Next track' }));
    expect(player.current.nextTrack).not.toHaveBeenCalled();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(29_999);
    });
    expect(api.getQueue).toHaveBeenCalledOnce();
    expect(screen.getByRole('button', { name: 'Next track' })).toBeDisabled();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(api.getQueue).toHaveBeenCalledTimes(2);
    expect(screen.getByRole('button', { name: 'Next track' })).toBeEnabled();
    expect(player.current.nextTrack).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Next track' }));
    expect(player.current.nextTrack).toHaveBeenCalledOnce();
  });

  it('opens the panel beside the artwork on the lyrics, looked up as the song starts, and fades to the queue on Queue', async () => {
    renderOnSpotifyTab(<TabletView />);
    await flush();
    const panels = document.querySelector('.side-panel');
    expect(panels).toHaveAttribute('data-showing', 'lyrics');
    expect(screen.getByRole('button', { name: 'Lyrics' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('region', { name: 'Lyrics' })).toHaveTextContent('Placeholder lyric');
    // The queue behind the fade cannot be tapped.
    expect(screen.getByRole('region', { name: 'Upcoming tracks' })).toHaveAttribute('inert');
    expect(screen.getByAltText('Now Song album artwork')).toBeInTheDocument();
    // Looked up once, though both the panel and the screen around it want the lyrics.
    expect(lyrics.kioskLyrics).toHaveBeenCalledExactlyOnceWith(
      { title: 'Now Song', artist: 'Art', durationMs: 1000 },
      expect.any(AbortSignal)
    );

    fireEvent.click(screen.getByRole('button', { name: 'Queue' }));
    expect(panels).toHaveAttribute('data-showing', 'queue');
    expect(screen.getByRole('region', { name: 'Upcoming tracks' })).not.toHaveAttribute('inert');
    // Going to another tab and back keeps the queue.
    fireEvent.click(screen.getByRole('tab', { name: 'Dashboard' }));
    fireEvent.click(screen.getByRole('tab', { name: 'Spotify' }));
    expect(panels).toHaveAttribute('data-showing', 'queue');
  });

  it('shows the speakers in the panel from the Speakers button beside it, and the queue again from Queue', async () => {
    renderOnSpotifyTab(<TabletView />);
    await flush();
    const nav = screen.getByRole('navigation', { name: 'Beside the artwork' });
    fireEvent.click(within(nav).getByRole('button', { name: 'Speakers' }));
    await flush();
    expect(document.querySelector('.side-panel')).toHaveAttribute('data-showing', 'speakers');
    expect(screen.getByRole('checkbox', { name: 'Soundbar' })).toBeInTheDocument();
    expect(player.current.transferPlayback).not.toHaveBeenCalled();
    fireEvent.click(within(nav).getByRole('button', { name: 'Queue' }));
    expect(document.querySelector('.side-panel')).toHaveAttribute('data-showing', 'queue');
  });

  it('shows the queue, with its retry, when the song has no lyrics and the queue could not be read', async () => {
    lyrics.kioskLyrics.mockResolvedValue(null);
    api.getQueue.mockRejectedValue(new Error('Queue down'));
    renderOnSpotifyTab(<TabletView />);
    await flush();
    expect(document.querySelector('.side-panel')).toHaveAttribute('data-showing', 'queue');
    expect(screen.getByRole('button', { name: 'Retry queue' })).toBeInTheDocument();
  });

  it('shows the queue when the song has no lyrics', async () => {
    lyrics.kioskLyrics.mockResolvedValue(null);
    renderOnSpotifyTab(<TabletView />);
    await flush();
    expect(document.querySelector('.side-panel')).toHaveAttribute('data-showing', 'queue');
    expect(screen.getByRole('button', { name: 'Queue' })).toHaveAttribute('aria-pressed', 'true');
  });

  it('says so, and stops reading the queue, when Spotify says the quota is used up', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(Response.json({ error: { reason: 'QUOTA_EXCEEDED' } }, { status: 429 }))
    );
    renderOnSpotifyTab(<TabletView />);
    await flush();
    const reads = api.getQueue.mock.calls.length;
    await act(() => fetchSpotify('https://api.spotify.com/v1/me/player', {}));
    // Nothing fixes it, so it is only under the warning.
    fireEvent.click(screen.getByRole('button', { name: 'Problems' }));
    expect(
      within(screen.getByRole('dialog', { name: 'Problems' })).getByText('Spotify quota used up')
    ).toBeInTheDocument();
    expect(api.getQueue.mock.calls).toHaveLength(reads);
  });

  describe('switching person from the banner', () => {
    const face = (spotifyId: string, active: boolean) => ({
      spotifyId,
      name: spotifyId,
      imageUrl: '',
      phoneAddress: `phone-${spotifyId}`,
      active
    });
    beforeEach(() => {
      people.peopleOnKiosk.mockReturnValue([face('max', true), face('anna', false)]);
      people.readBluetoothReport.mockResolvedValue({ phones: [{ address: 'phone-anna', name: '', isHere: true }] });
    });
    afterEach(() => {
      people.peopleOnKiosk.mockReturnValue([]);
      vi.clearAllMocks();
    });

    const switchToAnna = async () => {
      renderOnSpotifyTab(<TabletView />);
      await flush();
      // The Spotify tab floats the Dashboard's bar, which has no switcher; the Settings tab's header does.
      showSettingsTab();
      fireEvent.click(screen.getByRole('button', { name: 'max: switch person' }));
      await flush();
      fireEvent.click(screen.getByRole('button', { name: 'anna' }));
      await flush();
    };

    it('pauses this tablet’s own music first, then switches and reloads', async () => {
      setPlayer({
        isPlayerActive: true,
        playbackState: { is_playing: true, item: track, device: { name: 'Kitchen' } },
        togglePlay: vi.fn().mockResolvedValue(true)
      });
      await switchToAnna();
      expect(player.current.togglePlay).toHaveBeenCalledTimes(1);
      expect(people.switchPerson).toHaveBeenCalledWith('anna');
      expect(people.reloadSettings).toHaveBeenCalled();
    });

    it('pauses the kiosk’s Sonos when that is what plays', async () => {
      setSonos({
        active: true,
        name: 'Kitchen',
        playback: { is_playing: true, progress_ms: 0, item: track, device: { id: 'sonos:p1', name: 'Kitchen' } }
      });
      await switchToAnna();
      expect(sonos.current['togglePlay']).toHaveBeenCalledTimes(1);
      expect(people.switchPerson).toHaveBeenCalledWith('anna');
    });

    it('leaves music playing elsewhere alone', async () => {
      setPlayer({
        isPlayerActive: false,
        playbackState: { is_playing: true, item: track, device: { name: 'Kitchen' } }
      });
      await switchToAnna();
      expect(player.current.togglePlay).not.toHaveBeenCalled();
      expect(people.switchPerson).toHaveBeenCalledWith('anna');
    });
  });

  it('has a Messages tab, with a badge, once the server has clips for the kiosk; recording pauses the music', async () => {
    clipInbox.available = true;
    clipInbox.unread = 3;
    localStorage.setItem('maxmix.kiosk', 'true');
    const togglePlay = vi.fn().mockResolvedValue(true);
    setPlayer({
      isPlayerActive: true,
      togglePlay,
      playbackState: { is_playing: true, item: track, device: { name: 'Kitchen' } }
    });
    try {
      renderOnSpotifyTab(<TabletView />);
      await flush();
      const tab = screen.getByRole('tab', { name: /Messages/ });
      expect(within(tab).getByLabelText('3 new messages')).toBeInTheDocument();
      fireEvent.click(tab);
      await flush();
      expect(screen.getByText('With camera')).toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: 'Fake busy' }));
      fireEvent.click(screen.getByRole('button', { name: 'Fake record' }));
      expect(togglePlay).toHaveBeenCalledOnce();
      clipInbox.available = false;
      fireEvent.click(screen.getByRole('tab', { name: 'Settings' }));
      await flush();
      expect(screen.queryByRole('tab', { name: /Messages/ })).not.toBeInTheDocument();
    } finally {
      clipInbox.available = false;
      clipInbox.unread = 0;
      localStorage.removeItem('maxmix.kiosk');
    }
  });

  it('keeps a tab that fails to draw to itself: it says so, and the other tabs work on', async () => {
    clipInbox.available = true;
    localStorage.setItem('maxmix.kiosk', 'true');
    messagesView.fails = true;
    // React reports the error it caught; the boundary logs it, which is checked in its own tests.
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      render(<TabletView />);
      await flush();
      fireEvent.click(screen.getByRole('tab', { name: /Messages/ }));
      await flush();
      const messages = screen.getByRole('tabpanel', { name: 'Messages' });
      expect(within(messages).getByRole('alert')).toHaveTextContent('Something went wrong here.');
      // The tab bar is outside what failed, so the way out is still there.
      fireEvent.click(screen.getByRole('tab', { name: 'Settings' }));
      expect(screen.getByRole('tab', { name: 'Settings' })).toHaveAttribute('aria-selected', 'true');
      expect(within(screen.getByRole('tabpanel', { name: 'Settings' })).queryByRole('alert')).not.toBeInTheDocument();
      // Fixed and opened again, the tab draws afresh.
      messagesView.fails = false;
      fireEvent.click(screen.getByRole('tab', { name: /Messages/ }));
      await flush();
      expect(screen.getByText('With camera')).toBeInTheDocument();
    } finally {
      consoleError.mockRestore();
      messagesView.fails = false;
      clipInbox.available = false;
      localStorage.removeItem('maxmix.kiosk');
    }
  });

  it('shows the Spotify and Settings tabs on the Dashboard’s photo', async () => {
    render(<TabletView />);
    await flush();
    // The Dashboard has the photo too, so only the tab's own panel is looked at.
    fireEvent.click(screen.getByRole('tab', { name: 'Spotify' }));
    const spotify = screen.getByRole('tabpanel', { name: 'Spotify' });
    expect(spotify).toHaveClass('on-photo');
    expect(spotify.querySelector('.dashboard-backdrop-photo')).not.toBeNull();
    expect(within(spotify).getByRole('slider', { name: 'Playback position' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('tab', { name: 'Settings' }));
    const settings = screen.getByRole('tabpanel', { name: 'Settings' });
    expect(settings).toHaveClass('on-photo');
    expect(settings.querySelector('.dashboard-backdrop-photo')).not.toBeNull();
    // The photo shows on the tab in view only.
    expect(spotify.querySelector('.dashboard-backdrop')).toBeNull();
  });

  it('offers search on the Spotify tab only', async () => {
    render(<TabletView />);
    await flush();
    /** The search button in the bar of the tab named `name`, once that tab shows. */
    const search = (name: string) => {
      fireEvent.click(screen.getByRole('tab', { name }));
      return within(screen.getByRole('tabpanel', { name })).queryByRole('button', { name: 'Choose music' });
    };
    expect(search('Spotify')).not.toBeNull();
    expect(search('Dashboard')).toBeNull();
    expect(search('Settings')).toBeNull();
  });

  it('draws only the tab bar of the tab that shows, the hidden Dashboard’s too', async () => {
    render(<TabletView />);
    await flush();
    const bars = () => document.querySelectorAll('.dashboard-bar').length;
    expect(bars()).toBe(1);
    fireEvent.click(screen.getByRole('tab', { name: 'Spotify' }));
    expect(bars()).toBe(1);
    fireEvent.click(screen.getByRole('tab', { name: 'Settings' }));
    expect(bars()).toBe(1);
    expect(within(screen.getByRole('tabpanel', { name: 'Settings' })).getByRole('banner')).toBeInTheDocument();
  });

  it('shows the clock in 24-hour time', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 0, 1, 16, 46));
    render(<TabletView />);
    expect(document.querySelector('.dashboard-clock')).toHaveTextContent(/^\s*16:46\s*$/);
    expect(document.querySelector('.dashboard-clock')).not.toHaveTextContent(/AM|PM/i);
  });

  it('moves the song along as its position moves, without drawing the whole page again', async () => {
    const position = createPositionStore();
    const song = { ...track, duration_ms: 200_000 };
    setPlayer({ playbackState: { ...playing, item: song, progress_ms: 5000 }, position });
    act(() => position.set(5000));
    renderOnSpotifyTab(<TabletView />);
    await flush();
    const nowPlaying = screen.getByRole('region', { name: 'Now playing' });
    expect(within(nowPlaying).getByText('0:05')).toBeInTheDocument();
    const draws = pageDraws.count;
    act(() => position.set(65_000));
    expect(within(nowPlaying).getByText('1:05')).toBeInTheDocument();
    expect(pageDraws.count).toBe(draws);
  });

  it('shows the playing device and loads the queue', async () => {
    renderOnSpotifyTab(<TabletView />);
    await flush();
    expect(screen.getAllByText('Kitchen').length).toBeGreaterThan(0);
    expect(screen.getByRole('heading', { name: 'Queued One' })).toBeInTheDocument();
    expect(api.getQueue).toHaveBeenCalled();
  });

  it('reads no queue until the kiosk player is ready, then reads it once', async () => {
    setPlayer({ isConnecting: true, browserDeviceId: null, playbackState: null });
    const { rerender } = renderOnSpotifyTab(<TabletView />);
    await flush();
    expect(api.getQueue).not.toHaveBeenCalled();

    setPlayer({ playbackState: playing });
    rerender(<TabletView />);
    await flush();
    expect(api.getQueue).toHaveBeenCalledOnce();
    expect(screen.getByRole('heading', { name: 'Queued One' })).toBeInTheDocument();
  });

  it('plays a tapped queue song by skipping past the ones before it, once at a time', async () => {
    let finish = () => {};
    api.getQueue.mockResolvedValue({
      queue: [...queued, { id: 'q2', name: 'Queued Two', artists: [{ name: 'Q' }], duration_ms: 1000 }]
    });
    setPlayer({
      skipAhead: vi.fn(
        () =>
          new Promise<boolean>(resolve => {
            finish = () => resolve(true);
          })
      )
    });
    renderOnSpotifyTab(<TabletView />);
    await flush();
    const second = screen.getByRole('button', { name: 'Play Queued Two by Q' });
    fireEvent.click(second);
    expect(player.current.skipAhead).toHaveBeenCalledExactlyOnceWith(2);
    // While the jump runs, the rows cannot be tapped again.
    expect(second).toBeDisabled();
    act(() => {
      finish();
    });
    await flush();
    expect(second).toBeEnabled();
  });

  it('prompts to sign in and does not poll the queue when unauthenticated', async () => {
    setPlayer({ isAuthenticated: false, playbackState: null });
    renderOnSpotifyTab(<TabletView />);
    await flush();
    const panel = screen.getByRole('region', { name: 'Now playing' });
    expect(within(panel).getByRole('heading', { name: 'Bring your music to the tablet' })).toBeInTheDocument();
    expect(api.getQueue).not.toHaveBeenCalled();
    expect(screen.queryByRole('slider', { name: 'Playback position' })).not.toBeInTheDocument();
    expect(within(panel).queryByRole('button', { name: 'Connection settings' })).not.toBeInTheDocument();
  });

  it('changes and remembers the colour picked in the settings', async () => {
    setPlayer({ isAuthenticated: false, playbackState: null });
    const { container } = renderOnSpotifyTab(<TabletView />);
    await flush();
    const room = defined(container.querySelector('.tablet-container'));
    expect(room).toHaveAttribute('data-colour', 'forest');
    showSettingsTab();
    fireEvent.click(
      within(screen.getByRole('navigation', { name: 'Settings' })).getByRole('button', { name: 'Appearance' })
    );
    fireEvent.click(screen.getByRole('button', { name: 'Navy' }));
    expect(room).toHaveAttribute('data-colour', 'navy');
    expect(screen.getByRole('button', { name: 'Navy' })).toHaveAttribute('aria-pressed', 'true');
    expect(localStorage.getItem('maxmix.themeColour')).toBe('navy');
    localStorage.removeItem('maxmix.themeColour');
  });

  it("reads the cover's colours only while Dynamic is on", async () => {
    localStorage.setItem('maxmix.dynamicColour', 'off');
    setPlayer({ playbackState: playing });
    renderOnSpotifyTab(<TabletView />);
    await flush();
    expect(palette.extractArtColours).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('tab', { name: 'Settings' }));
    fireEvent.click(
      within(screen.getByRole('navigation', { name: 'Settings' })).getByRole('button', { name: 'Appearance' })
    );
    fireEvent.click(screen.getByRole('switch', { name: 'Dynamic' }));
    await flush();
    expect(palette.extractArtColours).toHaveBeenCalledExactlyOnceWith('http://art/a.jpg');
  });

  it('has Dynamic on over the picked colour, and turns it off and on again', async () => {
    setPlayer({ isAuthenticated: false, playbackState: null });
    const { container } = renderOnSpotifyTab(<TabletView />);
    await flush();
    const room = defined(container.querySelector('.tablet-container'));
    fireEvent.click(screen.getByRole('tab', { name: 'Settings' }));
    fireEvent.click(
      within(screen.getByRole('navigation', { name: 'Settings' })).getByRole('button', { name: 'Appearance' })
    );
    fireEvent.click(screen.getByRole('button', { name: 'Navy' }));
    const dynamic = screen.getByRole('switch', { name: 'Dynamic' });
    expect(room).toHaveAttribute('data-dynamic');
    expect(room).toHaveAttribute('data-colour', 'navy');
    // Nothing plays, so Dynamic shows the picked colour.
    expect(room).toHaveStyle({ '--dynamic-accent': '#5b8def' });

    fireEvent.click(dynamic);
    expect(room).not.toHaveAttribute('data-dynamic');
    expect(localStorage.getItem('maxmix.dynamicColour')).toBe('off');

    fireEvent.click(dynamic);
    expect(room).toHaveAttribute('data-dynamic');
    expect(localStorage.getItem('maxmix.dynamicColour')).toBeNull();
    localStorage.removeItem('maxmix.themeColour');
  });

  it('keeps the colour picked on the tablet while nobody owns the kiosk', async () => {
    localStorage.setItem('maxmix.themeColour', 'teal');
    const load = vi.spyOn(deviceConfig, 'loadDeviceConfig').mockResolvedValue(null);
    const { container } = renderOnSpotifyTab(<TabletView />);
    await flush();
    expect(load).toHaveBeenCalled();
    expect(defined(container.querySelector('.tablet-container'))).toHaveAttribute('data-colour', 'teal');
    vi.restoreAllMocks();
  });

  describe("once someone owns the kiosk, countdown-server's config", () => {
    const OWNED = { ...fixture.config, style: { skin: 'day', colour: 'teal', dynamic: false } } as TouchscreenConfig;

    function openAppearance() {
      fireEvent.click(screen.getByRole('tab', { name: 'Settings' }));
      fireEvent.click(
        within(screen.getByRole('navigation', { name: 'Settings' })).getByRole('button', { name: 'Appearance' })
      );
    }

    it('sets the colour, and a change saves there and says so, keeping its skin as it is', async () => {
      vi.spyOn(deviceConfig, 'loadDeviceConfig').mockResolvedValue(OWNED);
      const save = vi
        .spyOn(deviceConfig, 'saveConfigSection')
        .mockImplementation((section, value) => Promise.resolve({ saved: { ...OWNED, [section]: value } }));
      const { container } = renderOnSpotifyTab(<TabletView />);
      await flush();
      const room = defined(container.querySelector('.tablet-container'));
      expect(room).toHaveAttribute('data-colour', 'teal');
      expect(localStorage.getItem('maxmix.themeColour')).toBe('teal');

      vi.useFakeTimers();
      openAppearance();
      fireEvent.click(screen.getByRole('button', { name: 'Navy' }));
      expect(room).toHaveAttribute('data-colour', 'navy');
      await act(() => vi.advanceTimersByTimeAsync(500));
      expect(save).toHaveBeenCalledTimes(1);
      expect(save.mock.calls[0]).toEqual(['style', { skin: 'day', colour: 'navy', dynamic: false }]);
      expect(screen.getByText('Saved')).toBeInTheDocument();
      vi.restoreAllMocks();
    });

    it('takes Dynamic from the config, and turning it on saves it there', async () => {
      vi.spyOn(deviceConfig, 'loadDeviceConfig').mockResolvedValue(OWNED);
      const save = vi
        .spyOn(deviceConfig, 'saveConfigSection')
        .mockImplementation((section, value) => Promise.resolve({ saved: { ...OWNED, [section]: value } }));
      const { container } = renderOnSpotifyTab(<TabletView />);
      await flush();
      const room = defined(container.querySelector('.tablet-container'));
      expect(room).not.toHaveAttribute('data-dynamic');

      vi.useFakeTimers();
      openAppearance();
      fireEvent.click(screen.getByRole('switch', { name: 'Dynamic' }));
      await act(() => vi.advanceTimersByTimeAsync(500));
      expect(save.mock.calls[0]).toEqual(['style', { skin: 'day', colour: 'teal', dynamic: true }]);
      expect(room).toHaveAttribute('data-dynamic');
      expect(localStorage.getItem('maxmix.dynamicColour')).toBeNull();
      vi.restoreAllMocks();
      localStorage.clear();
    });

    describe('saying the old Dynamic colour', () => {
      const OLD_DYNAMIC = { ...OWNED, style: { skin: 'day', colour: 'dynamic', dynamic: false } } as TouchscreenConfig;

      async function renderOwned() {
        vi.spyOn(deviceConfig, 'loadDeviceConfig').mockResolvedValue(OLD_DYNAMIC);
        const save = vi
          .spyOn(deviceConfig, 'saveConfigSection')
          .mockImplementation((section, value) => Promise.resolve({ saved: { ...OLD_DYNAMIC, [section]: value } }));
        const { container } = renderOnSpotifyTab(<TabletView />);
        await flush();
        return { room: defined(container.querySelector('.tablet-container')), save };
      }

      it('shows Forest with Dynamic on, and a colour picked keeps Dynamic on', async () => {
        const { room, save } = await renderOwned();
        expect(room).toHaveAttribute('data-colour', 'forest');
        expect(room).toHaveAttribute('data-dynamic');
        expect(localStorage.getItem('maxmix.dynamicColour')).toBeNull();

        vi.useFakeTimers();
        openAppearance();
        fireEvent.click(screen.getByRole('button', { name: 'Navy' }));
        await act(() => vi.advanceTimersByTimeAsync(500));
        expect(save.mock.calls[0]).toEqual(['style', { skin: 'day', colour: 'navy', dynamic: true }]);
        expect(room).toHaveAttribute('data-colour', 'navy');
        expect(room).toHaveAttribute('data-dynamic');
        vi.restoreAllMocks();
        localStorage.clear();
      });

      it('turned off, saves the default colour there', async () => {
        const { room, save } = await renderOwned();
        vi.useFakeTimers();
        openAppearance();
        fireEvent.click(screen.getByRole('switch', { name: 'Dynamic' }));
        await act(() => vi.advanceTimersByTimeAsync(500));
        expect(save.mock.calls[0]).toEqual(['style', { skin: 'day', colour: 'forest', dynamic: false }]);
        expect(room).not.toHaveAttribute('data-dynamic');
        vi.restoreAllMocks();
        localStorage.clear();
      });
    });

    it("takes the lyrics' look, keeps it on the tablet for a start without the server, and saves a change there", async () => {
      const lyricsLook = { size: 'large', align: 'center' } as const;
      vi.spyOn(deviceConfig, 'loadDeviceConfig').mockResolvedValue({ ...OWNED, lyrics: lyricsLook });
      const save = vi
        .spyOn(deviceConfig, 'saveConfigSection')
        .mockImplementation((section, value) =>
          Promise.resolve({ saved: { ...OWNED, lyrics: lyricsLook, [section]: value } })
        );
      renderOnSpotifyTab(<TabletView />);
      await flush();
      expect(getLyricsStyle()).toEqual(lyricsLook);

      vi.useFakeTimers();
      openAppearance();
      expect(screen.getByRole('button', { name: 'Large' })).toHaveAttribute('aria-pressed', 'true');
      expect(screen.getByRole('button', { name: 'Centre' })).toHaveAttribute('aria-pressed', 'true');
      fireEvent.click(screen.getByRole('button', { name: 'Right' }));
      await act(() => vi.advanceTimersByTimeAsync(500));
      expect(save.mock.calls[0]).toEqual(['lyrics', { size: 'large', align: 'right' }]);
      expect(getLyricsStyle()).toEqual({ size: 'large', align: 'right' });
      vi.restoreAllMocks();
      act(() => setLyricsStyle(DEFAULT_LYRICS_STYLE));
    });

    it('writes the tab bar clock in the time format it says', async () => {
      vi.useFakeTimers({ now: new Date(2026, 0, 1, 16, 46) });
      vi.spyOn(deviceConfig, 'loadDeviceConfig').mockResolvedValue({ ...OWNED, clock_format: '12h' });
      render(<TabletView />);
      await act(() => vi.advanceTimersByTimeAsync(0));
      expect(document.querySelector('.dashboard-clock')).toHaveTextContent(/^\s*4:46\sPM\s*$/i);
      vi.restoreAllMocks();
    });

    it('puts a change back when it does not save', async () => {
      vi.spyOn(deviceConfig, 'loadDeviceConfig').mockResolvedValue(OWNED);
      vi.spyOn(deviceConfig, 'saveConfigSection').mockResolvedValue({ error: 'failed' });
      const { container } = renderOnSpotifyTab(<TabletView />);
      await flush();
      vi.useFakeTimers();
      openAppearance();
      fireEvent.click(screen.getByRole('button', { name: 'Navy' }));
      await act(() => vi.advanceTimersByTimeAsync(500));
      expect(screen.getByText('Not saved')).toBeInTheDocument();
      expect(defined(container.querySelector('.tablet-container'))).toHaveAttribute('data-colour', 'teal');
      vi.restoreAllMocks();
    });
  });

  it('does not show confirmed playback indicators or fabricated times without a track', async () => {
    setPlayer({ playbackState: { device: { name: 'Kitchen' } } });
    renderOnSpotifyTab(<TabletView />);
    await flush();
    const panel = screen.getByRole('region', { name: 'Now playing' });
    expect(within(panel).getAllByText('--:--')).toHaveLength(2);
    expect(within(panel).queryByText('3:00')).not.toBeInTheDocument();
  });

  it('offers a speaker chooser without transferring playback when no device is active', async () => {
    setPlayer({ playbackState: null });
    renderOnSpotifyTab(<TabletView />);
    await flush();
    expect(screen.queryByRole('region', { name: 'Track information' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /^Speakers:/ }));
    await flush();
    expect(document.querySelector('.side-panel')).toHaveAttribute('data-showing', 'speakers');
    expect(player.current.transferPlayback).not.toHaveBeenCalled();
    expect(player.current.togglePlay).not.toHaveBeenCalled();
  });

  it('keeps explicit Play available for a ready browser device without an active track', async () => {
    setPlayer({ playbackState: null, browserDeviceId: 'this-browser' });
    renderOnSpotifyTab(<TabletView />);
    await flush();
    expect(screen.getByRole('button', { name: 'Play' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Next track' })).toBeDisabled();
    expect(player.current.transferPlayback).not.toHaveBeenCalled();
  });

  it('marks offline playback distinctly and disables live controls', async () => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    renderOnSpotifyTab(<TabletView />);
    await flush();
    fireEvent.click(screen.getByRole('button', { name: 'Problems' }));
    expect(
      within(screen.getByRole('dialog', { name: 'Problems' })).getByText('No internet connection')
    ).toBeInTheDocument();
    fireEvent.click(within(screen.getByRole('dialog', { name: 'Problems' })).getByRole('button', { name: 'Close' }));
    expect(screen.getByRole('button', { name: 'Play' })).toBeDisabled();
  });

  it.each([
    ['refresh', 'Refresh playback', 'retryPlayback'],
    ['reconnect', 'Reconnect player', 'reconnectPlayer']
  ] as const)('wires %s recovery without reissuing transport commands', async (recovery, label, method) => {
    setPlayer({ error: 'Playback failed', problem: { message: 'Playback failed', recovery } });
    renderOnSpotifyTab(<TabletView />);
    await flush();
    fireEvent.click(screen.getByRole('button', { name: label }));
    await flush();
    expect(player.current[method]).toHaveBeenCalledOnce();
    expect(player.current.nextTrack).not.toHaveBeenCalled();
    expect(player.current.togglePlay).not.toHaveBeenCalled();
    expect(player.current.transferPlayback).not.toHaveBeenCalled();
  });

  it('says what the kiosk player lacks while it is not ready, before a Web API wait, and keeps the controls off', async () => {
    act(() => recordSpotifyRetryAfter(new SpotifyApiError('Rate limited', 429, 30)));
    setPlayer({
      browserDeviceId: null,
      problem: { message: 'Pick it', recovery: 'pick-on-phone', device: 'The Max Mix 1' },
      error: 'Pick it'
    });
    renderOnSpotifyTab(<TabletView />);
    await flush();
    const nowPlaying = screen.getByRole('region', { name: 'Now playing' });
    expect(within(nowPlaying).getByRole('alert')).toHaveTextContent('Pick The Max Mix 1 in Spotify on your phone');
    expect(screen.getByRole('button', { name: 'Play' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Next track' })).toBeDisabled();
    expect(api.getQueue).not.toHaveBeenCalled();
  });

  describe("the player's Soloist key needed", () => {
    const soloistKey = { message: 'No Soloist key', recovery: 'soloist-key' };
    afterEach(() => {
      people.peopleOnKiosk.mockReturnValue([]);
    });

    it('signs whoever plays in again in the wizard, which shows the code for the key, and Done reloads', async () => {
      people.peopleOnKiosk.mockReturnValue([
        { spotifyId: 'anna', name: 'Anna', imageUrl: '', phoneAddress: '', active: false },
        { spotifyId: 'max', name: 'Max', imageUrl: '', phoneAddress: '', active: true }
      ]);
      setPlayer({ problem: soloistKey });
      renderOnSpotifyTab(<TabletView />);
      await flush();
      const nowPlaying = screen.getByRole('region', { name: 'Now playing' });
      expect(within(nowPlaying).getByRole('alert')).toHaveTextContent('Soloist key needed');
      fireEvent.click(within(nowPlaying).getByRole('button', { name: 'Add key' }));
      const wizard = screen.getByRole('dialog', { name: 'Wizard' });
      expect(wizard).toHaveAttribute('data-kind', 'sign-in');
      expect(wizard).toHaveAttribute('data-person', 'max');
      fireEvent.click(within(wizard).getByRole('button', { name: 'Fake done' }));
      expect(people.reloadSettings).toHaveBeenCalledOnce();
    });

    it('adds someone when nobody plays, and Cancel just closes it', async () => {
      setPlayer({ problem: soloistKey });
      renderOnSpotifyTab(<TabletView />);
      await flush();
      fireEvent.click(screen.getByRole('button', { name: 'Add key' }));
      const wizard = screen.getByRole('dialog', { name: 'Wizard' });
      expect(wizard).toHaveAttribute('data-kind', 'add');
      fireEvent.click(within(wizard).getByRole('button', { name: 'Fake cancel' }));
      expect(screen.queryByRole('dialog', { name: 'Wizard' })).not.toBeInTheDocument();
      expect(people.reloadSettings).not.toHaveBeenCalled();
    });
  });

  it('closes a sheet that failed to draw with its error, so it does not come back by itself', async () => {
    personWizard.fails = true;
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      setPlayer({ problem: { message: 'No Soloist key', recovery: 'soloist-key' } });
      renderOnSpotifyTab(<TabletView />);
      await flush();
      fireEvent.click(screen.getByRole('button', { name: 'Add key' }));
      const failed = screen.getByRole('dialog', { name: 'Something went wrong here.' });
      personWizard.fails = false;
      fireEvent.click(within(failed).getByRole('button', { name: 'Close' }));
      expect(screen.queryByRole('dialog', { name: 'Something went wrong here.' })).not.toBeInTheDocument();
      expect(screen.queryByRole('dialog', { name: 'Wizard' })).not.toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: 'Add key' }));
      expect(screen.getByRole('dialog', { name: 'Wizard' })).toBeInTheDocument();
    } finally {
      consoleError.mockRestore();
      personWizard.fails = false;
    }
  });

  it('keeps refresh busy and prevents duplicate requests', async () => {
    let finish = () => {};
    setPlayer({ error: 'Playback failed' });
    player.current.retryPlayback = vi.fn(
      () =>
        new Promise<boolean>(resolve => {
          finish = () => resolve(true);
        })
    );
    renderOnSpotifyTab(<TabletView />);
    await flush();
    fireEvent.click(screen.getByRole('button', { name: 'Refresh playback' }));
    const pending = screen.getByRole('button', { name: 'Checking...' });
    expect(pending).toBeDisabled();
    fireEvent.click(pending);
    expect(player.current.retryPlayback).toHaveBeenCalledOnce();
    act(() => {
      finish();
    });
    await flush();
    expect(screen.getByRole('button', { name: 'Refresh playback' })).toBeEnabled();
  });

  it('says a problem in the player, lists it under the warning, and keeps the exact error for the debug console', async () => {
    setPlayer({ error: 'Device offline' });
    renderOnSpotifyTab(<TabletView />);
    await flush();
    const nowPlaying = screen.getByRole('region', { name: 'Now playing' });
    expect(within(nowPlaying).getByRole('alert')).toHaveTextContent('Playback problem');
    expect(within(nowPlaying).getByRole('button', { name: 'Refresh playback' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Problems' }));
    const problems = screen.getByRole('dialog', { name: 'Problems' });
    expect(within(problems).getByText('Playback problem')).toBeInTheDocument();
    expect(within(problems).getByRole('button', { name: 'Refresh playback' })).toBeInTheDocument();
    fireEvent.click(within(problems).getByRole('button', { name: 'Details' }));
    const panel = screen.getByRole('dialog', { name: 'Debug console' });
    expect(within(panel).getAllByText('Device offline').length).toBeGreaterThan(0);
    fireEvent.click(within(panel).getByRole('button', { name: 'Close debug console' }));
    expect(screen.queryByRole('dialog', { name: 'Debug console' })).not.toBeInTheDocument();
  });

  it.each(['Spotify', 'Dashboard', 'Settings'] as const)(
    'opens the debug console when the clock on the %s tab is held for two seconds, not on a tap',
    async tab => {
      vi.useFakeTimers();
      renderOnSpotifyTab(<TabletView />);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      fireEvent.click(screen.getByRole('tab', { name: tab }));
      const clock = defined(document.querySelector(`#app-tab-${tab.toLowerCase()} .dashboard-clock`));
      fireEvent.pointerDown(clock, { button: 0 });
      act(() => {
        vi.advanceTimersByTime(500);
      });
      fireEvent.pointerUp(clock);
      act(() => {
        vi.advanceTimersByTime(3000);
      });
      expect(screen.queryByRole('dialog', { name: 'Debug console' })).not.toBeInTheDocument();
      fireEvent.pointerDown(clock, { button: 0 });
      act(() => {
        vi.advanceTimersByTime(2000);
      });
      expect(screen.getByRole('dialog', { name: 'Debug console' })).toBeInTheDocument();
    }
  );

  it('shows why Spotify refused the queue, and logs it in the app’s own words, as the log leaves the tablet', async () => {
    clearDebugLog();
    api.getQueue.mockRejectedValue(new SpotifyApiError('Refused.', 403, 0, 0, 'Dancing Queen is not for you'));
    renderOnSpotifyTab(<TabletView />);
    expect(await screen.findByText('Refused. Spotify says: Dancing Queen is not for you')).toBeInTheDocument();
    const logged = getDebugEntries().filter(entry => entry.source === 'queue');
    expect(logged.map(entry => [entry.level, entry.message])).toEqual([['error', 'Refused.']]);
  });

  it('shares the status its debug console shows, for the health report, and never what plays', () => {
    const problem = 'Spotify isn’t answering';
    setPlayer({ playbackState: playing, isPlayerActive: false, error: problem });
    setSonos({ active: true, name: 'Living Room', playback: playing });
    const { unmount } = render(<TabletView />);
    const shared = getAppStatus();
    expect(shared).toEqual({
      spotify_signed_in: true,
      player_ready: true,
      player_active: false,
      active_device: 'Kitchen',
      playing: true,
      sonos_group: 'Living Room',
      screen: 'awake',
      problem
    });
    expect(JSON.stringify(shared)).not.toContain('Now Song');

    fireEvent.keyDown(window, { key: 'd', ctrlKey: true, shiftKey: true });
    const debug = within(screen.getByRole('dialog', { name: 'Debug console' }));
    fireEvent.click(debug.getByRole('button', { name: 'Status' }));
    const row = (label: string) => debug.getByText(label).nextSibling?.textContent;
    expect(row('Signed in')).toBe('Yes');
    expect(row('Kiosk player')).toBe('Ready (soloist-1)');
    expect(row('Kiosk player active')).toBe('No');
    expect(row('Active device')).toBe('Kitchen');
    expect(row('Sonos')).toBe('Following Living Room');
    expect(row('Current problem')).toBe(problem);

    unmount();
    expect(getAppStatus()).toBeNull();
  });

  it('shares a status with nothing playing, no player and nobody signed in', () => {
    setPlayer({ playbackState: null, isAuthenticated: false, browserDeviceId: null, isPlayerActive: false });
    render(<TabletView />);
    expect(getAppStatus()).toEqual({
      spotify_signed_in: false,
      player_ready: false,
      player_active: false,
      active_device: null,
      playing: false,
      sonos_group: null,
      screen: 'awake',
      problem: null
    });
  });

  it('toggles the debug console with Ctrl+Shift+D', async () => {
    renderOnSpotifyTab(<TabletView />);
    await flush();
    fireEvent.keyDown(window, { key: 'D', ctrlKey: true, shiftKey: true });
    expect(screen.getByRole('dialog', { name: 'Debug console' })).toBeInTheDocument();
    fireEvent.keyDown(window, { key: 'D', ctrlKey: true, shiftKey: true });
    expect(screen.queryByRole('dialog', { name: 'Debug console' })).not.toBeInTheDocument();
  });

  it('backs off and surfaces queue polling errors, then recovers', async () => {
    vi.useFakeTimers();
    const rateLimited = new SpotifyApiError('Slow down', 429, 30);
    api.getQueue.mockRejectedValueOnce(rateLimited).mockResolvedValue({ queue: queued });
    const { rerender } = renderOnSpotifyTab(<TabletView />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(screen.getByRole('alert')).toHaveTextContent('Slow down');
    expect(screen.getByRole('button', { name: 'Waiting to retry...' })).toBeDisabled();
    setPlayer({ queueVersion: 2 });
    rerender(<TabletView />);
    await flush();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(29_000);
    });
    expect(api.getQueue).toHaveBeenCalledTimes(1);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
    });
    expect(api.getQueue).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Queued One' })).toBeInTheDocument();
  });

  it('shows queue loading instead of an empty queue before a first result', () => {
    api.getQueue.mockReturnValue(new Promise(() => {}));
    renderOnSpotifyTab(<TabletView />);
    expect(screen.getByText('Loading queue...')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Search for music' })).not.toBeInTheDocument();
  });

  it('retries a failed queue immediately and only shows empty after a successful response', async () => {
    api.getQueue.mockRejectedValueOnce(new Error('Queue down')).mockResolvedValue({ queue: [] });
    renderOnSpotifyTab(<TabletView />);
    await flush();
    expect(screen.getByText('Queue unavailable.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Search for music' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Retry queue' }));
    await flush();
    expect(api.getQueue).toHaveBeenCalledTimes(2);
    expect(screen.getByRole('button', { name: 'Search for music' })).toBeInTheDocument();
  });

  it('opens the music picker from the empty queue', async () => {
    api.getQueue.mockResolvedValue({ queue: [] });
    renderOnSpotifyTab(<TabletView />);
    await flush();
    fireEvent.click(screen.getByRole('button', { name: 'Search for music' }));
    expect(screen.getByRole('dialog', { name: 'Choose music' })).toBeInTheDocument();
  });

  it('labels cached queue contents when a later refresh fails', async () => {
    vi.useFakeTimers();
    setPlayer({ playbackState: playing });
    api.getQueue.mockResolvedValueOnce({ queue: queued }).mockRejectedValueOnce(new Error('Queue down'));
    renderOnSpotifyTab(<TabletView />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_000);
    });
    expect(screen.getByRole('heading', { name: 'Queued One' })).toBeInTheDocument();
    expect(screen.getByText('Showing the last known queue.')).toBeInTheDocument();
  });

  it('starts on the Dashboard, with the tabs in the order Spotify, Dashboard, Settings', async () => {
    render(<TabletView />);
    await flush();
    const tabs = screen.getAllByRole('tab');
    expect(tabs.map(tab => tab.textContent.trim())).toEqual(['Spotify', 'Dashboard', 'Settings']);
    expect(screen.getByRole('tab', { name: 'Dashboard' })).toHaveAttribute('aria-selected', 'true');
  });

  it('keeps the Dashboard mounted while another tab shows', async () => {
    renderOnSpotifyTab(<TabletView />);
    await flush();
    expect(screen.getByRole('tabpanel', { name: 'Spotify' })).toBeVisible();
    // A hidden panel has no accessible name, so it is found by the id the Dashboard tab points at.
    const dashboardId = screen.getByRole('tab', { name: 'Dashboard' }).getAttribute('aria-controls') ?? '';
    const dashboard = defined(document.querySelector<HTMLElement>(`#${dashboardId}`));
    expect(dashboard).not.toBeVisible();
    expect(within(dashboard).getByText('Notice board')).toBeInTheDocument();
  });

  it('re-reads the queue when the player says it changed, without polling while the kiosk player is active', async () => {
    vi.useFakeTimers();
    setPlayer({ isPlayerActive: true, queueVersion: 1, playbackState: playing });
    const { rerender } = renderOnSpotifyTab(<TabletView />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(api.getQueue).toHaveBeenCalledTimes(1);
    // The remote-mode rate (10 s) is not used while the kiosk player reports changes; the safety net is 20 s.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(19_000);
    });
    expect(api.getQueue).toHaveBeenCalledTimes(1);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1500);
    });
    expect(api.getQueue).toHaveBeenCalledTimes(2);

    setPlayer({ isPlayerActive: true, queueVersion: 2, playbackState: playing });
    rerender(<TabletView />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(api.getQueue).toHaveBeenCalledTimes(3);
  });

  it('shows the kiosk player’s own queue without asking the Web API, and polls again once it has none', async () => {
    vi.useFakeTimers();
    const kioskQueue = [{ id: 'k1', uri: 'spotify:track:k1', name: 'From Soloist', artists: [{ name: 'S' }] }];
    api.getQueue.mockResolvedValue({ queue: queued });
    setPlayer({ isPlayerActive: true, queueVersion: 1, playbackState: playing, kioskQueue });
    const { rerender } = renderOnSpotifyTab(<TabletView />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(api.getQueue).not.toHaveBeenCalled();
    expect(screen.getByRole('heading', { name: 'From Soloist' })).toBeInTheDocument();
    // Its next list shows at once, and a rate limit on the Web API does not hold it back.
    act(() => recordSpotifyRetryAfter(new SpotifyApiError('Rate limited', 429, 30)));
    setPlayer({
      isPlayerActive: true,
      queueVersion: 2,
      playbackState: playing,
      kioskQueue: [...kioskQueue, { ...kioskQueue[0], id: 'k2', name: 'Also From Soloist' }]
    });
    rerender(<TabletView />);
    await flush();
    expect(screen.getByRole('heading', { name: 'Also From Soloist' })).toBeInTheDocument();
    expect(screen.queryByText('Showing the last known queue.')).not.toBeInTheDocument();
    expect(api.getQueue).not.toHaveBeenCalled();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(31_000);
    });

    // Another device plays: the Web API's queue is read, and polled.
    setPlayer({ isPlayerActive: false, queueVersion: 2, playbackState: playing, kioskQueue: null });
    rerender(<TabletView />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(api.getQueue).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('heading', { name: 'Queued One' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'From Soloist' })).not.toBeInTheDocument();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_500);
    });
    expect(api.getQueue).toHaveBeenCalledTimes(2);
  });

  it('reads the queue every 30 seconds while another device plays, and at once when it is opened', async () => {
    vi.useFakeTimers();
    setPlayer({ playbackState: playing });
    renderOnSpotifyTab(<TabletView />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(29_000);
    });
    expect(api.getQueue).toHaveBeenCalledTimes(1);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1500);
    });
    expect(api.getQueue).toHaveBeenCalledTimes(2);
    // The lyrics are shown; opening the queue reads it at once.
    fireEvent.click(screen.getByRole('button', { name: 'Lyrics' }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(api.getQueue).toHaveBeenCalledTimes(2);
    fireEvent.click(screen.getByRole('button', { name: 'Queue' }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(api.getQueue).toHaveBeenCalledTimes(3);
  });

  it('reads no queue while the page is hidden, and at once when it shows again', async () => {
    vi.useFakeTimers();
    setPlayer({ playbackState: playing });
    renderOnSpotifyTab(<TabletView />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    const hidden = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5 * 60_000);
    });
    expect(api.getQueue).toHaveBeenCalledTimes(1);
    hidden.mockReturnValue('visible');
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(api.getQueue).toHaveBeenCalledTimes(2);
  });

  it('reads the queue once while paused and polls again once playback starts', async () => {
    vi.useFakeTimers();
    const { rerender } = renderOnSpotifyTab(<TabletView />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_000);
    });
    expect(api.getQueue).toHaveBeenCalledTimes(1);
    setPlayer({ playbackState: playing });
    rerender(<TabletView />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_500);
    });
    expect(api.getQueue).toHaveBeenCalledTimes(3);
  });

  it('stops polling on unmount', async () => {
    vi.useFakeTimers();
    const { unmount } = renderOnSpotifyTab(<TabletView />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    unmount();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(api.getQueue).toHaveBeenCalledTimes(1);
  });

  it('works the player from the card on the Dashboard, which stays after a pause to play the song again', async () => {
    setPlayer({ playbackState: { is_playing: true, item: track, device: { name: 'Kitchen' } } });
    const { rerender } = render(<TabletView />);
    await flush();
    const card = () =>
      within(screen.getByRole('tabpanel', { name: 'Dashboard' })).getByRole('region', { name: 'Now playing' });
    fireEvent.click(within(card()).getByRole('button', { name: 'Pause' }));
    expect(player.current.togglePlay).toHaveBeenCalledOnce();
    fireEvent.click(within(card()).getByRole('button', { name: 'Next' }));
    expect(player.current.nextTrack).toHaveBeenCalledOnce();

    setPlayer({ playbackState: { is_playing: false, item: track, device: { name: 'Kitchen' } } });
    rerender(<TabletView />);
    await flush();
    expect(within(card()).getByRole('button', { name: 'Play' })).toBeEnabled();
  });

  it('routes player controls to the hook, converting volume to 0..1', async () => {
    setPlayer({
      playbackState: {
        is_playing: true,
        item: { ...track, duration_ms: 1000 },
        device: { name: 'K', volume_percent: 20 }
      }
    });
    renderOnSpotifyTab(<TabletView />);
    await flush();
    fireEvent.click(screen.getByRole('button', { name: 'Pause' }));
    fireEvent.click(screen.getByRole('button', { name: 'Next track' }));
    fireEvent.click(screen.getByRole('button', { name: 'Previous track' }));
    fireEvent.change(screen.getByRole('slider', { name: 'Volume' }), { target: { value: '50' } });
    fireEvent.change(screen.getByRole('slider', { name: 'Playback position' }), { target: { value: '400' } });
    expect(player.current.togglePlay).toHaveBeenCalled();
    expect(player.current.nextTrack).toHaveBeenCalled();
    expect(player.current.previousTrack).toHaveBeenCalled();
    expect(player.current.setVolume).toHaveBeenCalledWith(0.5);
    expect(player.current.seek).toHaveBeenCalledWith(400);
  });

  it('shows and controls the Sonos the kiosk plays on, instead of Spotify', async () => {
    setPlayer({ playbackState: null, problem: { message: 'No active device', recovery: 'choose-speaker' } });
    setSonos({
      active: true,
      name: 'Kitchen + 1',
      playback: {
        is_playing: true,
        progress_ms: 100,
        item: { ...track, name: 'Sonos Song' },
        device: { id: 'sonos:p1', name: 'Kitchen + 1', volume_percent: 30, supports_volume: true }
      },
      next: [{ name: 'After That', artists: [], album: { images: [] } }]
    });
    renderOnSpotifyTab(<TabletView />);
    await flush();
    expect(screen.getAllByText('Sonos Song').length).toBeGreaterThan(0);
    expect(screen.getByText('After That')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Speakers:.*Kitchen \+ 1/ })).toBeInTheDocument();
    // Spotify having no player is not this screen's problem while the Sonos plays.
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(api.getQueue).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Pause' }));
    fireEvent.click(screen.getByRole('button', { name: 'Next track' }));
    fireEvent.click(screen.getByRole('button', { name: 'Previous track' }));
    fireEvent.change(screen.getByRole('slider', { name: 'Volume' }), { target: { value: '50' } });
    fireEvent.change(screen.getByRole('slider', { name: 'Playback position' }), { target: { value: '400' } });
    expect(sonos.current['togglePlay']).toHaveBeenCalled();
    expect(sonos.current['nextTrack']).toHaveBeenCalled();
    expect(sonos.current['previousTrack']).toHaveBeenCalled();
    expect(sonos.current['setVolume']).toHaveBeenCalledWith(50);
    expect(sonos.current['seek']).toHaveBeenCalledWith(400);
    expect(player.current.togglePlay).not.toHaveBeenCalled();
  });

  it('says when the Sonos cannot be read, and reads it again on Refresh', async () => {
    setSonos({ active: true, name: 'Kitchen', error: 'Sonos did not answer (500).' });
    renderOnSpotifyTab(<TabletView />);
    await flush();
    expect(screen.getByRole('alert')).toHaveTextContent('Playback problem');
    fireEvent.click(screen.getByRole('button', { name: 'Refresh playback' }));
    expect(sonos.current['refresh']).toHaveBeenCalled();
    expect(player.current.retryPlayback).not.toHaveBeenCalled();
  });

  it('disables transport when the device is restricted, says why and offers another speaker', async () => {
    setPlayer({ playbackState: { is_playing: false, item: track, device: { name: 'K', is_restricted: true } } });
    renderOnSpotifyTab(<TabletView />);
    await flush();
    const nowPlaying = screen.getByRole('region', { name: 'Now playing' });
    expect(within(nowPlaying).getByRole('button', { name: 'Play' })).toBeDisabled();
    expect(within(nowPlaying).getByText("Can't control this speaker")).toBeInTheDocument();
    fireEvent.click(within(nowPlaying).getByRole('button', { name: 'Choose speaker' }));
    await flush();
    expect(document.querySelector('.side-panel')).toHaveAttribute('data-showing', 'speakers');
    expect(player.current.togglePlay).not.toHaveBeenCalled();
    expect(player.current.transferPlayback).not.toHaveBeenCalled();
  });

  it('moves playback to a ticked speaker only on Save, then goes straight back to Speakers', async () => {
    vi.useFakeTimers();
    const { rerender } = renderOnSpotifyTab(<TabletView />);
    await act(() => vi.advanceTimersByTimeAsync(0));
    fireEvent.click(screen.getByRole('button', { name: /^Speakers:/ }));
    await act(() => vi.advanceTimersByTimeAsync(0));
    const nav = screen.getByRole('navigation', { name: 'Beside the artwork' });
    fireEvent.click(screen.getByRole('checkbox', { name: 'Soundbar' }));
    expect(screen.getByRole('checkbox', { name: 'Soundbar' })).toBeChecked();
    expect(player.current.transferPlayback).not.toHaveBeenCalled();
    // While the draft waits, Queue and Lyrics give way to a blank and Cancel, which drops it.
    expect(within(nav).queryByRole('button', { name: 'Queue' })).not.toBeInTheDocument();
    expect(within(nav).queryByRole('button', { name: 'Lyrics' })).not.toBeInTheDocument();
    fireEvent.click(within(nav).getByRole('button', { name: 'Cancel' }));
    expect(screen.getByRole('checkbox', { name: 'Soundbar' })).not.toBeChecked();
    expect(within(nav).getByRole('button', { name: 'Lyrics' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('checkbox', { name: 'Soundbar' }));
    fireEvent.click(within(nav).getByRole('button', { name: 'Save' }));
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(player.current.transferPlayback).toHaveBeenCalledWith('dev1');
    expect(within(nav).getByRole('button', { name: 'Saving…' })).toBeDisabled();
    // Spotify says it plays there now.
    setPlayer({ playbackState: { is_playing: true, item: track, device: { id: 'dev1', name: 'Soundbar' } } });
    rerender(<TabletView />);
    await act(() => vi.advanceTimersByTimeAsync(1000));
    expect(within(nav).getByRole('button', { name: 'Speakers' })).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(document.querySelector('.side-panel')).toHaveAttribute('data-showing', 'speakers');
    // Nothing is left to do there, so a few seconds after the save the panel goes back to the song's own view.
    await act(() => vi.advanceTimersByTimeAsync(5000));
    expect(document.querySelector('.side-panel')).not.toHaveAttribute('data-showing', 'speakers');
  });

  it('stays on the speakers when they are opened again after a save', async () => {
    vi.useFakeTimers();
    const { rerender } = renderOnSpotifyTab(<TabletView />);
    await act(() => vi.advanceTimersByTimeAsync(0));
    fireEvent.click(screen.getByRole('button', { name: /^Speakers:/ }));
    await act(() => vi.advanceTimersByTimeAsync(0));
    const nav = screen.getByRole('navigation', { name: 'Beside the artwork' });
    fireEvent.click(screen.getByRole('checkbox', { name: 'Soundbar' }));
    fireEvent.click(within(nav).getByRole('button', { name: 'Save' }));
    await act(() => vi.advanceTimersByTimeAsync(0));
    setPlayer({ playbackState: { is_playing: true, item: track, device: { id: 'dev1', name: 'Soundbar' } } });
    rerender(<TabletView />);
    await act(() => vi.advanceTimersByTimeAsync(1000));
    // Another view tapped before the panel goes back calls that off, so the speakers opened again stay.
    fireEvent.click(within(nav).getByRole('button', { name: 'Queue' }));
    fireEvent.click(within(nav).getByRole('button', { name: 'Speakers' }));
    await act(() => vi.advanceTimersByTimeAsync(10_000));
    expect(document.querySelector('.side-panel')).toHaveAttribute('data-showing', 'speakers');
  });

  it('keeps the draft and says so when the speaker never starts playing', async () => {
    vi.useFakeTimers();
    renderOnSpotifyTab(<TabletView />);
    await act(() => vi.advanceTimersByTimeAsync(0));
    fireEvent.click(screen.getByRole('button', { name: /^Speakers:/ }));
    await act(() => vi.advanceTimersByTimeAsync(0));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Soundbar' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await act(() => vi.advanceTimersByTimeAsync(10_000));
    expect(screen.getByRole('alert')).toHaveTextContent('The speakers did not take the change.');
    expect(screen.getByRole('checkbox', { name: 'Soundbar' })).toBeChecked();
    expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled();
  });

  describe('on the kiosk', () => {
    beforeEach(() => {
      localStorage.setItem('maxmix.kiosk', 'true');
      for (const mock of Object.values(airplay)) mock.mockReset();
      airplay.listAudioOutputs.mockResolvedValue({ outputs: [], legacy: false });
      airplay.watchAudioOutputs.mockReturnValue(vi.fn());
      airplay.getChosenSpeakers.mockReturnValue(['Kitchen']);
      setPlayer({
        browserDeviceId: 'web-1',
        playbackState: { is_playing: true, item: track, device: { id: 'dev1', name: 'Soundbar' } }
      });
    });

    it('has a Lights tab only while the Pi has lights to switch', async () => {
      const lights = vi.spyOn(kioskLights, 'configureLights').mockResolvedValue({ state: 'off', lights: [] });
      vi.spyOn(kioskLights, 'watchLights').mockReturnValue(vi.fn());
      const { unmount } = render(<TabletView />);
      await flush();
      expect(screen.getAllByRole('tab').map(tab => tab.textContent.trim())).toEqual([
        'Spotify',
        'Dashboard',
        'Settings'
      ]);
      unmount();

      const worktop = { id: 'light.kitchen', name: 'Worktop', on: true, brightness: 40, dimmable: true };
      const light = { ...worktop, colour: null, colourful: false, available: true };
      lights.mockResolvedValue({ state: 'ready', lights: [light] });
      render(<TabletView />);
      await flush();
      expect(screen.getByRole('tab', { name: 'Lights' })).toBeInTheDocument();
    });

    it('has a Bikes tab while countdown-server has bikes near, kept between visits, and goes back to the Dashboard once it has none', async () => {
      const { rerender } = render(<TabletView />);
      await flush();
      expect(screen.queryByRole('tab', { name: 'Bikes' })).not.toBeInTheDocument();

      nearbyBikes.current = bikesFixture.positions[1]?.value as StoredBikes;
      rerender(<TabletView />);
      fireEvent.click(defined(screen.getAllByRole('tab', { name: 'Bikes' })[0]));
      await flush();
      const tab = screen.getByRole('tabpanel', { name: 'Bikes' });
      expect(within(tab).getByText('Sofienbergparken nord is closed')).toBeInTheDocument();

      // Away and back, the tab is the one it was, not drawn again: its map never moves.
      const view = tab.querySelector('.bikes-view');
      expect(view).not.toBeNull();
      fireEvent.click(defined(screen.getAllByRole('tab', { name: 'Dashboard' })[0]));
      await flush();
      expect(tab).not.toBeVisible();
      fireEvent.click(defined(screen.getAllByRole('tab', { name: 'Bikes' })[0]));
      await flush();
      expect(screen.getByRole('tabpanel', { name: 'Bikes' }).querySelector('.bikes-view')).toBe(view);

      nearbyBikes.current = null;
      rerender(<TabletView />);
      await flush();
      expect(screen.queryByRole('tab', { name: 'Bikes' })).not.toBeInTheDocument();
      expect(screen.getAllByRole('tab', { name: 'Dashboard' })[0]).toHaveAttribute('aria-selected', 'true');
    });

    it('keeps the screen sleep picked in Settings for the next start while nobody owns the kiosk', async () => {
      renderOnSpotifyTab(<TabletView />);
      await flush();
      showSettingsTab();
      fireEvent.click(
        within(screen.getByRole('navigation', { name: 'Settings' })).getByRole('button', { name: 'Screen' })
      );
      const choices = within(screen.getByRole('group', { name: 'Screen sleep' }));
      fireEvent.click(choices.getByRole('button', { name: '15 min' }));
      expect(choices.getByRole('button', { name: '15 min' })).toHaveAttribute('aria-pressed', 'true');
      expect(localStorage.getItem('maxmix.screenSleep')).toBe('15');
    });

    describe('left alone with nothing playing', () => {
      const minutes = (count: number) => act(() => vi.advanceTimersByTimeAsync(count * 60_000));
      const tab = (name: string) => screen.getByRole('tab', { name });
      beforeEach(() => {
        setPlayer({ browserDeviceId: 'web-1', playbackState: null });
      });

      describe('with a backlight the Pi can set', () => {
        const BACKLIT = {
          ...fixture.config,
          brightness_control: true,
          display: { sleep_minutes: 15, brightness: 80, quiet_hours: { on: false, start: 22 * 60, end: 7 * 60 } }
        } as TouchscreenConfig;
        /** The percentages the kiosk was asked to set its backlight to, in order. */
        const backlights = (fetch: ReturnType<typeof vi.fn>) =>
          fetch.mock.calls
            .filter(([url]) => String(url).endsWith('/display/brightness'))
            .map(([, init]) => (JSON.parse((init as { body: string }).body) as { percent: number }).percent);

        it('sets it to the brightness setting, dims with it instead of darkening the page, and sets it again on waking', async () => {
          vi.useFakeTimers({ now: new Date('2026-01-01T12:00:00') });
          vi.spyOn(deviceConfig, 'loadDeviceConfig').mockResolvedValue(BACKLIT);
          const fetch = vi.fn(() => Promise.resolve(new Response(null, { status: 204 })));
          vi.stubGlobal('fetch', fetch);
          renderOnSpotifyTab(<TabletView />);
          await minutes(1);
          expect(backlights(fetch)).toEqual([80]);
          await minutes(5);
          // Dimmed to 24%, bright enough to see: no overlay, so the tap that brightens it presses the tab too.
          expect(screen.queryByRole('dialog', { name: 'Dimmed screen' })).not.toBeInTheDocument();
          expect(screen.queryByTestId('dim-layer')).not.toBeInTheDocument();
          expect(backlights(fetch)).toEqual([80, 24]);
          fireEvent.pointerDown(tab('Settings'));
          fireEvent.click(tab('Settings'));
          expect(backlights(fetch)).toEqual([80, 24, 80]);
          expect(tab('Settings')).toHaveAttribute('aria-selected', 'true');
        });

        it('dimmed too dark to see, catches the tap that brightens it with a clear overlay', async () => {
          vi.useFakeTimers({ now: new Date('2026-01-01T12:00:00') });
          vi.spyOn(deviceConfig, 'loadDeviceConfig').mockResolvedValue({
            ...BACKLIT,
            display: { ...BACKLIT.display, brightness: 50 }
          });
          const fetch = vi.fn(() => Promise.resolve(new Response(null, { status: 204 })));
          vi.stubGlobal('fetch', fetch);
          renderOnSpotifyTab(<TabletView />);
          await minutes(1);
          await minutes(5);
          expect(backlights(fetch)).toEqual([50, 15]);
          expect(screen.getByRole('dialog', { name: 'Dimmed screen' })).toHaveClass('sleep-screen-clear');
          fireEvent.click(screen.getByRole('button', { name: 'Wake the screen' }));
          expect(backlights(fetch)).toEqual([50, 15, 50]);
          expect(tab('Dashboard')).toHaveAttribute('aria-selected', 'true');
        });

        it('in quiet hours dims further five seconds after the last touch', async () => {
          vi.useFakeTimers({ now: new Date('2026-01-01T23:00:00') });
          vi.spyOn(deviceConfig, 'loadDeviceConfig').mockResolvedValue({
            ...BACKLIT,
            display: { ...BACKLIT.display, quiet_hours: { on: true, start: 22 * 60, end: 7 * 60 } }
          });
          const fetch = vi.fn(() => Promise.resolve(new Response(null, { status: 204 })));
          vi.stubGlobal('fetch', fetch);
          renderOnSpotifyTab(<TabletView />);
          // The config loads first, then the screen dims well before the minute it sleeps at.
          await act(() => vi.advanceTimersByTimeAsync(0));
          await act(() => vi.advanceTimersByTimeAsync(2 * QUIET_DIM_MS));
          expect(backlights(fetch)).toEqual([80, 8]);
        });

        it('keeps quiet hours on the server, and hands it the ones set on the kiosk before', async () => {
          vi.useFakeTimers({ now: new Date('2026-01-01T12:00:00') });
          const hours = { on: true, start: 23 * 60, end: 6 * 60 };
          localStorage.setItem('maxmix.quietHours', JSON.stringify(hours));
          const before = { ...BACKLIT, display: { sleep_minutes: 15, brightness: 80 } } as TouchscreenConfig;
          vi.spyOn(deviceConfig, 'loadDeviceConfig').mockResolvedValue(before);
          const save = vi
            .spyOn(deviceConfig, 'saveConfigSection')
            .mockImplementation((section, value) => Promise.resolve({ saved: { ...before, [section]: value } }));
          vi.stubGlobal(
            'fetch',
            vi.fn(() => Promise.resolve(new Response(null, { status: 204 })))
          );
          renderOnSpotifyTab(<TabletView />);
          // The config loads, then the save waits out its debounce.
          await minutes(1);
          await minutes(1);
          expect(save).toHaveBeenCalledExactlyOnceWith('display', { ...before.display, quiet_hours: hours });
        });
      });

      it('shows the Dashboard after a minute, dims it five minutes later and sleeps after the chosen delay', async () => {
        vi.useFakeTimers({ now: new Date('2026-01-01T12:00:00') });
        localStorage.setItem('maxmix.screenSleep', '15');
        renderOnSpotifyTab(<TabletView />);
        await minutes(1);
        expect(tab('Dashboard')).toHaveAttribute('aria-selected', 'true');
        expect(screen.queryByTestId('dim-layer')).not.toBeInTheDocument();
        await minutes(5);
        // No backlight: a half-black layer, light enough to see through, so the tap that brightens the screen presses
        // what it lands on too.
        expect(screen.getByTestId('dim-layer')).toBeInTheDocument();
        expect(screen.queryByRole('dialog', { name: 'Dimmed screen' })).not.toBeInTheDocument();
        fireEvent.pointerDown(tab('Settings'));
        fireEvent.click(tab('Settings'));
        expect(screen.queryByTestId('dim-layer')).not.toBeInTheDocument();
        expect(tab('Settings')).toHaveAttribute('aria-selected', 'true');
        // Left alone again: the Dashboard after a minute, dimmed five later, asleep the chosen delay after that.
        await minutes(2);
        expect(tab('Dashboard')).toHaveAttribute('aria-selected', 'true');
        await minutes(5);
        expect(screen.getByTestId('dim-layer')).toBeInTheDocument();
        await minutes(14);
        expect(screen.queryByRole('dialog', { name: 'Sleep screen' })).not.toBeInTheDocument();
        await minutes(1);
        expect(screen.getByRole('dialog', { name: 'Sleep screen' })).toBeInTheDocument();
      });

      it('in quiet hours sleeps a minute after the last touch, even on another tab, and polls the Sonos slowly until a tap wakes it', async () => {
        vi.useFakeTimers({ now: new Date('2026-01-01T23:00:00') });
        localStorage.setItem('maxmix.quietHours', JSON.stringify({ on: true, start: 22 * 60, end: 7 * 60 }));
        renderOnSpotifyTab(<TabletView />);
        showSettingsTab();
        await minutes(1);
        expect(screen.getByRole('dialog', { name: 'Sleep screen' })).toBeInTheDocument();
        expect(sonos.current['setSlowPolling']).toHaveBeenLastCalledWith(true);
        fireEvent.click(screen.getByRole('button', { name: 'Wake the screen' }));
        expect(screen.queryByRole('dialog', { name: 'Sleep screen' })).not.toBeInTheDocument();
        expect(sonos.current['setSlowPolling']).toHaveBeenLastCalledWith(false);
      });

      it('stays where it is while a sheet is open, and shows the Dashboard a minute after it closes', async () => {
        vi.useFakeTimers({ now: new Date('2026-01-01T12:00:00') });
        setPlayer({ browserDeviceId: 'web-1', playbackState: null, error: 'Device offline' });
        renderOnSpotifyTab(<TabletView />);
        await flush();
        fireEvent.click(screen.getByRole('button', { name: 'Problems' }));
        await minutes(5);
        expect(tab('Spotify')).toHaveAttribute('aria-selected', 'true');
        const problems = screen.getByRole('dialog', { name: 'Problems' });
        fireEvent.click(within(problems).getByRole('button', { name: 'Close' }));
        expect(screen.queryByRole('dialog', { name: 'Problems' })).not.toBeInTheDocument();
        await minutes(1);
        expect(tab('Dashboard')).toHaveAttribute('aria-selected', 'true');
      });

      it('does not fade to the Dashboard again while it already shows', async () => {
        vi.useFakeTimers({ now: new Date('2026-01-01T12:00:00') });
        const startViewTransition = vi.fn((update: () => void) => {
          update();
          return { finished: Promise.resolve() };
        });
        vi.stubGlobal('matchMedia', (query: string) => ({ matches: false, media: query }));
        Object.defineProperty(document, 'startViewTransition', { value: startViewTransition, configurable: true });
        try {
          render(<TabletView />);
          await minutes(3);
          expect(tab('Dashboard')).toHaveAttribute('aria-selected', 'true');
          expect(startViewTransition).not.toHaveBeenCalled();
          // From another tab it still fades back.
          fireEvent.click(tab('Settings'));
          startViewTransition.mockClear();
          await minutes(1);
          expect(tab('Dashboard')).toHaveAttribute('aria-selected', 'true');
          expect(startViewTransition).toHaveBeenCalledOnce();
        } finally {
          Reflect.deleteProperty(document, 'startViewTransition');
        }
      });

      it('in quiet hours sleeps a minute after the last touch even with a sheet left open', async () => {
        vi.useFakeTimers({ now: new Date('2026-01-01T23:00:00') });
        localStorage.setItem('maxmix.quietHours', JSON.stringify({ on: true, start: 22 * 60, end: 7 * 60 }));
        setPlayer({ browserDeviceId: 'web-1', playbackState: null, error: 'Device offline' });
        renderOnSpotifyTab(<TabletView />);
        await flush();
        fireEvent.click(screen.getByRole('button', { name: 'Problems' }));
        expect(screen.getByRole('dialog', { name: 'Problems' })).toBeInTheDocument();
        await minutes(1);
        expect(screen.getByRole('dialog', { name: 'Sleep screen' })).toBeInTheDocument();
      });

      it('marks the page asleep, which holds its animations, and stops reading the messages until it wakes', async () => {
        vi.useFakeTimers({ now: new Date('2026-01-01T23:00:00') });
        localStorage.setItem('maxmix.quietHours', JSON.stringify({ on: true, start: 22 * 60, end: 7 * 60 }));
        const { container } = render(<TabletView />);
        const page = defined(container.querySelector('.tablet-container'));
        expect(page).not.toHaveAttribute('data-asleep');
        await minutes(1);
        expect(page).toHaveAttribute('data-asleep');
        expect(clipInbox.paused).toBe(true);
        fireEvent.click(screen.getByRole('button', { name: 'Wake the screen' }));
        expect(page).not.toHaveAttribute('data-asleep');
        expect(clipInbox.paused).toBe(false);
      });

      it('stays asleep when quiet hours end with a sheet left open, and when music starts on a phone', async () => {
        vi.useFakeTimers({ now: new Date('2026-01-01T06:58:00') });
        localStorage.setItem('maxmix.quietHours', JSON.stringify({ on: true, start: 22 * 60, end: 7 * 60 }));
        setPlayer({ browserDeviceId: 'web-1', playbackState: null, error: 'Device offline' });
        const { rerender } = renderOnSpotifyTab(<TabletView />);
        await flush();
        fireEvent.click(screen.getByRole('button', { name: 'Problems' }));
        await minutes(1);
        expect(screen.getByRole('dialog', { name: 'Sleep screen' })).toBeInTheDocument();
        await minutes(3);
        expect(screen.getByRole('dialog', { name: 'Sleep screen' })).toBeInTheDocument();
        setPlayer({
          browserDeviceId: 'web-1',
          isPlayerActive: false,
          playbackState: { is_playing: true, item: track, device: { id: 'phone', name: 'Phone' } }
        });
        rerender(<TabletView />);
        await flush();
        expect(screen.getByRole('dialog', { name: 'Sleep screen' })).toBeInTheDocument();
        // The kiosk's own player taking the music over wakes it.
        setPlayer({
          browserDeviceId: 'web-1',
          isPlayerActive: true,
          playbackState: { is_playing: true, item: track, device: { id: 'web-1', name: 'Kiosk' } }
        });
        rerender(<TabletView />);
        await flush();
        expect(screen.queryByRole('dialog', { name: 'Sleep screen' })).not.toBeInTheDocument();
      });

      it('does not switch person while asleep with the sign-in wizard left open', async () => {
        vi.useFakeTimers({ now: new Date('2026-01-01T23:00:00') });
        localStorage.setItem('maxmix.quietHours', JSON.stringify({ on: true, start: 22 * 60, end: 7 * 60 }));
        const person = (spotifyId: string, active: boolean) => ({
          spotifyId,
          name: spotifyId,
          imageUrl: '',
          phoneAddress: `phone-${spotifyId}`,
          signedIn: true,
          active
        });
        people.peopleOnKiosk.mockReturnValue([person('max', true), person('anna', false)]);
        people.readBluetoothReport.mockResolvedValue({
          phones: [{ address: 'phone-anna', name: '', isHere: true }],
          presenceChecking: false
        });
        try {
          setPlayer({
            browserDeviceId: 'web-1',
            playbackState: null,
            problem: { message: 'No key', recovery: 'soloist-key' }
          });
          renderOnSpotifyTab(<TabletView />);
          await flush();
          fireEvent.click(screen.getByRole('button', { name: 'Add key' }));
          await minutes(1);
          expect(screen.getByRole('dialog', { name: 'Sleep screen' })).toBeInTheDocument();
          await minutes(6);
          expect(people.readBluetoothReport).toHaveBeenCalled();
          expect(people.switchPerson).not.toHaveBeenCalled();
        } finally {
          people.peopleOnKiosk.mockReturnValue([]);
          people.readBluetoothReport.mockReset();
        }
      });

      it('keeps the screen on and bright while music plays', async () => {
        vi.useFakeTimers({ now: new Date('2026-01-01T23:00:00') });
        localStorage.setItem('maxmix.quietHours', JSON.stringify({ on: true, start: 22 * 60, end: 7 * 60 }));
        setPlayer({
          browserDeviceId: 'web-1',
          playbackState: { is_playing: true, item: track, device: { id: 'dev1', name: 'Soundbar' } }
        });
        renderOnSpotifyTab(<TabletView />);
        fireEvent.click(tab('Dashboard'));
        await minutes(30);
        expect(screen.queryByRole('dialog', { name: 'Dimmed screen' })).not.toBeInTheDocument();
        expect(screen.queryByRole('dialog', { name: 'Sleep screen' })).not.toBeInTheDocument();
      });
    });

    describe('the restart into an installed update', () => {
      const fetchMock = vi.fn();
      const OFFERED_AT = new Date('2026-01-01T04:31:00').getTime();
      /** The kiosk service's answer to GET /update/status, with v1.13.0 installed and its restart offered when `offered`. */
      const waiting = (offered: boolean) =>
        Response.json({
          channel: 'stable',
          current: 'v1.12.0+5a39e9a0',
          installed: offered ? 'v1.13.0+bbbbbbb0' : null,
          failed: null,
          busy: false,
          offeredAt: offered ? OFFERED_AT : null
        });
      const asked = (path: string) => fetchMock.mock.calls.filter(([url]) => String(url).endsWith(path));
      const countdown = () => screen.queryByRole('dialog', { name: 'Restarting to update' });
      /** Quiet hours with nothing playing: the screen sleeps a minute after the last touch. */
      const sleepInAMinute = (now: string) => {
        vi.useFakeTimers({ now: new Date(now) });
        localStorage.setItem('maxmix.quietHours', JSON.stringify({ on: true, start: 22 * 60, end: 7 * 60 }));
        setPlayer({ browserDeviceId: 'web-1', playbackState: null });
      };
      beforeEach(() => {
        localStorage.setItem('maxmix.piVersion', 'v1.12.0 5a39e9a');
        fetchMock.mockReset();
        fetchMock.mockImplementation(() => Promise.resolve(waiting(true)));
        vi.stubGlobal('fetch', fetchMock);
        resetFakeSockets();
        vi.stubGlobal('WebSocket', FakeWebSocket);
      });
      afterEach(() => vi.unstubAllGlobals());

      it('counts down over the sleep screen, so the night’s update starts with no one there', async () => {
        sleepInAMinute('2026-01-01T04:29:00');
        fetchMock.mockImplementation(() => Promise.resolve(waiting(false)));
        renderOnSpotifyTab(<TabletView />);
        await act(() => vi.advanceTimersByTimeAsync(60_000));
        expect(screen.getByRole('dialog', { name: 'Sleep screen' })).toBeInTheDocument();
        expect(countdown()).not.toBeInTheDocument();

        // The Pi installs the night's update and offers the restart; the next status read brings it.
        fetchMock.mockImplementation(() => Promise.resolve(waiting(true)));
        await act(() => vi.advanceTimersByTimeAsync(30_000));
        expect(countdown()).toBeInTheDocument();
        // The countdown is a sheet, but not one that wakes the screen.
        expect(screen.getByRole('dialog', { name: 'Sleep screen' })).toBeInTheDocument();
        expect(asked('/power/restart')).toHaveLength(0);
        await act(() => vi.advanceTimersByTimeAsync(20_000));
        expect(asked('/power/restart')).toHaveLength(1);
      });

      it('Not now keeps it away, after a reload too, and the update waits for tonight', async () => {
        vi.spyOn(Date, 'now').mockReturnValue(OFFERED_AT + 1000);
        const { unmount } = renderOnSpotifyTab(<TabletView />);
        await flush();
        expect(countdown()).toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: 'Not now' }));
        expect(countdown()).not.toBeInTheDocument();
        unmount();
        renderOnSpotifyTab(<TabletView />);
        await flush();
        expect(countdown()).not.toBeInTheDocument();
        showSettingsTab();
        openAbout();
        expect(screen.getByText('v1.13.0 is installed. It starts tonight.')).toBeInTheDocument();
        expect(asked('/power/restart')).toHaveLength(0);
      });

      it('stays on Settings while an update someone started runs, and shows the Dashboard a minute after it ends', async () => {
        vi.useFakeTimers({ now: new Date('2026-01-01T12:00:00') });
        setPlayer({ browserDeviceId: 'web-1', playbackState: null });
        fetchMock.mockImplementation(() => Promise.resolve(waiting(false)));
        renderOnSpotifyTab(<TabletView />);
        showSettingsTab();
        openAbout();
        await flush();
        fireEvent.click(screen.getByRole('button', { name: 'Check for updates' }));
        act(() => latestFakeSocket().open());
        act(() => latestFakeSocket().receive({ type: 'status', state: 'installing' }));
        await act(() => vi.advanceTimersByTimeAsync(5 * 60_000));
        expect(screen.getByRole('tab', { name: 'Settings' })).toHaveAttribute('aria-selected', 'true');
        act(() => latestFakeSocket().receive({ type: 'status', state: 'failed' }));
        await act(() => vi.advanceTimersByTimeAsync(60_000));
        expect(screen.getByRole('tab', { name: 'Dashboard' })).toHaveAttribute('aria-selected', 'true');
      });

      it('checks the channel only when asked to: not on start, when Settings opens or when the screen wakes', async () => {
        sleepInAMinute('2026-01-01T23:00:00');
        fetchMock.mockImplementation(() => Promise.resolve(waiting(false)));
        renderOnSpotifyTab(<TabletView />);
        await act(() => vi.advanceTimersByTimeAsync(60_000));
        fireEvent.click(screen.getByRole('button', { name: 'Wake the screen' }));
        showSettingsTab();
        openAbout();
        await flush();
        expect(asked('/update/check')).toHaveLength(0);
        expect(fakeSocketCount()).toBe(0);

        // Check for updates installs in the background, with the tablet usable, and the countdown follows.
        fireEvent.click(screen.getByRole('button', { name: 'Check for updates' }));
        expect(latestFakeSocket().url).toBe('ws://127.0.0.1:7341/power/update');
        act(() => latestFakeSocket().open());
        act(() => latestFakeSocket().receive({ type: 'status', state: 'installing' }));
        expect(screen.getByText('Installing an update…')).toBeInTheDocument();
        expect(screen.getByRole('tabpanel', { name: 'Settings' })).toBeInTheDocument();
        expect(countdown()).not.toBeInTheDocument();
        fetchMock.mockImplementation(() => Promise.resolve(waiting(true)));
        act(() => latestFakeSocket().receive({ type: 'status', state: 'installed', message: 'v1.13.0+bbbbbbb0' }));
        expect(countdown()).toBeInTheDocument();
      });
    });

    const kitchen = {
      id: 'raop_sink.Kitchen.local.7000',
      name: 'Kitchen',
      kind: 'airplay',
      volume: 60,
      linked: false
    };
    const outputs = (linked: boolean) => ({ outputs: [{ ...kitchen, linked }], legacy: false });
    const openSpeakers = async () => {
      const view = renderOnSpotifyTab(<TabletView />);
      await act(() => vi.advanceTimersByTimeAsync(0));
      fireEvent.click(screen.getByRole('button', { name: /^Speakers:/ }));
      await act(() => vi.advanceTimersByTimeAsync(0));
      return view;
    };

    it('points at This tablet in amber when AirPlay is tapped before this tablet plays, and changes nothing', async () => {
      vi.useFakeTimers();
      const scrollIntoView = vi.fn();
      Element.prototype.scrollIntoView = scrollIntoView;
      airplay.listAudioOutputs.mockResolvedValue(outputs(false));
      await openSpeakers();
      const airPlayTab = screen.getByRole('button', { name: 'AirPlay' });
      expect(airPlayTab).toHaveAttribute('aria-disabled', 'true');
      fireEvent.click(airPlayTab);
      expect(airPlayTab).toHaveClass('is-flashing');
      expect(screen.getByRole('checkbox', { name: 'This tablet' })).toHaveClass('is-flashing');
      expect(screen.getByRole('button', { name: 'Spotify Connect' })).toHaveAttribute('aria-pressed', 'true');
      expect(screen.queryByRole('checkbox', { name: 'Kitchen' })).not.toBeInTheDocument();
      expect(screen.getByRole('checkbox', { name: 'This tablet' })).not.toBeChecked();
      await act(() => vi.advanceTimersByTimeAsync(2000));
      expect(scrollIntoView).toHaveBeenCalled();
      expect(airPlayTab).not.toHaveClass('is-flashing');
      expect(airplay.routeAudio).not.toHaveBeenCalled();
      expect(player.current.transferPlayback).not.toHaveBeenCalled();
    });

    it('routes ticked outputs by id on Save while this tablet plays, turning a loud one down first', async () => {
      vi.useFakeTimers();
      setPlayer({ browserDeviceId: 'web-1', playbackState: { device: { id: 'web-1' } } });
      airplay.listAudioOutputs.mockResolvedValue(outputs(false));
      await openSpeakers();
      expect(screen.getByRole('button', { name: /^Speakers: Playing on This tablet/ })).toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: 'AirPlay' }));
      fireEvent.click(screen.getByRole('checkbox', { name: 'Kitchen' }));
      expect(airplay.routeAudio).not.toHaveBeenCalled();
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));
      await act(() => vi.advanceTimersByTimeAsync(0));
      expect(airplay.setSpeakerVolume).toHaveBeenCalledWith(expect.objectContaining({ id: kitchen.id }), 10);
      expect(airplay.routeAudio).toHaveBeenCalledWith([kitchen.id], false);
      expect(player.current.transferPlayback).not.toHaveBeenCalled();
      // The Pi says the sound goes there now.
      airplay.listAudioOutputs.mockResolvedValue(outputs(true));
      // One read at a time, so each answer renders before the next look.
      await act(() => vi.advanceTimersByTimeAsync(1000));
      await act(() => vi.advanceTimersByTimeAsync(1000));
      await act(() => vi.advanceTimersByTimeAsync(1000));
      expect(screen.getByRole('button', { name: 'Speakers' })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: /^Speakers: Playing on Kitchen/ })).toBeInTheDocument();
      expect(screen.getByRole('checkbox', { name: 'Kitchen' })).toBeChecked();
    });

    it('hands the sound back to the Pi before moving to a Spotify Connect speaker', async () => {
      vi.useFakeTimers();
      setPlayer({ browserDeviceId: 'web-1', playbackState: { device: { id: 'web-1' } } });
      airplay.listAudioOutputs.mockResolvedValue(outputs(true));
      api.getDevices.mockResolvedValue({ devices: [{ id: 'dev2', name: 'Soundbar' }] });
      await openSpeakers();
      fireEvent.click(screen.getByRole('checkbox', { name: 'Soundbar' }));
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));
      await act(() => vi.advanceTimersByTimeAsync(0));
      expect(airplay.routeAudio).toHaveBeenCalledWith([], false);
      expect(airplay.setChosenSpeakers).toHaveBeenCalledWith([]);
      expect(player.current.transferPlayback).toHaveBeenCalledWith('dev2');
    });

    it('trusts its own last choice on a Pi still on an older service', async () => {
      vi.useFakeTimers();
      setPlayer({ browserDeviceId: 'web-1', playbackState: { device: { id: 'web-1' } } });
      airplay.listAudioOutputs.mockResolvedValue({
        outputs: [{ id: 'Kitchen', name: 'Kitchen', kind: null, volume: null, linked: null }],
        legacy: true
      });
      await openSpeakers();
      fireEvent.click(screen.getByRole('button', { name: 'AirPlay' }));
      expect(screen.getByRole('checkbox', { name: 'Kitchen' })).toBeChecked();
      fireEvent.click(screen.getByRole('checkbox', { name: 'Kitchen' }));
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));
      await act(() => vi.advanceTimersByTimeAsync(0));
      expect(airplay.routeAudio).toHaveBeenCalledWith([], true);
    });
  });

  it('shows the clock in the bar on the Spotify tab', async () => {
    vi.useFakeTimers({ now: new Date('2026-01-01T09:05:00') });
    renderOnSpotifyTab(<TabletView />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(defined(document.querySelector('.dashboard-clock'))).toHaveTextContent(/9:05|09:05/);
  });
});
