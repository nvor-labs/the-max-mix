import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { userEvent } from 'vitest/browser';
import { render } from 'vitest-browser-react';
import { canKeepSetup } from '../countdown/testSetup';
import { answerFetches, boxOf, expectNoSideScroll, expectTouchTargets, Tab } from '../test/visual';
import { debugLog } from '../utils/debugLog';
import DebugConsole from './DebugConsole';
import type { DebugStatus } from './DebugConsole';
import SettingsPanel from './SettingsPanel';

vi.mock('../countdown/testSetup', () => ({
  canKeepSetup: vi.fn(() => false),
  isSetupKept: () => true,
  setSetupKept: vi.fn()
}));

const device = (last: string, name: string, icon: string) => ({
  address: `AA:BB:CC:DD:EE:${last}`,
  name,
  addressType: 'public',
  icon,
  paired: true,
  bonded: true,
  trusted: true,
  connected: false,
  rssi: -61,
  lastSeen: Date.now()
});

/** The report of a Pi with two phones and a speaker. */
const REPORT = {
  adapter: { address: 'B8:27:EB:00:00:00', name: 'the-max-mix', powered: true, pairable: true, discovering: true },
  devices: [
    device('01', 'Nikolai’s phone', 'phone'),
    device('02', 'Anna’s phone', 'phone'),
    device('03', 'Kitchen speaker', 'audio-card')
  ],
  phones: [
    { address: 'AA:BB:CC:DD:EE:01', name: 'Nikolai’s phone', isHere: true },
    { address: 'AA:BB:CC:DD:EE:02', name: 'Anna’s phone', isHere: false }
  ],
  nearby: 14,
  log: [{ id: 1, time: Date.now(), message: 'Heard Nikolai’s phone (AA:BB:CC:DD:EE:01), -61 dBm' }]
};

const STATUS: DebugStatus = {
  system: [
    ['Connection', 'Online'],
    ['Running on', 'Kiosk'],
    ['Screen', 'Awake, wake lock held']
  ],
  playback: [
    ['Current problem', 'Spotify request failed (500).', true],
    ['Signed in', 'Yes'],
    ['Now playing', 'A song'],
    ['Playing on', 'Kitchen'],
    ['Active device', 'The Max Mix'],
    ['Kiosk player', 'Ready (soloist-1), active'],
    ['Sonos', 'Not following']
  ]
};

/** The Settings tab on its About page, which opens the debug console TabletView draws over every tab. */
function SettingsWithDebug() {
  const [isDebugOpen, setIsDebugOpen] = useState(false);
  return (
    <Tab
      over={
        <DebugConsole
          isOpen={isDebugOpen}
          onClose={() => setIsDebugOpen(false)}
          status={{ system: [], playback: [] }}
        />
      }
    >
      <SettingsPanel initialSection="about" onOpenDebug={() => setIsDebugOpen(true)} />
    </Tab>
  );
}

describe('DebugConsole', () => {
  const page = location.href;
  afterEach(() => history.replaceState(null, '', page));

  it('opens dark over Settings from the keyboard, and Escape closes it and gives focus back', async () => {
    const screen = await render(<SettingsWithDebug />);
    const opener = screen.getByRole('button', { name: 'Debug console' });
    opener.element().focus();
    await userEvent.keyboard('{Enter}');
    const debug = screen.getByRole('dialog', { name: 'Debug console' });
    await expect.element(debug).toBeVisible();
    await expect.element(debug).toHaveStyle({ backgroundColor: 'rgb(11, 13, 11)', colorScheme: 'dark' });
    await expect.element(debug.getByRole('button', { name: 'Close debug console' })).toHaveFocus();

    await userEvent.keyboard('{Escape}');
    await expect.element(debug).not.toBeInTheDocument();
    await expect.element(screen.getByRole('region', { name: 'About' })).toBeVisible();
    await expect.element(opener).toHaveFocus();
  });

  it('fits the kiosk’s whole state beside the log, with nothing to scroll or open', async () => {
    history.replaceState(null, '', '?kiosk=1');
    vi.mocked(canKeepSetup).mockReturnValue(true);
    answerFetches(request => (request.url().endsWith('/bluetooth/monitor') ? { json: REPORT } : null));
    localStorage.setItem('maxmix.httpLog', 'calls');
    for (let line = 0; line < 60; line++) {
      debugLog('info', 'http', `→ GET https://api.spotify.com/v1/me/player?n=${line}`);
    }
    const screen = await render(<Tab over={<DebugConsole isOpen onClose={() => {}} status={STATUS} />} />);
    const debug = screen.getByRole('dialog', { name: 'Debug console' });
    await expect.element(debug.getByRole('table', { name: 'Paired devices' })).toBeVisible();
    const log = debug.getByRole('region', { name: 'Log' });
    const lowest = debug.getByRole('region', { name: 'Restart and reset' });
    expect(boxOf(lowest).right).toBeLessThanOrEqual(boxOf(log).left);
    expect(boxOf(lowest).bottom).toBeLessThanOrEqual(boxOf(debug).bottom);
    expect(boxOf(log).bottom).toBeLessThanOrEqual(boxOf(debug).bottom);
    expectTouchTargets(debug.element());

    // The question before starting as a new device takes no more room than the button did.
    await userEvent.click(debug.getByRole('button', { name: 'Account' }));
    await expect.element(debug.getByRole('button', { name: 'Tap for new device' })).toBeVisible();
    expect(boxOf(lowest).bottom).toBeLessThanOrEqual(boxOf(debug).bottom);
    expectNoSideScroll(...debug.element().querySelectorAll('.debug-state, .debug-log'));
  });
});
