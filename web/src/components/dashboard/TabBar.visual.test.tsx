import { describe, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-react';
import { DASHBOARD_NOW } from '../../../../e2e/fake-countdown';
import { dashboardProps } from '../../dashboard/dashboardProps';
import type { TabBarProps } from '../../dashboard/props';
import { EMPTY_SNAPSHOT } from '../../dashboard/live';
import { boxOf, expectNoSideScroll, expectTouchTargets, lineCount, Tab } from '../../test/visual';
import Dashboard from '../Dashboard';
import TabBar from './TabBar';

// A friend's kiosk, which the Pi names in the page it serves (src/brand.ts): with the longest of their names
// (shared/src/brand.ts FRIEND_NAMES).
vi.mock('../../brand', async importOriginal => ({
  ...(await importOriginal<typeof import('../../brand')>()),
  BRAND_NAME: 'Motha.Board'
}));

const noop = () => {};

/** The bar of a kiosk with every tab it can have, someone signed in, at the e2e tests' fixed time. */
const BAR: TabBarProps = {
  active: 'dashboard',
  onSelect: noop,
  person: { name: 'max', pictureUrl: null },
  onSearch: null,
  now: DASHBOARD_NOW,
  clockFormat: '24h',
  onSwitchPerson: noop,
  onClockHold: noop,
  hasPodcasts: true,
  hasLights: true,
  hasBikes: true,
  hasMessages: true,
  unreadMessages: 3
};

describe('TabBar', () => {
  it("has a friend's kiosk's name on one line on the Dashboard, clear of the tabs", async () => {
    const screen = await render(
      <Tab onPhoto={false}>
        <Dashboard tabBar={BAR} {...dashboardProps(EMPTY_SNAPSHOT, DASHBOARD_NOW, '24h')} />
      </Tab>
    );
    const name = screen.getByText('Motha.Board.');
    await expect.element(name).toBeVisible();
    expect(lineCount(name.element())).toBe(1);
    expect(boxOf(name).right).toBeLessThanOrEqual(boxOf(screen.getByRole('tablist')).left);
  });

  it('fits its tabs, buttons and clock across the Spotify tab, each big enough for a finger', async () => {
    const screen = await render(
      <Tab>
        <div className="floating-bar">
          <TabBar {...BAR} active="spotify" onSearch={noop} />
        </div>
      </Tab>
    );
    const clock = screen.getByRole('time');
    await expect.element(clock).toBeInViewport({ ratio: 1 });
    expect(boxOf(screen.getByText('Motha.Board.')).right).toBeLessThanOrEqual(boxOf(screen.getByRole('tablist')).left);
    expectTouchTargets(screen.container);
    expectNoSideScroll();
  });
});
