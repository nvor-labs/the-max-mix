import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act, waitFor } from '@testing-library/react';
import { deferred } from '../test/deferred';
import { resetSpotifyMocks } from '../test/spotifyMocks';
import { FakeWebSocket, latestFakeSocket, resetFakeSockets } from '../test/fakeWebSocket';
import { authState, recordedNow, RECORDED_DEVICE_NAME } from '../test/soloistFixtures';
import { NETWORK_ERROR_MESSAGE, SpotifyApiError } from '../spotify/http';
import { useSpotifyPlayer } from './useSpotifyPlayer';
import type { UseSpotifyPlayer } from './useSpotifyPlayer';

const mocks = await vi.hoisted(async () => {
  const { createSpotifyMocks } = await import('../test/spotifyMocks');
  return createSpotifyMocks();
});
vi.mock('../spotify/api', () => mocks.api);
vi.mock('../spotify/auth', () => mocks.auth);

const playing = { is_playing: true, device: { id: 'd' } };

/**
 * Reads the playback once, as a press of Refresh does. Nothing else reads it here: the kiosk's player, which brings the
 * playback otherwise, is not connected in these tests, so every command goes to Spotify's Web API, as while another
 * device plays.
 */
const load = (result: { current: UseSpotifyPlayer }) =>
  act(async () => {
    await result.current.refreshPlayback();
  });

describe('useSpotifyPlayer', () => {
  beforeEach(() => {
    resetSpotifyMocks(mocks);
    resetFakeSockets();
    vi.stubGlobal('WebSocket', FakeWebSocket);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('reads nothing from the Web API while the kiosk player is not ready, and says what is wrong instead', async () => {
    vi.useFakeTimers();
    mocks.api.getPlaybackState.mockResolvedValue(playing);
    const { result } = renderHook(() => useSpotifyPlayer());
    expect(result.current.isAuthenticated).toBe(true);
    expect(result.current.isConnecting).toBe(true);
    // The service is there, but Soloist is not.
    act(() => {
      latestFakeSocket().open();
      latestFakeSocket().receive({ type: 'bridge', connected: false });
    });
    await act(() => vi.advanceTimersByTimeAsync(20_000));
    expect(result.current.problem?.recovery).toBe('reconnect');
    expect(result.current.isConnecting).toBe(false);
    // The page coming back, being touched or going online reads nothing either.
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
      window.dispatchEvent(new Event('focus'));
      window.dispatchEvent(new Event('online'));
    });
    await act(() => vi.advanceTimersByTimeAsync(10 * 60_000));
    expect(mocks.api.getPlaybackState).not.toHaveBeenCalled();
    expect(result.current.playbackState).toBeNull();
  });

  it('moves the position on each second while playing, without drawing the hook again', async () => {
    vi.useFakeTimers();
    mocks.api.getPlaybackState.mockResolvedValue({ ...playing, progress_ms: 10_000, item: { duration_ms: 200_000 } });
    let renders = 0;
    const { result } = renderHook(() => {
      renders += 1;
      return useSpotifyPlayer();
    });
    await load(result);
    expect(result.current.position.get()).toBe(10_000);
    const before = renders;
    const moves = vi.fn();
    const stop = result.current.position.subscribe(moves);
    await act(() => vi.advanceTimersByTimeAsync(3000));
    stop();
    expect(result.current.position.get()).toBe(13_000);
    expect(moves).toHaveBeenCalledTimes(3);
    expect(renders).toBe(before);
    expect(result.current.playbackState?.progress_ms).toBe(10_000);
  });

  it('starts a chosen playlist on the device that is playing when this page has no player', async () => {
    mocks.api.getPlaybackState.mockResolvedValue(playing);
    const { result } = renderHook(() => useSpotifyPlayer());
    await load(result);
    const choice = { uri: 'spotify:playlist:p', name: 'Road trip' };
    await act(async () => {
      expect(await result.current.playMusic(choice)).toBe(true);
    });
    expect(mocks.api.playChoice).toHaveBeenCalledWith(choice, 'd');
  });

  it('does not fetch playback when signed out', async () => {
    mocks.auth.isSignedIn.mockReturnValue(false);
    const { result } = renderHook(() => useSpotifyPlayer());
    await act(async () => {});
    expect(result.current.isAuthenticated).toBe(false);
    expect(result.current.isConnecting).toBe(false);
    expect(mocks.api.getPlaybackState).not.toHaveBeenCalled();
  });

  it('surfaces connection errors and signs out the view on a revoked login', async () => {
    mocks.auth.isSignedIn.mockReturnValueOnce(true).mockReturnValue(false);
    mocks.api.getPlaybackState.mockRejectedValue(new SpotifyApiError('Not logged in', 401));
    const { result } = renderHook(() => useSpotifyPlayer());
    await act(async () => {
      await result.current.retryPlayback();
    });
    expect(result.current.error).toBe('Not logged in');
    expect(result.current.isAuthenticated).toBe(false);
    expect(result.current.playbackState).toBeNull();
  });

  it('togglePlay pauses when playing and refreshes playback', async () => {
    mocks.api.getPlaybackState.mockResolvedValue(playing);
    const { result } = renderHook(() => useSpotifyPlayer());
    await load(result);

    let ok;
    await act(async () => {
      ok = await result.current.togglePlay();
    });
    expect(ok).toBe(true);
    expect(mocks.api.pause).toHaveBeenCalledTimes(1);
  });

  it('togglePlay flips the button at once and keeps it there while Spotify still reports the old state', async () => {
    mocks.api.getPlaybackState.mockResolvedValue(playing);
    let finishCommand = () => {};
    mocks.api.pause.mockImplementation(() => new Promise(resolve => (finishCommand = () => resolve(undefined))));
    const { result } = renderHook(() => useSpotifyPlayer());
    await load(result);

    let pending: Promise<boolean> | undefined;
    act(() => {
      pending = result.current.togglePlay();
    });
    // Flipped before Spotify has answered.
    expect(result.current.playbackState?.is_playing).toBe(false);
    // A second press while the first is in flight sends nothing.
    let second;
    await act(async () => {
      second = await result.current.togglePlay();
    });
    expect(second).toBe(false);
    expect(mocks.api.pause).toHaveBeenCalledTimes(1);

    await act(async () => {
      finishCommand();
      await pending;
    });
    // The read after the command still says "playing" (Spotify lags); the button keeps "paused".
    expect(result.current.playbackState?.is_playing).toBe(false);
    await act(async () => {
      await result.current.refreshPlayback();
    });
    expect(result.current.playbackState?.is_playing).toBe(false);

    // The next press plays again, as the button shows.
    mocks.api.pause.mockResolvedValue(undefined);
    await act(async () => {
      await result.current.togglePlay();
    });
    expect(mocks.api.play).toHaveBeenCalledTimes(1);
  });

  it('togglePlay goes back to what Spotify says once it agrees or the hold runs out', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      let isPlaying = true;
      mocks.api.getPlaybackState.mockImplementation(() =>
        Promise.resolve({ is_playing: isPlaying, device: { id: 'd' } })
      );
      const { result } = renderHook(() => useSpotifyPlayer());
      await load(result);
      await act(async () => {
        await result.current.togglePlay();
      });
      expect(result.current.playbackState?.is_playing).toBe(false);

      // Spotify catches up, then something else starts playback: the button follows Spotify again.
      isPlaying = false;
      await act(async () => {
        await result.current.refreshPlayback();
      });
      isPlaying = true;
      await act(async () => {
        await result.current.refreshPlayback();
      });
      expect(result.current.playbackState?.is_playing).toBe(true);

      // A hold that nobody ever confirms ends after a few seconds.
      await act(async () => {
        await result.current.togglePlay();
      });
      vi.setSystemTime(Date.now() + 6000);
      await act(async () => {
        await result.current.refreshPlayback();
      });
      expect(result.current.playbackState?.is_playing).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('a failed play or pause puts the button back and reports the error', async () => {
    mocks.api.getPlaybackState.mockResolvedValue(playing);
    mocks.api.pause.mockRejectedValue(new Error('Spotify denied this action.'));
    const { result } = renderHook(() => useSpotifyPlayer());
    await load(result);

    let ok;
    await act(async () => {
      ok = await result.current.togglePlay();
    });
    expect(ok).toBe(false);
    expect(result.current.playbackState?.is_playing).toBe(true);
    expect(result.current.error).toBe('Spotify denied this action.');
    // And a failed command does not keep later presses blocked.
    mocks.api.pause.mockResolvedValue(undefined);
    await act(async () => {
      ok = await result.current.togglePlay();
    });
    expect(ok).toBe(true);
  });

  it('records command failures as an action error that can be cleared', async () => {
    mocks.api.getPlaybackState.mockResolvedValue({ is_playing: false, device: { id: 'd' } });
    mocks.api.next.mockRejectedValue(new Error('No active device'));
    const { result } = renderHook(() => useSpotifyPlayer());
    await load(result);

    let ok;
    await act(async () => {
      ok = await result.current.nextTrack();
    });
    expect(ok).toBe(false);
    expect(result.current.error).toBe('No active device');
    act(() => result.current.clearError());
    expect(result.current.error).toBeNull();
  });

  it('skips ahead one song at a time and stops at the first skip that fails', async () => {
    mocks.api.getPlaybackState.mockResolvedValue(playing);
    mocks.api.next.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('No active device'));
    const { result } = renderHook(() => useSpotifyPlayer());
    await load(result);
    let ok;
    await act(async () => {
      ok = await result.current.skipAhead(3);
    });
    expect(ok).toBe(false);
    expect(mocks.api.next).toHaveBeenCalledTimes(2);

    mocks.api.next.mockReset();
    mocks.api.next.mockResolvedValue(undefined);
    await act(async () => {
      ok = await result.current.skipAhead(3);
    });
    expect(ok).toBe(true);
    expect(mocks.api.next).toHaveBeenCalledTimes(3);
  });

  it.each([
    [401, 'sign-in'],
    [403, 'settings'],
    [404, 'choose-speaker'],
    [429, 'wait'],
    [502, 'refresh']
  ] as const)('offers the appropriate recovery for HTTP %s', async (status, recovery) => {
    mocks.api.getPlaybackState.mockResolvedValue(playing);
    mocks.api.next.mockRejectedValue(new SpotifyApiError('Playback rejected', status));
    const { result } = renderHook(() => useSpotifyPlayer());
    await load(result);
    await act(async () => {
      await result.current.nextTrack();
    });
    expect(result.current.problem).toEqual({ message: 'Playback rejected', recovery });
  });

  it('says what is wrong in its own words, as they go in the health report and Spotify’s could name the song', async () => {
    mocks.api.getPlaybackState.mockResolvedValue(playing);
    mocks.api.next.mockRejectedValue(new SpotifyApiError('Refused.', 403, 0, 0, 'Cannot skip Dancing Queen'));
    const { result } = renderHook(() => useSpotifyPlayer());
    await load(result);
    await act(async () => {
      await result.current.nextTrack();
    });
    expect(result.current.error).toBe('Refused.');
  });

  it('refreshes without resending a skip whose reply was uncertain', async () => {
    mocks.api.getPlaybackState.mockResolvedValue(playing);
    mocks.api.next.mockRejectedValueOnce(new Error('Reply lost'));
    const { result } = renderHook(() => useSpotifyPlayer());
    await load(result);
    await act(async () => {
      await result.current.nextTrack();
    });
    expect(result.current.error).toBe('Reply lost');
    const queueVersion = result.current.queueVersion;
    await act(async () => {
      expect(await result.current.retryPlayback()).toBe(true);
    });
    expect(mocks.api.next).toHaveBeenCalledOnce();
    expect(result.current.error).toBeNull();
    expect(result.current.queueVersion).toBe(queueVersion + 1);
  });

  it('keeps refresh failures explicit and recovers on a successful retry', async () => {
    mocks.api.getPlaybackState.mockRejectedValueOnce(new Error('Connection down')).mockResolvedValue(playing);
    const { result } = renderHook(() => useSpotifyPlayer());
    await act(async () => {
      expect(await result.current.retryPlayback()).toBe(false);
    });
    expect(result.current.error).toBe('Connection down');
    mocks.api.getPlaybackState.mockRejectedValueOnce(new Error('Still down'));
    await act(async () => {
      expect(await result.current.retryPlayback()).toBe(false);
    });
    expect(result.current.error).toBe('Still down');
    await act(async () => {
      expect(await result.current.retryPlayback()).toBe(true);
    });
    expect(result.current.error).toBeNull();
  });

  it('does not retain a network action error after a playback read confirms recovery', async () => {
    mocks.api.getPlaybackState.mockResolvedValue(playing);
    mocks.api.next.mockRejectedValue(new SpotifyApiError(NETWORK_ERROR_MESSAGE));
    const { result } = renderHook(() => useSpotifyPlayer());
    await load(result);
    await act(async () => {
      await result.current.nextTrack();
    });
    expect(result.current.error).toBe(NETWORK_ERROR_MESSAGE);
    await act(async () => {
      await result.current.refreshPlayback();
    });
    expect(result.current.error).toBeNull();
  });

  it('respects Retry-After during refreshes and commands, then recovers without resending the failed skip', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      mocks.api.getPlaybackState.mockResolvedValue(playing);
      mocks.api.next.mockRejectedValueOnce(new SpotifyApiError('Slow down', 429, 30));
      const { result } = renderHook(() => useSpotifyPlayer());
      await load(result);
      await act(async () => {
        await result.current.nextTrack();
      });
      const reads = mocks.api.getPlaybackState.mock.calls.length;
      await act(async () => {
        expect(await result.current.retryPlayback()).toBe(false);
      });
      expect(mocks.api.getPlaybackState).toHaveBeenCalledTimes(reads);
      expect(result.current.problem?.recovery).toBe('wait');
      await act(async () => {
        expect(await result.current.previousTrack()).toBe(false);
      });
      expect(mocks.api.previous).not.toHaveBeenCalled();
      vi.setSystemTime(Date.now() + 30_000);
      await act(async () => {
        expect(await result.current.retryPlayback()).toBe(true);
      });
      expect(result.current.error).toBeNull();
      expect(mocks.api.next).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
  });

  it('sends previous, rounds seek and converts volume to a percentage', async () => {
    mocks.api.getPlaybackState.mockResolvedValue({ device: { id: 'd' } });
    const { result } = renderHook(() => useSpotifyPlayer());
    await load(result);

    await act(async () => {
      await result.current.previousTrack();
      await result.current.seek(1234.6);
      await result.current.setVolume(0.456);
    });
    expect(mocks.api.previous).toHaveBeenCalledTimes(1);
    expect(mocks.api.seek).toHaveBeenCalledWith(1235);
    expect(mocks.api.setVolume).toHaveBeenCalledWith(46);
  });

  it('sends a dragged seek or volume at most every 300 ms, one at a time, and reads the state once after', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    try {
      mocks.api.getPlaybackState.mockResolvedValue({ device: { id: 'd', volume_percent: 50 } });
      const { result } = renderHook(() => useSpotifyPlayer());
      await load(result);
      const reads = mocks.api.getPlaybackState.mock.calls.length;
      // A seek that takes 500 ms to answer: nothing else is sent meanwhile.
      mocks.api.seek.mockImplementation(() => new Promise(resolve => setTimeout(resolve, 500)));
      const done: Promise<boolean>[] = [];
      // 50 steps of a drag, 10 ms apart.
      for (let step = 0; step < 50; step++) {
        act(() => {
          done.push(result.current.seek(step * 1000));
        });
        // eslint-disable-next-line no-await-in-loop -- each step comes after the one before
        await act(() => vi.advanceTimersByTimeAsync(10));
      }
      // The progress shows the last step at once.
      expect(result.current.playbackState?.progress_ms).toBe(49_000);
      await act(() => vi.advanceTimersByTimeAsync(2000));
      expect(await Promise.all(done)).toEqual(Array.from({ length: 50 }, () => true));
      // The first at once, the next when it has been answered; the last step is always sent.
      expect(mocks.api.seek.mock.calls).toEqual([[0], [49_000]]);
      expect(mocks.api.getPlaybackState.mock.calls).toHaveLength(reads + 1);

      for (const volume of [0.1, 0.2, 0.3]) {
        act(() => {
          void result.current.setVolume(volume);
        });
      }
      await act(async () => {});
      expect(result.current.playbackState?.device?.volume_percent).toBe(30);
      await act(() => vi.advanceTimersByTimeAsync(299));
      expect(mocks.api.setVolume.mock.calls).toEqual([[10]]);
      await act(() => vi.advanceTimersByTimeAsync(1));
      expect(mocks.api.setVolume.mock.calls).toEqual([[10], [30]]);
      await act(() => vi.advanceTimersByTimeAsync(2000));
      expect(mocks.api.getPlaybackState.mock.calls).toHaveLength(reads + 2);
    } finally {
      vi.useRealTimers();
    }
  });

  describe('shuffle and repeat', () => {
    const before = { device: { id: 'd' }, shuffle_state: false, repeat_state: 'track' };
    const start = async () => {
      mocks.api.getPlaybackState.mockReset();
      mocks.api.getPlaybackState.mockResolvedValue(before);
      const hook = renderHook(() => useSpotifyPlayer());
      await load(hook.result);
      return hook;
    };

    it('send the change and show it at once, before Spotify reports it', async () => {
      const { result } = await start();
      // Spotify goes on reporting the old settings, as it does for a moment after a change.
      await act(async () => {
        expect(await result.current.toggleShuffle()).toBe(true);
        expect(await result.current.cycleRepeat()).toBe(true);
      });
      expect(mocks.api.setShuffle).toHaveBeenCalledWith(true);
      expect(mocks.api.setRepeat).toHaveBeenCalledWith('off');
      expect(result.current.playbackState).toMatchObject({ shuffle_state: true, repeat_state: 'off' });
    });

    it('show the change from the moment of the tap, while the command is still on its way', async () => {
      const { result } = await start();
      const sent = deferred<undefined>();
      mocks.api.setShuffle.mockReturnValue(sent.promise);
      let tap: Promise<boolean> | undefined;
      act(() => {
        tap = result.current.toggleShuffle();
      });
      expect(result.current.playbackState?.shuffle_state).toBe(true);
      sent.resolve(undefined);
      await act(async () => {
        await tap;
      });
    });

    it('hold the change against a read that predates it, until Spotify agrees', async () => {
      const { result } = await start();
      await act(async () => {
        await result.current.toggleShuffle();
        await result.current.refreshPlayback();
      });
      expect(result.current.playbackState?.shuffle_state).toBe(true);

      // Spotify catches up: the hold ends, and a change made elsewhere afterwards is shown.
      mocks.api.getPlaybackState.mockResolvedValue({ ...before, shuffle_state: true });
      await act(async () => result.current.refreshPlayback());
      expect(result.current.playbackState?.shuffle_state).toBe(true);
      mocks.api.getPlaybackState.mockResolvedValue({ ...before, shuffle_state: false });
      await act(async () => result.current.refreshPlayback());
      expect(result.current.playbackState?.shuffle_state).toBe(false);
    });

    it('stop holding a change Spotify never reports, after a few seconds', async () => {
      vi.useFakeTimers({ toFake: ['Date'] });
      try {
        const { result } = await start();
        await act(async () => {
          await result.current.cycleRepeat();
        });
        expect(result.current.playbackState?.repeat_state).toBe('off');
        vi.setSystemTime(Date.now() + 6000);
        await act(async () => result.current.refreshPlayback());
        expect(result.current.playbackState?.repeat_state).toBe('track');
      } finally {
        vi.useRealTimers();
      }
    });

    it('cycle repeat from what the last tap showed, not from what Spotify last said', async () => {
      const { result } = await start();
      await act(async () => {
        await result.current.cycleRepeat();
      });
      await act(async () => {
        await result.current.cycleRepeat();
      });
      expect(mocks.api.setRepeat.mock.calls).toEqual([['off'], ['context']]);
      expect(result.current.playbackState?.repeat_state).toBe('context');
    });
  });

  it('reports the error when Spotify refuses a shuffle change', async () => {
    mocks.api.getPlaybackState.mockReturnValue(new Promise(() => {}));
    mocks.api.getPlaybackState.mockResolvedValueOnce({ device: { id: 'd' } });
    mocks.api.setShuffle.mockRejectedValue(new SpotifyApiError('Refused', 403));
    const { result } = renderHook(() => useSpotifyPlayer());
    await load(result);

    await act(async () => {
      expect(await result.current.toggleShuffle()).toBe(false);
    });
    expect(result.current.error).toBe('Refused');
  });

  it('puts shuffle and repeat back when Spotify refuses the change', async () => {
    mocks.api.getPlaybackState.mockResolvedValue({ device: { id: 'd' }, shuffle_state: false, repeat_state: 'track' });
    mocks.api.setShuffle.mockRejectedValue(new SpotifyApiError('Refused', 403));
    mocks.api.setRepeat.mockRejectedValue(new SpotifyApiError('Refused', 403));
    const { result } = renderHook(() => useSpotifyPlayer());
    await load(result);

    await act(async () => {
      expect(await result.current.toggleShuffle()).toBe(false);
      expect(await result.current.cycleRepeat()).toBe(false);
    });
    expect(result.current.playbackState).toMatchObject({ shuffle_state: false, repeat_state: 'track' });
  });

  it('drops the answer to which device took over once the kiosk player has been reconnected meanwhile', async () => {
    mocks.api.getDevices.mockResolvedValue({ devices: [{ id: 'soloist-1', name: RECORDED_DEVICE_NAME }] });
    const { result } = renderHook(() => useSpotifyPlayer());
    await act(async () => {});
    const socket = latestFakeSocket();
    socket.reply = frame =>
      (frame as { command?: unknown }).command === 'get_state' ? [authState(true), recordedNow(true)] : [];
    act(() => {
      socket.open();
      socket.receive({ type: 'bridge', connected: true });
    });
    await waitFor(() => expect(result.current.playbackState?.device?.id).toBe('soloist-1'));
    // Another device takes over, and Spotify is asked which; the answer comes after a reconnect.
    const answer = deferred<unknown>();
    mocks.api.getPlaybackState.mockReturnValue(answer.promise);
    act(() => socket.receive({ type: 'device_changed', is_active: false, device_name: RECORDED_DEVICE_NAME }));
    await waitFor(() => expect(mocks.api.getPlaybackState).toHaveBeenCalledOnce());
    act(() => result.current.reconnectPlayer());
    await act(async () => {
      answer.resolve({ ...playing, device: { id: 'phone', name: 'Phone' } });
      await answer.promise;
    });
    expect(result.current.playbackState?.device?.id).not.toBe('phone');
  });

  it('hands off to playback started elsewhere (a Sonos): clears an error and reads playback again', async () => {
    mocks.api.getPlaybackState.mockResolvedValue(playing);
    const { result } = renderHook(() => useSpotifyPlayer());
    await load(result);
    mocks.api.pause.mockRejectedValueOnce(new SpotifyApiError('No active device', 404));
    await act(async () => {
      await result.current.togglePlay();
    });
    expect(result.current.problem?.recovery).toBe('choose-speaker');
    const reads = mocks.api.getPlaybackState.mock.calls.length;
    await act(async () => {
      await result.current.handOff();
    });
    expect(result.current.problem).toBeNull();
    expect(mocks.api.getPlaybackState.mock.calls.length).toBeGreaterThan(reads);
  });

  it('hands off even when reading playback fails', async () => {
    mocks.api.getPlaybackState.mockResolvedValue(playing);
    const { result } = renderHook(() => useSpotifyPlayer());
    await load(result);
    mocks.api.getPlaybackState.mockRejectedValueOnce(new Error('offline'));
    await act(async () => {
      await expect(result.current.handOff()).resolves.toBeUndefined();
    });
  });

  it('transferPlayback rethrows after recording the error', async () => {
    mocks.api.getPlaybackState.mockResolvedValue({ device: { id: 'd' } });
    mocks.api.transferPlayback.mockRejectedValue(new Error('Transfer failed'));
    const { result } = renderHook(() => useSpotifyPlayer());
    await load(result);

    await act(async () => {
      await expect(result.current.transferPlayback('abc')).rejects.toThrow('Transfer failed');
    });
    expect(mocks.api.transferPlayback).toHaveBeenCalledWith('abc', false);
    expect(result.current.error).toBe('Transfer failed');
  });
});
