import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import { FakeWebSocket, latestFakeSocket, resetFakeSockets } from '../test/fakeWebSocket';
import userEvent from '../test/user';
import { useKioskUpdate } from '../hooks/useKioskUpdate';
import KioskSystem from './KioskSystem';
import RestartCountdown from './RestartCountdown';

/** The settings section and the restart countdown, wired to one update the way TabletView wires them. */
function Harness() {
  const update = useKioskUpdate(true);
  return (
    <>
      <KioskSystem update={update} />
      {update.countdown && <RestartCountdown onRestart={update.restartNow} onNotNow={update.notNow} />}
    </>
  );
}

const kiosk = vi.hoisted(() => ({
  piVersion: vi.fn(),
  isRelease: (ref: string) => /^v\d/.test(ref),
  restartKiosk: vi.fn(),
  rebootPi: vi.fn(),
  getDismissedOffer: vi.fn<() => number | null>(() => null),
  setDismissedOffer: vi.fn()
}));
vi.mock('../utils/kiosk', () => kiosk);
const debug = vi.hoisted(() => ({ debugLog: vi.fn() }));
vi.mock('../utils/debugLog', () => debug);

const running = '5a39e9a';
const STABLE = {
  channel: 'stable',
  current: `v1.12.0+${running}0`,
  installed: null,
  failed: null,
  busy: false,
  offeredAt: null
};
/** The kiosk service's answer to GET /update/status from now on; null for a service that does not answer. */
const status = (body: Record<string, unknown> | null) => {
  const fetch = vi.fn(() =>
    body ? Promise.resolve(Response.json({ ...STABLE, ...body })) : Promise.reject(new TypeError('Failed to fetch'))
  );
  vi.stubGlobal('fetch', fetch);
  return fetch;
};
const flush = () => act(async () => {});
const check = () => screen.getByRole('button', { name: 'Check for updates', hidden: true });
const countdown = () => screen.queryByRole('dialog', { name: 'Restarting to update', hidden: true });
const statusLine = () => screen.getByRole('status', { hidden: true });

describe('KioskSystem', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetFakeSockets();
    vi.stubGlobal('WebSocket', FakeWebSocket);
    status({});
    kiosk.piVersion.mockReturnValue({ ref: 'v1.12.0', commit: running });
  });

  afterEach(() => vi.unstubAllGlobals());

  it('shows the running release, and says nothing more with nothing to say', async () => {
    render(<Harness />);
    expect(screen.getByText('v1.12.0')).toBeInTheDocument();
    await flush();
    expect(statusLine()).toBeEmptyDOMElement();
    expect(check()).toBeEnabled();
    expect(screen.queryByRole('button', { name: 'Install' })).not.toBeInTheDocument();
  });

  it('shows the commit of a Pi that runs no release', async () => {
    kiosk.piVersion.mockReturnValue({ ref: 'check', commit: running });
    status({ channel: 'stable', current: `check+${running}0` });
    render(<Harness />);
    expect(await screen.findByText(`check ${running}`)).toBeInTheDocument();
  });

  it('says when the Pi is on the beta channel', async () => {
    const { unmount } = render(<Harness />);
    await flush();
    expect(screen.queryByText(/Beta channel/)).not.toBeInTheDocument();
    unmount();
    status({ channel: 'beta' });
    render(<Harness />);
    expect(await screen.findByText(/Beta channel/)).toBeInTheDocument();
  });

  it('takes the version from the service when the page was not told it', async () => {
    kiosk.piVersion.mockReturnValue(null);
    render(<Harness />);
    expect(await screen.findByText('v1.12.0')).toBeInTheDocument();
  });

  it('copes with a Pi that does not say its version', async () => {
    kiosk.piVersion.mockReturnValue(null);
    status(null);
    render(<Harness />);
    await flush();
    expect(statusLine()).toHaveTextContent('The Pi did not say which version it runs.');
    expect(check()).toBeDisabled();
  });

  it('says an update installs in the background, with a bar that says no percentage, and cannot check meanwhile', async () => {
    status({ busy: true });
    render(<Harness />);
    await flush();
    expect(statusLine()).toHaveTextContent('Installing an update…');
    expect(screen.getByRole('progressbar', { name: 'Still installing' })).not.toHaveAttribute('value');
    expect(check()).toBeDisabled();
  });

  it('says what is installed and starts tonight, and what failed here before', async () => {
    status({ installed: 'v1.13.0+bbbbbbb0' });
    const { unmount } = render(<Harness />);
    await flush();
    expect(statusLine()).toHaveTextContent('v1.13.0 is installed. It starts tonight.');
    expect(countdown()).not.toBeInTheDocument();
    unmount();

    status({ failed: 'v1.13.0+bbbbbbb0' });
    render(<Harness />);
    await flush();
    expect(statusLine()).toHaveTextContent('v1.13.0 did not start on this Pi, so it is not installed.');
  });

  describe('Check for updates', () => {
    const tap = async () => {
      render(<Harness />);
      await flush();
      await userEvent.click(check());
      act(() => latestFakeSocket().open());
    };
    const receive = (frame: unknown) => act(() => latestFakeSocket().receive(frame));

    it('checks and installs in one go, with the percentage inline, then counts down to the restart', async () => {
      await tap();
      expect(latestFakeSocket().url).toBe('ws://127.0.0.1:7341/power/update');
      expect(statusLine()).toHaveTextContent('Checking for updates…');
      expect(check()).toBeDisabled();
      expect(check().querySelector('svg')).toHaveClass('animate-spin');

      receive({ type: 'status', state: 'installing', message: 'v1.13.0+bbbbbbb0' });
      receive({ type: 'log', line: 'x kiosk-update[1]: Update progress: 42% Copying' });
      expect(statusLine()).toHaveTextContent('Installing v1.13.0… 42%');
      expect(screen.getByRole('progressbar', { name: '42% installed' })).toBeInTheDocument();

      status({ installed: 'v1.13.0+bbbbbbb0', offeredAt: Date.now() });
      receive({ type: 'status', state: 'installed', message: 'v1.13.0+bbbbbbb0' });
      act(() => latestFakeSocket().end());
      expect(countdown()).toBeInTheDocument();
      expect(screen.queryByRole('progressbar', { hidden: true })).not.toBeInTheDocument();

      await userEvent.click(screen.getByRole('button', { name: 'Not now', hidden: true }));
      await flush();
      expect(countdown()).not.toBeInTheDocument();
      expect(statusLine()).toHaveTextContent('v1.13.0 is installed. It starts tonight.');
      expect(kiosk.setDismissedOffer).toHaveBeenCalledOnce();
      expect(kiosk.restartKiosk).not.toHaveBeenCalled();
    });

    it('says when it is up to date', async () => {
      await tap();
      receive({ type: 'status', state: 'done', message: 'Up to date.' });
      act(() => latestFakeSocket().end());
      expect(statusLine()).toHaveTextContent('Up to date.');
      expect(check()).toBeEnabled();
      expect(countdown()).not.toBeInTheDocument();
    });

    it('says when it could not check, and does not call that up to date', async () => {
      await tap();
      receive({ type: 'status', state: 'unreachable' });
      act(() => latestFakeSocket().end());
      expect(statusLine()).toHaveTextContent('Could not check for updates. The kiosk may be offline.');
      expect(statusLine()).not.toHaveTextContent('Up to date.');
      expect(check()).toBeEnabled();
    });

    it('says when it failed, and writes the update’s lines to the debug console', async () => {
      await tap();
      receive({ type: 'log', line: 'fatal: could not resolve host' });
      receive({ type: 'status', state: 'failed', message: 'rauc install ended with status 2.' });
      act(() => latestFakeSocket().end());
      expect(statusLine()).toHaveTextContent('The update failed. rauc install ended with status 2.');
      expect(debug.debugLog).toHaveBeenCalledWith('info', 'update', 'fatal: could not resolve host');
    });

    it('says so when the service never answers', async () => {
      render(<Harness />);
      await flush();
      await userEvent.click(check());
      act(() => latestFakeSocket().end());
      expect(statusLine()).toHaveTextContent('The kiosk service is not answering.');
    });
  });

  it('restarts and reboots only on a second tap', async () => {
    status(null);
    render(<Harness />);
    await userEvent.click(screen.getByRole('button', { name: 'Restart kiosk' }));
    expect(kiosk.restartKiosk).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: 'Tap again to restart' }));
    expect(kiosk.restartKiosk).toHaveBeenCalledTimes(1);

    await userEvent.click(screen.getByRole('button', { name: 'Reboot Pi' }));
    expect(kiosk.rebootPi).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: 'Tap again to reboot' }));
    expect(kiosk.rebootPi).toHaveBeenCalledTimes(1);
  });
});
