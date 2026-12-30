import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { setRuntimeConfig } from '../config/runtimeConfig';
import { peopleOnKiosk } from '../spotify/auth';
import { fetchSpotify, resetSpotifyRateLimit } from '../spotify/http';
import { getClientId } from '../spotify/settings';
import { deferred } from '../test/deferred';
import { setUpAgain } from '../countdown/setUpAgain';
import { canKeepSetup, setSetupKept } from '../countdown/testSetup';
import { getClaudeSetup } from '../utils/claudeSetup';
import { clearDebugLog, debugLog } from '../utils/debugLog';
import { HTTP_GROUPS } from '../utils/httpLog';
import DebugConsole from './DebugConsole';
import type { DebugStatus } from './DebugConsole';

/** Lets pending updates land. */
const settle = () => act(() => Promise.resolve());
const NO_STATUS: DebugStatus = { system: [], playback: [] };
/** Set up again from Account, which takes two taps. */
const startAsNewDevice = () => {
  fireEvent.click(screen.getByRole('button', { name: 'Account' }));
  fireEvent.click(screen.getByRole('button', { name: 'Tap for new device' }));
};

vi.mock('../countdown/setUpAgain', () => ({ setUpAgain: vi.fn() }));
vi.mock('../countdown/testSetup', () => ({
  canKeepSetup: vi.fn(() => false),
  isSetupKept: vi.fn(() => false),
  setSetupKept: vi.fn()
}));

describe('DebugConsole', () => {
  afterEach(() => {
    vi.useRealTimers();
    clearDebugLog();
    localStorage.clear();
    history.replaceState(null, '', '/');
  });

  it('renders nothing while closed', () => {
    render(<DebugConsole isOpen={false} onClose={vi.fn()} status={NO_STATUS} />);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('shows the status and the log newest first, live', () => {
    debugLog('info', 'sdk', 'first');
    render(
      <DebugConsole
        isOpen
        onClose={vi.fn()}
        status={{ system: [['Connection', 'Offline', true]], playback: [['Signed in', 'Yes']] }}
      />
    );
    const system = within(screen.getByRole('region', { name: 'System' }));
    expect(system.getByText('Connection').nextSibling).toHaveTextContent('Offline');
    expect(system.getByText('Offline')).toHaveClass('debug-reading-wrong');
    const playback = within(screen.getByRole('region', { name: 'Playback' }));
    expect(playback.getByText('Signed in').nextSibling).toHaveTextContent('Yes');
    expect(playback.getByText('Yes')).not.toHaveClass('debug-reading-wrong');
    act(() => {
      debugLog('error', 'player', 'second');
      debugLog('error', 'player', 'second');
    });
    const items = screen.getAllByRole('listitem');
    expect(items[0]).toHaveTextContent(/second.*×2/);
    expect(items[1]).toHaveTextContent('first');
  });

  it('switches HTTP call logging and its headers on and off, and remembers them', async () => {
    localStorage.removeItem('maxmix.httpLog');
    render(<DebugConsole isOpen onClose={vi.fn()} status={NO_STATUS} />);
    await settle();
    const recording = within(screen.getByRole('group', { name: 'Record HTTP' }));
    const pick = (name: string) => fireEvent.click(recording.getByRole('button', { name }));
    expect(recording.getByRole('button', { name: 'Off' })).toHaveAttribute('aria-pressed', 'true');
    pick('On');
    expect(localStorage.getItem('maxmix.httpLog')).toBe('calls');
    expect(recording.getByRole('button', { name: 'On' })).toHaveAttribute('aria-pressed', 'true');
    pick('With headers');
    expect(localStorage.getItem('maxmix.httpLog')).toBe('headers');
    pick('Off');
    expect(localStorage.getItem('maxmix.httpLog')).toBeNull();
  });

  it('turns Spotify polling on and off, and says when the quota has stopped it', async () => {
    localStorage.removeItem('maxmix.pollSpotify');
    render(<DebugConsole isOpen onClose={vi.fn()} status={NO_STATUS} />);
    await settle();
    const poll = screen.getByRole('checkbox', { name: 'Poll Spotify for updates' });
    expect(poll).toBeChecked();
    fireEvent.click(poll);
    expect(localStorage.getItem('maxmix.pollSpotify')).toBe('off');
    expect(poll).not.toBeChecked();
    fireEvent.click(poll);
    expect(localStorage.getItem('maxmix.pollSpotify')).toBeNull();
    expect(poll).toBeChecked();

    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(Response.json({ error: { reason: 'QUOTA_EXCEEDED' } }, { status: 429 }))
    );
    await act(() => fetchSpotify('https://api.spotify.com/v1/me/player', {}));
    expect(screen.getByText(/Stopped: Spotify’s quota is used up/)).toBeInTheDocument();
    vi.unstubAllGlobals();
    resetSpotifyRateLimit();
  });

  it('lists the kinds of call while logging is on, and mutes the ones that are unticked', async () => {
    localStorage.removeItem('maxmix.httpLog');
    localStorage.removeItem('maxmix.httpLogMuted');
    render(<DebugConsole isOpen onClose={vi.fn()} status={NO_STATUS} />);
    await settle();
    expect(screen.queryByText(/^Kinds/)).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'On' }));
    const total = HTTP_GROUPS.length;
    const summary = screen.getByRole('button', { name: `Kinds (${total} of ${total})` });
    expect(screen.queryByRole('checkbox', { name: /Spotify playback state/ })).not.toBeInTheDocument();
    fireEvent.click(summary);
    const playback = screen.getByRole('checkbox', { name: /Spotify playback state/ });
    expect(playback).toBeChecked();

    fireEvent.click(playback);
    expect(playback).not.toBeChecked();
    expect(localStorage.getItem('maxmix.httpLogMuted')).toBe('["spotify-playback"]');
    expect(summary).toHaveTextContent(`Kinds (${total - 1} of ${total})`);
    fireEvent.click(screen.getByRole('checkbox', { name: /Kiosk heartbeat/ }));
    expect(localStorage.getItem('maxmix.httpLogMuted')).toBe('["spotify-playback","kiosk-heartbeat"]');

    fireEvent.click(playback);
    expect(playback).toBeChecked();
    expect(localStorage.getItem('maxmix.httpLogMuted')).toBe('["kiosk-heartbeat"]');
  });

  it('remembers the muted kinds when the console is opened again', async () => {
    localStorage.setItem('maxmix.httpLog', 'calls');
    localStorage.setItem('maxmix.httpLogMuted', '["lyrics"]');
    render(<DebugConsole isOpen onClose={vi.fn()} status={NO_STATUS} />);
    fireEvent.click(screen.getByRole('button', { name: /^Kinds/ }));
    await settle();
    expect(screen.getByRole('checkbox', { name: /Lyrics/ })).not.toBeChecked();
    expect(screen.getByRole('checkbox', { name: /Everything else/ })).toBeChecked();
    localStorage.clear();
  });

  it('clears the log, reloads and closes', async () => {
    debugLog('info', 'sdk', 'something');
    const onClose = vi.fn();
    const onReload = vi.fn();
    render(<DebugConsole isOpen onClose={onClose} status={NO_STATUS} onReload={onReload} />);
    await settle();
    fireEvent.click(screen.getByRole('button', { name: /clear log/i }));
    expect(screen.getByText('Nothing logged since the page loaded.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /clear log/i })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: /reload page/i }));
    expect(onReload).toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Close debug console' }));
    expect(onClose).toHaveBeenCalled();
  });

  it('has the Pi keep the setup for testing where it can, and says so only when it does', async () => {
    const name = /Keep my setup for testing/;
    const { unmount } = render(<DebugConsole isOpen onClose={vi.fn()} status={NO_STATUS} />);
    expect(screen.queryByRole('checkbox', { name })).not.toBeInTheDocument();
    unmount();
    history.replaceState(null, '', '/?kiosk=1');
    vi.mocked(canKeepSetup).mockReturnValue(true);
    vi.mocked(setSetupKept).mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    render(<DebugConsole isOpen onClose={vi.fn()} status={NO_STATUS} />);
    const keep = screen.getByRole('checkbox', { name });
    fireEvent.click(keep);
    expect(setSetupKept).toHaveBeenLastCalledWith(true);
    expect(keep).toBeChecked();
    // The Pi did not delete it, so it is still kept.
    fireEvent.click(keep);
    expect(setSetupKept).toHaveBeenLastCalledWith(false);
    await waitFor(() => expect(keep).toBeChecked());
    vi.mocked(canKeepSetup).mockReturnValue(false);
    history.replaceState(null, '', '/');
  });

  it('goes through the setup again from a step, and says so when it can’t', async () => {
    const onReload = vi.fn();
    const { unmount } = render(<DebugConsole isOpen onClose={vi.fn()} status={NO_STATUS} onReload={onReload} />);
    expect(screen.queryByRole('region', { name: 'Setup wizard' })).not.toBeInTheDocument();
    unmount();
    history.replaceState(null, '', '/?kiosk=1');
    vi.mocked(canKeepSetup).mockReturnValue(true);
    vi.mocked(setUpAgain).mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    render(<DebugConsole isOpen onClose={vi.fn()} status={NO_STATUS} onReload={onReload} />);
    fireEvent.click(screen.getByRole('button', { name: 'Spotify' }));
    expect(screen.getByRole('button', { name: 'Phone' })).toBeDisabled();
    expect(await screen.findByRole('alert')).toHaveTextContent('No answer, so nothing has changed.');
    expect(onReload).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Pick in Spotify' }));
    expect(setUpAgain).toHaveBeenLastCalledWith('soloist_sign_in');
    await waitFor(() => expect(onReload).toHaveBeenCalled());
    vi.mocked(canKeepSetup).mockReturnValue(false);
    history.replaceState(null, '', '/');
  });

  it('on the kiosk, turns the setup with Claude on and off, and keeps it through a new setup', () => {
    const fetchMock = vi.fn<typeof fetch>(() => Promise.resolve(new Response(null, { status: 204 })));
    vi.stubGlobal('fetch', fetchMock);
    const { unmount } = render(<DebugConsole isOpen onClose={vi.fn()} status={NO_STATUS} />);
    expect(screen.queryByRole('checkbox', { name: 'Set up with Claude' })).not.toBeInTheDocument();
    unmount();

    history.replaceState(null, '', '/?kiosk=1');
    render(<DebugConsole isOpen onClose={vi.fn()} status={NO_STATUS} onReload={vi.fn()} />);
    const claude = screen.getByRole('checkbox', { name: 'Set up with Claude' });
    expect(claude).not.toBeChecked();
    fireEvent.click(claude);
    expect(claude).toBeChecked();
    startAsNewDevice();
    expect(getClaudeSetup()).toBe(true);
    fireEvent.click(claude);
    expect(getClaudeSetup()).toBe(false);
    // The Pi keeps it, for the page it serves next.
    expect(
      fetchMock.mock.calls.filter(([url]) => (url as string).endsWith('/setup/claude')).map(([, init]) => init?.body)
    ).toEqual(['{"on":true}', '{"on":false}']);
    vi.unstubAllGlobals();
    localStorage.clear();
    history.replaceState(null, '', '/');
  });

  /** A kiosk registered with countdown.build, with the console open; `onReload` is what starting from Account ends with. */
  function openOnRegisteredKiosk() {
    history.replaceState(null, '', '/?kiosk=1');
    setRuntimeConfig({ countdownApi: 'https://api.countdown.build' });
    localStorage.setItem('maxmix.deviceSecret', 'not-a-real-secret');
    localStorage.setItem('maxmix.deviceId', '0a1b2c3d4e5f');
    localStorage.setItem('maxmix.deviceConfig', '{}');
    const onReload = vi.fn();
    render(<DebugConsole isOpen onClose={vi.fn()} status={NO_STATUS} onReload={onReload} />);
    return onReload;
  }

  function leaveKiosk() {
    vi.unstubAllGlobals();
    setRuntimeConfig({});
    localStorage.clear();
    history.replaceState(null, '', '/');
  }

  it('on the kiosk, starting from Account forgets the device ID, secret and config and starts again', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(null, { status: 204 })));
    const onReload = openOnRegisteredKiosk();
    expect(screen.getByText('Device ID').nextSibling).toHaveTextContent('0a1b2c3d4e5f');
    startAsNewDevice();
    expect(localStorage.getItem('maxmix.deviceId')).toBeNull();
    expect(localStorage.getItem('maxmix.deviceSecret')).toBeNull();
    expect(localStorage.getItem('maxmix.deviceConfig')).toBeNull();
    await waitFor(() => {
      expect(onReload).toHaveBeenCalled();
    });
    leaveKiosk();
  });

  it("on the kiosk, starting from Account has the Pi forget the device's OAuth client before it starts again", async () => {
    const reset = deferred<Response>();
    const fetchMock = vi.fn((input: string) =>
      input.endsWith('/oauth/reset') ? reset.promise : Promise.resolve(new Response(null, { status: 404 }))
    );
    vi.stubGlobal('fetch', fetchMock);
    const onReload = openOnRegisteredKiosk();
    startAsNewDevice();
    await settle();
    expect(fetchMock).toHaveBeenCalledWith(
      'http://127.0.0.1:7341/oauth/reset',
      expect.objectContaining({
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ api: 'https://api.countdown.build' })
      })
    );
    // The page isn't loaded again, which would cut the request off, until the Pi has answered.
    expect(onReload).not.toHaveBeenCalled();
    reset.resolve(new Response(null, { status: 204 }));
    await waitFor(() => {
      expect(onReload).toHaveBeenCalled();
    });
    leaveKiosk();
  });

  it('on the kiosk, starting from Account forgets the active person, on the Pi too, and nobody else', async () => {
    const unpaired = deferred<Response>();
    const fetchMock = vi.fn((input: string) =>
      input.endsWith('/bluetooth/remove') ? unpaired.promise : Promise.resolve(new Response(null, { status: 204 }))
    );
    vi.stubGlobal('fetch', fetchMock);
    const onReload = openOnRegisteredKiosk();
    const person = (spotifyId: string) => ({
      spotifyId,
      name: spotifyId,
      refreshToken: `r-${spotifyId}`,
      phoneAddress: `phone of ${spotifyId}`
    });
    localStorage.setItem(
      'maxmix.people',
      JSON.stringify({ clientId: getClientId(), activeId: 'max', people: [person('max'), person('friend')] })
    );
    startAsNewDevice();
    await settle();
    // Their phone has to be unpaired before the setup looks for it: the Pi lists only phones it isn't paired with.
    expect(fetchMock).toHaveBeenCalledWith(
      'http://127.0.0.1:7341/bluetooth/remove',
      expect.objectContaining({ method: 'POST', body: JSON.stringify({ address: 'phone of max' }) })
    );
    expect(onReload).not.toHaveBeenCalled();
    unpaired.resolve(new Response(null, { status: 204 }));
    await waitFor(() => {
      expect(onReload).toHaveBeenCalled();
    });
    expect(peopleOnKiosk()).toMatchObject([{ spotifyId: 'friend', active: false, signedIn: true }]);
    expect(fetchMock).toHaveBeenCalledWith(
      'http://127.0.0.1:7341/soloist/forget',
      expect.objectContaining({ method: 'POST', body: JSON.stringify({ person: 'max' }) })
    );
    leaveKiosk();
  });

  it('on the kiosk, starting from Account starts again when the Pi cannot forget the client', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Failed to fetch')));
    const onReload = openOnRegisteredKiosk();
    startAsNewDevice();
    await waitFor(() => {
      expect(onReload).toHaveBeenCalled();
    });
    expect(localStorage.getItem('maxmix.deviceId')).toBeNull();
    leaveKiosk();
  });

  it.each([
    ['off', 'Off'],
    ['not-joined', 'Not joined'],
    ['waiting', 'Waiting for approval'],
    ['joined', 'Joined'],
    ['something-new', 'Unknown']
  ])('on the kiosk, says whether the Pi is on the tailnet: %s', async (state, words) => {
    history.replaceState(null, '', '/?kiosk=1');
    const fetchMock = vi.fn().mockResolvedValue(Response.json({ state }));
    vi.stubGlobal('fetch', fetchMock);
    render(<DebugConsole isOpen onClose={vi.fn()} status={NO_STATUS} />);
    await settle();
    expect(screen.getByText('Tailscale').nextSibling).toHaveTextContent(words);
    expect(fetchMock).toHaveBeenCalledWith('http://127.0.0.1:7341/tailscale/status', expect.anything());
    vi.unstubAllGlobals();
    localStorage.clear();
    history.replaceState(null, '', '/');
  });

  it('on the kiosk, Tailscale is unknown when the kiosk does not say; off the kiosk it is not asked', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 404 }));
    vi.stubGlobal('fetch', fetchMock);
    const { unmount } = render(<DebugConsole isOpen onClose={vi.fn()} status={NO_STATUS} />);
    await settle();
    expect(screen.queryByText('Tailscale')).not.toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
    unmount();

    history.replaceState(null, '', '/?kiosk=1');
    render(<DebugConsole isOpen onClose={vi.fn()} status={NO_STATUS} />);
    await settle();
    expect(screen.getByText('Tailscale').nextSibling).toHaveTextContent('Unknown');
    vi.unstubAllGlobals();
    localStorage.clear();
    history.replaceState(null, '', '/');
  });

  it('offers the setup, Bluetooth and Factory reset only on the kiosk', () => {
    render(<DebugConsole isOpen onClose={vi.fn()} status={NO_STATUS} />);
    expect(screen.getByText('Device ID').nextSibling).toHaveTextContent('Not registered');
    expect(screen.queryByRole('button', { name: 'Account' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /factory reset/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Bluetooth' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Bluetooth' })).not.toBeInTheDocument();
  });

  it('on the kiosk, resets the Pi on a second tap only', () => {
    vi.useFakeTimers();
    history.replaceState(null, '', '/?kiosk=1');
    const onFactoryReset = vi.fn();
    render(<DebugConsole isOpen onClose={vi.fn()} status={NO_STATUS} onFactoryReset={onFactoryReset} />);
    fireEvent.click(screen.getByRole('button', { name: 'Factory reset' }));
    expect(onFactoryReset).not.toHaveBeenCalled();
    // A first tap that is not followed up is forgotten.
    act(() => {
      vi.advanceTimersByTime(4000);
    });
    fireEvent.click(screen.getByRole('button', { name: 'Factory reset' }));
    fireEvent.click(screen.getByRole('button', { name: 'Tap again to reset' }));
    expect(onFactoryReset).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', { name: 'Factory reset' })).toBeInTheDocument();
    vi.useRealTimers();
    localStorage.clear();
    history.replaceState(null, '', '/');
  });

  /** A minute on, so that the lines a test writes are from after the log was last cleared, between the tests. */
  function aMinuteLater(): number {
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 60_000 });
    return Date.now();
  }

  /** A kiosk whose Pi answers its Bluetooth report with `log`, with the console open. */
  async function openWithBluetoothLog(log: readonly { id: number; time: number; message: string }[]) {
    history.replaceState(null, '', '/?kiosk=1');
    const fetchMock = vi.fn((input: string, init?: RequestInit) =>
      Promise.resolve(
        input.endsWith('/bluetooth/monitor') && init?.method !== 'POST'
          ? Response.json({ log })
          : new Response(null, { status: init?.method === 'POST' ? 500 : 404 })
      )
    );
    vi.stubGlobal('fetch', fetchMock);
    render(<DebugConsole isOpen onClose={vi.fn()} status={NO_STATUS} />);
    await screen.findByText('Unpaired nearby');
    return fetchMock;
  }
  const lines = () =>
    screen.queryAllByRole('listitem').map(item => item.querySelector('.debug-entry-message')?.textContent);

  it('on the kiosk, has the Pi’s Bluetooth log in with its own by time, and clears both', async () => {
    const now = aMinuteLater();
    debugLog('info', 'player', 'older', now - 3000);
    debugLog('info', 'player', 'newer', now - 1000);
    await openWithBluetoothLog([{ id: 1, time: now - 2000, message: 'Heard a phone' }]);
    expect(screen.queryByRole('tab')).not.toBeInTheDocument();
    expect(lines()).toEqual(['newer', 'Heard a phone', 'older']);
    fireEvent.click(screen.getByRole('button', { name: 'Clear log' }));
    expect(screen.getByText('Nothing logged since the page loaded.')).toBeInTheDocument();
    leaveKiosk();
  });

  it('shows only the problems, the HTTP calls or the Bluetooth lines', async () => {
    const now = aMinuteLater();
    debugLog('info', 'http', 'a call', now - 4000);
    debugLog('warn', 'sonos', 'a warning', now - 3000);
    debugLog('info', 'player', 'ready', now - 2000);
    await openWithBluetoothLog([{ id: 1, time: now - 1000, message: 'Heard a phone' }]);
    const show = within(screen.getByRole('group', { name: 'Lines to show' }));
    const pick = (name: string) => fireEvent.click(show.getByRole('button', { name }));
    pick('Problems');
    expect(lines()).toEqual(['a warning']);
    pick('HTTP');
    expect(lines()).toEqual(['a call']);
    pick('Bluetooth');
    expect(lines()).toEqual(['Heard a phone']);
    pick('Everything');
    expect(lines()).toHaveLength(4);
    act(() => clearDebugLog());
    act(() => debugLog('info', 'player', 'fine'));
    pick('Problems');
    expect(screen.getByText('No lines of this kind.')).toBeInTheDocument();
    leaveKiosk();
  });

  it('has the Pi record unpaired devices, and when the Pi refuses unticks it and logs why', async () => {
    const fetchMock = await openWithBluetoothLog([]);
    const unpaired = screen.getByRole('checkbox', { name: 'Record unpaired Bluetooth' });
    fireEvent.click(unpaired);
    expect(unpaired).toBeChecked();
    expect(fetchMock).toHaveBeenCalledWith(
      'http://127.0.0.1:7341/bluetooth/monitor',
      expect.objectContaining({ method: 'POST', body: JSON.stringify({ verbose: true }) })
    );
    await waitFor(() => expect(unpaired).not.toBeChecked());
    expect(lines()).toEqual(['Unpaired devices: The kiosk refused that (500).']);
    leaveKiosk();
  });
});
