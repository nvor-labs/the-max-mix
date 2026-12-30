import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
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

vi.mock('./BluetoothDebug', () => ({ default: () => <p>The Pi’s Bluetooth</p> }));

/** Lets pending updates land. */
const settle = () => act(() => Promise.resolve());
const showStatus = () => fireEvent.click(screen.getByRole('button', { name: 'Status' }));

vi.mock('../countdown/setUpAgain', () => ({ setUpAgain: vi.fn() }));
vi.mock('../countdown/testSetup', () => ({
  canKeepSetup: vi.fn(() => false),
  isSetupKept: vi.fn(() => false),
  setSetupKept: vi.fn()
}));

describe('DebugConsole', () => {
  afterEach(() => clearDebugLog());

  it('renders nothing while closed', () => {
    render(<DebugConsole isOpen={false} onClose={vi.fn()} status={[]} />);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('shows the status and the log newest first, live', () => {
    debugLog('info', 'sdk', 'first');
    render(<DebugConsole isOpen onClose={vi.fn()} status={[['Signed in', 'Yes']]} />);
    expect(screen.queryByText('Signed in')).not.toBeInTheDocument();
    showStatus();
    expect(screen.getByText('Signed in').nextSibling).toHaveTextContent('Yes');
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
    render(<DebugConsole isOpen onClose={vi.fn()} status={[]} />);
    await settle();
    const calls = screen.getByRole('checkbox', { name: 'Log every HTTP call and response' });
    const headers = screen.getByRole('checkbox', { name: 'Include headers' });
    expect(calls).not.toBeChecked();
    expect(headers).toBeDisabled();
    fireEvent.click(calls);
    expect(localStorage.getItem('maxmix.httpLog')).toBe('calls');
    expect(headers).toBeEnabled();
    fireEvent.click(headers);
    expect(localStorage.getItem('maxmix.httpLog')).toBe('headers');
    fireEvent.click(headers);
    expect(localStorage.getItem('maxmix.httpLog')).toBe('calls');
    fireEvent.click(calls);
    expect(localStorage.getItem('maxmix.httpLog')).toBeNull();
  });

  it('turns Spotify polling on and off, and says when the quota has stopped it', async () => {
    localStorage.removeItem('maxmix.pollSpotify');
    render(<DebugConsole isOpen onClose={vi.fn()} status={[]} />);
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
    render(<DebugConsole isOpen onClose={vi.fn()} status={[]} />);
    await settle();
    expect(screen.queryByText(/Calls to log/)).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('checkbox', { name: 'Log every HTTP call and response' }));
    const total = HTTP_GROUPS.length;
    const summary = screen.getByRole('button', { name: `Calls to log (${total} of ${total})` });
    expect(screen.queryByRole('checkbox', { name: /Spotify playback state/ })).not.toBeInTheDocument();
    fireEvent.click(summary);
    const playback = screen.getByRole('checkbox', { name: /Spotify playback state/ });
    expect(playback).toBeChecked();

    fireEvent.click(playback);
    expect(playback).not.toBeChecked();
    expect(localStorage.getItem('maxmix.httpLogMuted')).toBe('["spotify-playback"]');
    expect(summary).toHaveTextContent(`Calls to log (${total - 1} of ${total})`);
    fireEvent.click(screen.getByRole('checkbox', { name: /Kiosk heartbeat/ }));
    expect(localStorage.getItem('maxmix.httpLogMuted')).toBe('["spotify-playback","kiosk-heartbeat"]');

    fireEvent.click(playback);
    expect(playback).toBeChecked();
    expect(localStorage.getItem('maxmix.httpLogMuted')).toBe('["kiosk-heartbeat"]');
  });

  it('remembers the muted kinds when the console is opened again', async () => {
    localStorage.setItem('maxmix.httpLog', 'calls');
    localStorage.setItem('maxmix.httpLogMuted', '["lyrics"]');
    render(<DebugConsole isOpen onClose={vi.fn()} status={[]} />);
    fireEvent.click(screen.getByRole('button', { name: /Calls to log/ }));
    await settle();
    expect(screen.getByRole('checkbox', { name: /Lyrics/ })).not.toBeChecked();
    expect(screen.getByRole('checkbox', { name: /Everything else/ })).toBeChecked();
    localStorage.clear();
  });

  it('clears the log, reloads and closes', async () => {
    debugLog('info', 'sdk', 'something');
    const onClose = vi.fn();
    const onReload = vi.fn();
    render(<DebugConsole isOpen onClose={onClose} status={[]} onReload={onReload} />);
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
    const { unmount } = render(<DebugConsole isOpen onClose={vi.fn()} status={[]} />);
    expect(screen.queryByRole('checkbox', { name })).not.toBeInTheDocument();
    unmount();
    vi.mocked(canKeepSetup).mockReturnValue(true);
    vi.mocked(setSetupKept).mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    render(<DebugConsole isOpen onClose={vi.fn()} status={[]} />);
    const keep = screen.getByRole('checkbox', { name });
    fireEvent.click(keep);
    expect(setSetupKept).toHaveBeenLastCalledWith(true);
    expect(keep).toBeChecked();
    // The Pi did not delete it, so it is still kept.
    fireEvent.click(keep);
    expect(setSetupKept).toHaveBeenLastCalledWith(false);
    await waitFor(() => expect(keep).toBeChecked());
    vi.mocked(canKeepSetup).mockReturnValue(false);
  });

  it('goes through the setup again from a step, and says so when it can’t', async () => {
    const onReload = vi.fn();
    const { unmount } = render(<DebugConsole isOpen onClose={vi.fn()} status={[]} onReload={onReload} />);
    expect(screen.queryByRole('group', { name: 'Set up again from' })).not.toBeInTheDocument();
    unmount();
    vi.mocked(canKeepSetup).mockReturnValue(true);
    vi.mocked(setUpAgain).mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    render(<DebugConsole isOpen onClose={vi.fn()} status={[]} onReload={onReload} />);
    fireEvent.click(screen.getByRole('button', { name: 'Spotify' }));
    expect(screen.getByRole('button', { name: 'Phone' })).toBeDisabled();
    expect(await screen.findByRole('alert')).toHaveTextContent('No answer, so nothing has changed.');
    expect(onReload).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Pick in Spotify' }));
    expect(setUpAgain).toHaveBeenLastCalledWith('soloist_sign_in');
    await waitFor(() => expect(onReload).toHaveBeenCalled());
    vi.mocked(canKeepSetup).mockReturnValue(false);
  });

  it('on the kiosk, turns the setup with Claude on and off, and keeps it through Register again', () => {
    const fetchMock = vi.fn<typeof fetch>(() => Promise.resolve(new Response(null, { status: 204 })));
    vi.stubGlobal('fetch', fetchMock);
    const { unmount } = render(<DebugConsole isOpen onClose={vi.fn()} status={[]} />);
    expect(screen.queryByRole('checkbox', { name: 'Set up with Claude' })).not.toBeInTheDocument();
    unmount();

    history.replaceState(null, '', '/?kiosk=1');
    render(<DebugConsole isOpen onClose={vi.fn()} status={[]} onReload={vi.fn()} />);
    const claude = screen.getByRole('checkbox', { name: 'Set up with Claude' });
    expect(claude).not.toBeChecked();
    fireEvent.click(claude);
    expect(claude).toBeChecked();
    fireEvent.click(screen.getByRole('button', { name: /register again/i }));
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

  /** A kiosk registered with countdown.build, with the console open; `onReload` is what Register again ends with. */
  function openOnRegisteredKiosk() {
    history.replaceState(null, '', '/?kiosk=1');
    setRuntimeConfig({ countdownApi: 'https://api.countdown.build' });
    localStorage.setItem('maxmix.deviceSecret', 'not-a-real-secret');
    localStorage.setItem('maxmix.deviceId', '0a1b2c3d4e5f');
    localStorage.setItem('maxmix.deviceConfig', '{}');
    const onReload = vi.fn();
    render(<DebugConsole isOpen onClose={vi.fn()} status={[]} onReload={onReload} />);
    return onReload;
  }

  function leaveKiosk() {
    vi.unstubAllGlobals();
    setRuntimeConfig({});
    localStorage.clear();
    history.replaceState(null, '', '/');
  }

  it('on the kiosk, Register again forgets the device ID, secret and config and starts again', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(null, { status: 204 })));
    const onReload = openOnRegisteredKiosk();
    showStatus();
    expect(screen.getByText('Device ID').nextSibling).toHaveTextContent('0a1b2c3d4e5f');
    fireEvent.click(screen.getByRole('button', { name: /register again/i }));
    expect(localStorage.getItem('maxmix.deviceId')).toBeNull();
    expect(localStorage.getItem('maxmix.deviceSecret')).toBeNull();
    expect(localStorage.getItem('maxmix.deviceConfig')).toBeNull();
    await waitFor(() => {
      expect(onReload).toHaveBeenCalled();
    });
    leaveKiosk();
  });

  it("on the kiosk, Register again has the Pi forget the device's OAuth client before it starts again", async () => {
    const reset = deferred<Response>();
    const fetchMock = vi.fn((input: string) =>
      input.endsWith('/oauth/reset') ? reset.promise : Promise.resolve(new Response(null, { status: 404 }))
    );
    vi.stubGlobal('fetch', fetchMock);
    const onReload = openOnRegisteredKiosk();
    fireEvent.click(screen.getByRole('button', { name: /register again/i }));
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

  it('on the kiosk, Register again forgets the active person, on the Pi too, and nobody else', async () => {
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
    fireEvent.click(screen.getByRole('button', { name: /register again/i }));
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

  it('on the kiosk, Register again starts again when the Pi cannot forget the client', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Failed to fetch')));
    const onReload = openOnRegisteredKiosk();
    fireEvent.click(screen.getByRole('button', { name: /register again/i }));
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
    render(<DebugConsole isOpen onClose={vi.fn()} status={[]} />);
    await settle();
    showStatus();
    expect(screen.getByText('Tailscale').nextSibling).toHaveTextContent(words);
    expect(fetchMock).toHaveBeenCalledWith('http://127.0.0.1:7341/tailscale/status', expect.anything());
    vi.unstubAllGlobals();
    localStorage.clear();
    history.replaceState(null, '', '/');
  });

  it('on the kiosk, Tailscale is unknown when the kiosk does not say; off the kiosk it is not asked', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 404 }));
    vi.stubGlobal('fetch', fetchMock);
    const { unmount } = render(<DebugConsole isOpen onClose={vi.fn()} status={[]} />);
    await settle();
    showStatus();
    expect(screen.queryByText('Tailscale')).not.toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
    unmount();

    history.replaceState(null, '', '/?kiosk=1');
    render(<DebugConsole isOpen onClose={vi.fn()} status={[]} />);
    await settle();
    expect(screen.getByText('Tailscale').nextSibling).toHaveTextContent('Unknown');
    vi.unstubAllGlobals();
    localStorage.clear();
    history.replaceState(null, '', '/');
  });

  it('offers Register again and Factory reset only on the kiosk', () => {
    render(<DebugConsole isOpen onClose={vi.fn()} status={[]} />);
    showStatus();
    expect(screen.getByText('Device ID').nextSibling).toHaveTextContent('Not registered');
    expect(screen.queryByRole('button', { name: /register again/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /factory reset/i })).not.toBeInTheDocument();
  });

  it('on the kiosk, resets the Pi on a second tap only', () => {
    vi.useFakeTimers();
    history.replaceState(null, '', '/?kiosk=1');
    const onFactoryReset = vi.fn();
    render(<DebugConsole isOpen onClose={vi.fn()} status={[]} onFactoryReset={onFactoryReset} />);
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

  it('remembers whether the status was left open', () => {
    localStorage.removeItem('maxmix.debugStatusOpen');
    const { unmount } = render(<DebugConsole isOpen onClose={vi.fn()} status={[['Signed in', 'Yes']]} />);
    expect(screen.getByRole('button', { name: 'Status' })).toHaveAttribute('aria-expanded', 'false');
    showStatus();
    expect(screen.getByRole('button', { name: 'Status' })).toHaveAttribute('aria-expanded', 'true');
    unmount();
    render(<DebugConsole isOpen onClose={vi.fn()} status={[['Signed in', 'Yes']]} />);
    expect(screen.getByText('Signed in')).toBeInTheDocument();
    showStatus();
    expect(localStorage.getItem('maxmix.debugStatusOpen')).toBeNull();
  });

  it('on the kiosk, shows Bluetooth on a tab of its own in place of the log', () => {
    history.replaceState(null, '', '/?kiosk=1');
    debugLog('info', 'sdk', 'something');
    render(<DebugConsole isOpen onClose={vi.fn()} status={[]} />);
    expect(screen.getByRole('tab', { name: 'Log' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.queryByText('The Pi’s Bluetooth')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('tab', { name: 'Bluetooth' }));
    expect(screen.getByRole('tabpanel', { name: 'Bluetooth' })).toHaveTextContent('The Pi’s Bluetooth');
    expect(screen.queryByText('something')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /clear log/i })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('tab', { name: 'Log' }));
    expect(screen.getByText('something')).toBeInTheDocument();
    localStorage.clear();
    history.replaceState(null, '', '/');
  });

  it('has no tabs off the kiosk', () => {
    render(<DebugConsole isOpen onClose={vi.fn()} status={[]} />);
    expect(screen.queryByRole('tablist')).not.toBeInTheDocument();
  });
});
