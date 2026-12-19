import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, fireEvent, screen } from '@testing-library/react';
import { defined } from '../test/defined';
import { deferred } from '../test/deferred';
import type { MusicChoice, PlaybackState } from '../types';
import { renderOnSpotifyTab } from '../test/onSpotifyTab';
import { createPositionStore } from '../hooks/positionStore';
import TabletView from './TabletView';

// The speaker selection and the music picker are stand-ins that hand their callbacks to the test.
interface SelectionOptions {
  playOnSonos?: (room: string) => Promise<void>;
  visible?: boolean;
}
interface PickerProps {
  onPlay?: (choice: MusicChoice) => Promise<boolean>;
}
interface ShownPlayer {
  playback?: PlaybackState | null;
  onVolumeChange?: (volume: number) => void;
}
const props = vi.hoisted(() => {
  const selection: SelectionOptions = {};
  const picker: PickerProps = {};
  const shown: ShownPlayer = {};
  return { selection, picker, shown };
});
const state = vi.hoisted(() => {
  const player: Record<string, unknown> = {};
  const sonos: Record<string, unknown> = {};
  return { player, sonos };
});
const playOnSonosRoom = vi.hoisted(() => vi.fn());
const getSonosNow = vi.hoisted(() => vi.fn());
const setSonosVolume = vi.hoisted(() => vi.fn());
const along = vi.hoisted(() => ({ room: null as string | null }));
const NEXT = 'spotify:track:0123456789abcdefABCDEF';
const getQueue = vi.hoisted(() => vi.fn());
vi.mock('../spotify/api', () => ({ getQueue }));
vi.mock('../hooks/useSpotifyPlayer', () => ({ useSpotifyPlayer: () => state.player }));
vi.mock('../hooks/useSonosPlayer', () => ({ useSonosPlayer: () => state.sonos }));
vi.mock('../sonos/kiosk', () => ({
  playOnSonosRoom,
  getSonosNow,
  setSonosVolume,
  watchSonosOnPi: () => () => {},
  getKioskSonosLeader: () => 'Kitchen'
}));
vi.mock('../utils/kiosk', () => ({ isKiosk: () => true, currentWifi: () => Promise.resolve(undefined) }));
vi.mock('../hooks/useKioskUpdate', () => ({ useKioskUpdate: () => ({ countdown: false }) }));
vi.mock('../utils/colorExtractor', () => ({ extractArtColours: vi.fn().mockResolvedValue(null) }));
vi.mock('./AlbumArtPlayer', () => ({
  default: (shown: ShownPlayer) => {
    props.shown = shown;
    return null;
  }
}));
vi.mock('./LyricsPanel', () => ({ default: () => null }));
vi.mock('./SettingsPanel', () => ({ default: () => null }));
vi.mock('../speakers/useSpeakerSelection', () => ({
  useSpeakerSelection: (options: SelectionOptions) => {
    props.selection = options;
    return { playingLabel: undefined, saving: false, dirty: false, save: vi.fn(), alongRoom: along.room };
  }
}));
vi.mock('./SpeakersView', () => ({ default: () => null }));
vi.mock('./MusicPicker', () => ({
  default: (picker: PickerProps) => {
    props.picker = picker;
    return null;
  }
}));

const URI = 'spotify:track:1234567890123456789012';
const SONG = { uri: URI, name: 'Song' };

/** A position store already at `ms`, as the players' hooks keep it. */
function positionAt(ms: number) {
  const position = createPositionStore();
  position.set(ms);
  return position;
}

function setUp(following: boolean, spotify: Record<string, unknown> = {}) {
  state.player = {
    isReady: true,
    isAuthenticated: true,
    playbackState: { is_playing: true, item: SONG, progress_ms: 61_000 },
    position: positionAt(61_000),
    describeCurrentTrack: vi.fn(),
    setSlowPolling: vi.fn(),
    togglePlay: vi.fn().mockResolvedValue(true),
    handOff: vi.fn().mockResolvedValue(undefined),
    transferPlayback: vi.fn().mockResolvedValue(true),
    playMusic: vi.fn().mockResolvedValue(true),
    ...spotify
  };
  state.sonos = {
    active: following,
    name: following ? 'Kitchen' : null,
    playback: following
      ? { is_playing: true, item: { ...SONG, uri: 'spotify:track:abcdefghijklmnopqrstuv' }, progress_ms: 5000 }
      : null,
    next: following
      ? [
          { name: 'First', artists: [{ name: 'Band' }] },
          { name: 'Second', artists: [{ name: 'Band' }] }
        ]
      : [],
    position: positionAt(following ? 5000 : 0),
    error: null,
    skipAhead: vi.fn().mockResolvedValue(true),
    moveSong: vi.fn().mockResolvedValue(true),
    play: vi.fn().mockResolvedValue(true),
    leave: vi.fn().mockResolvedValue(undefined),
    describeCurrentTrack: vi.fn(),
    setSlowPolling: vi.fn()
  };
  return renderOnSpotifyTab(<TabletView />);
}

describe('TabletView with Sonos', () => {
  beforeEach(() => {
    playOnSonosRoom.mockReset().mockResolvedValue(undefined);
    along.room = null;
    getQueue.mockReset().mockResolvedValue({ queue: [{ uri: NEXT, name: 'Next' }, { name: 'No URI' }] });
  });

  it('pauses the tablet, starts its song on the Sonos where it was, with Spotify’s queue, then lets Spotify go', async () => {
    setUp(false);
    await act(() => defined(props.selection.playOnSonos)('Kitchen'));
    expect(state.player['togglePlay']).toHaveBeenCalled();
    expect(playOnSonosRoom).toHaveBeenCalledWith('Kitchen', URI, { next: [NEXT], positionMs: 61_000 });
    expect(state.player['handOff']).toHaveBeenCalled();
  });

  it('hands the Sonos every song of the kiosk player’s own queue, when it has one, without asking the Web API', async () => {
    const songs = Array.from({ length: 30 }, (_, index) => ({ uri: `spotify:track:kiosk${index}`, name: `K${index}` }));
    setUp(false, { isPlayerActive: true, kioskQueue: songs });
    await act(() => defined(props.selection.playOnSonos)('Kitchen'));
    expect(playOnSonosRoom).toHaveBeenCalledWith('Kitchen', URI, {
      next: songs.map(song => song.uri),
      positionMs: 61_000
    });
    expect(getQueue).not.toHaveBeenCalled();
    expect(state.player['handOff']).toHaveBeenCalled();
  });

  it('still starts the song on the Sonos when Spotify’s queue cannot be read', async () => {
    getQueue.mockRejectedValue(new Error('Rate limited'));
    setUp(false);
    await act(() => defined(props.selection.playOnSonos)('Kitchen'));
    expect(playOnSonosRoom).toHaveBeenCalledWith('Kitchen', URI, { next: [], positionMs: 61_000 });
  });

  it('starts the song it shows on another Sonos while following one, with that group’s queue', async () => {
    setUp(true);
    await act(() => defined(props.selection.playOnSonos)('Bedroom'));
    expect(playOnSonosRoom).toHaveBeenCalledWith('Bedroom', 'spotify:track:abcdefghijklmnopqrstuv', {
      positionMs: 5000,
      queueFrom: 'Kitchen'
    });
    expect(state.player['togglePlay']).not.toHaveBeenCalled();
    expect(state.player['handOff']).not.toHaveBeenCalled();
  });

  it('shows what the Sonos queue plays next, and skips to a song in it', () => {
    setUp(true);
    act(() => {
      screen.getByRole('button', { name: 'Play Second by Band' }).click();
    });
    expect(state.sonos['skipAhead']).toHaveBeenCalledWith(2);
  });

  it('lets the Sonos queue be reordered', () => {
    setUp(true);
    fireEvent.keyDown(screen.getByRole('button', { name: 'Move Second' }), { key: 'ArrowUp' });
    expect(state.sonos['moveSong']).toHaveBeenCalledWith(1, 0);
  });

  it('does not let Spotify’s queue be reordered', async () => {
    setUp(false);
    expect(await screen.findByRole('button', { name: 'Play No URI by Unknown artist' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Move / })).not.toBeInTheDocument();
  });

  it('never shows or moves the tablet’s own full volume while rooms play along, even before theirs is known', async () => {
    vi.useFakeTimers();
    try {
      along.room = 'Kitchen';
      const answer = deferred<{ volume: number }>();
      getSonosNow.mockReturnValue(answer.promise);
      setSonosVolume.mockResolvedValue(undefined);
      const setVolume = vi.fn().mockResolvedValue(true);
      const device = { id: 'web-1', name: 'Kiosk', volume_percent: 100, supports_volume: true };
      setUp(false, { playbackState: { is_playing: true, item: SONG, device }, setVolume });
      expect(props.shown.playback?.device?.volume_percent).toBeNull();
      act(() => defined(props.shown.onVolumeChange)(12));
      await act(() => vi.advanceTimersByTimeAsync(300));
      expect(setSonosVolume).toHaveBeenCalledWith('Kitchen', 12);
      expect(setVolume).not.toHaveBeenCalled();
      await act(async () => {
        answer.resolve({ volume: 10 });
        await answer.promise;
      });
      expect(props.shown.playback?.device?.volume_percent).toBe(10);
    } finally {
      vi.useRealTimers();
    }
  });

  it('asks for a song first when nothing plays', async () => {
    setUp(false, { playbackState: null });
    await expect(defined(props.selection.playOnSonos)('Kitchen')).rejects.toThrow('Play a song first');
    expect(playOnSonosRoom).not.toHaveBeenCalled();
  });

  it('plays picked music on the Sonos while following one, else through Spotify', async () => {
    const choice = { uri: 'spotify:album:1234567890123456789012', name: 'Album' };
    const following = setUp(true);
    await act(() => defined(props.picker.onPlay)(choice));
    expect(state.sonos['play']).toHaveBeenCalledWith(choice.uri);
    expect(state.player['playMusic']).not.toHaveBeenCalled();
    following.unmount();
    setUp(false);
    await act(() => defined(props.picker.onPlay)(choice));
    expect(state.player['playMusic']).toHaveBeenCalledWith(choice);
  });

  it('keeps hearing of rooms joining or leaving on any tab while the kiosk plays, and not while nothing does', () => {
    const { unmount } = setUp(false, { isPlayerActive: true });
    fireEvent.click(screen.getByRole('tab', { name: 'Dashboard' }));
    expect(props.selection.visible).toBe(true);
    unmount();
    setUp(false, { isPlayerActive: true, playbackState: { is_playing: false, item: SONG } });
    fireEvent.click(screen.getByRole('tab', { name: 'Dashboard' }));
    expect(props.selection.visible).toBe(false);
  });
});
