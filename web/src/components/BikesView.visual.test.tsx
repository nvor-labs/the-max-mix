// cspell:ignore Bysykkel maplibregl nord Sofienbergparken
import type { StoredBikes } from 'countdown-api';
import { describe, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-react';
import { DASHBOARD_NOW } from '../../../e2e/fake-countdown';
import { bikesTab } from '../bikes/tab';
import type { TabBarProps } from '../dashboard/props';
import { defined } from '../test/defined';
import type { MapTiles } from '../bikes/mapTiles';
import { answerFetches, expectNoSideScroll, expectTouchTargets, Tab } from '../test/visual';
import { bikesAt, in0184, tiles0184 } from '../test/visualBikes';
import BikesView from './BikesView';
import TabBar from './dashboard/TabBar';

const noop = () => {};
const BAR: TabBarProps = {
  active: 'bikes',
  onSelect: noop,
  person: { name: 'max', pictureUrl: null },
  onSearch: null,
  now: DASHBOARD_NOW,
  clockFormat: '24h',
  hasBikes: true
};

/**
 * The two samples the screenshots show, from countdown-api's examples. One has a dock by home's door, a closed dock, one
 * under the tab bar and two scooter companies; the other has docks with e-bikes and none by the door.
 */
const DOCK_BY_HOME = bikesAt('v1:bikes:59.9227,10.7586');
const EBIKE_DOCKS = bikesAt('v1:bikes:40.7580,-73.9855');

/** The Bikes tab as TabletView draws it: with no map extract to read (`tiles`), the pins on the plain ground. */
function BikesTab({ bikes, tiles = null }: Readonly<{ bikes: StoredBikes; tiles?: MapTiles | null }>) {
  return (
    <Tab onPhoto={false}>
      <div className="floating-bar on-map">
        <TabBar {...BAR} />
      </div>
      <BikesView tab={bikesTab(bikes, DASHBOARD_NOW)} tiles={tiles} />
    </Tab>
  );
}

/** The Bikes tab with `bikes` moved into 0184, over the extract's map. */
function BikesOnMap({ bikes }: Readonly<{ bikes: StoredBikes }>) {
  return <BikesTab bikes={in0184(bikes)} tiles={tiles0184()} />;
}

/** Matches the screen with `name`'s screenshot once the map has drawn every tile in view. */
async function expectScreenshot(container: HTMLElement, name: string) {
  await vi.waitFor(() => defined(container.querySelector('.bikes-map[data-drawn]')), { timeout: 15_000 });
  await expect.element(defined(container.querySelector<HTMLElement>('.tablet-container'))).toMatchScreenshot(name);
}

/** The stations' pins, not home's. */
const STATIONS = '.bikes-pin[data-level]';

const pinOf = (container: HTMLElement, level: string) =>
  [...container.querySelectorAll<HTMLElement>(`.bikes-pin[data-level='${CSS.escape(level)}'] .bikes-pin-bubble`)].map(
    pin => pin.getBoundingClientRect()
  );

describe('BikesView', () => {
  it('stretches home above the dock by its door, greys the closed dock and colours each scooter company', async () => {
    const screen = await render(<BikesOnMap bikes={DOCK_BY_HOME} />);
    // Only the map: no panel over it.
    expect(screen.container.querySelector('aside')).toBeNull();

    // Home in the middle of what the tab bar leaves, a pin like the stations' and waddling with them.
    const homePin = defined(screen.container.querySelector<HTMLElement>('.bikes-home'));
    const bubble = defined(homePin.querySelector<HTMLElement>(':scope > .bikes-pin-bubble'));
    const home = bubble.getBoundingClientRect();
    const view = defined(screen.container.querySelector('.bikes-view')).getBoundingClientRect();
    expect(home.left + home.width / 2).toBeCloseTo(view.left + view.width / 2, 0);
    expect(homePin.style.getPropertyValue('--stem')).not.toBe('0px');
    await expect.element(bubble).toHaveStyle({ backgroundColor: 'rgb(31, 58, 138)' });
    // A size bigger than a station's bubble.
    expect(home.width).toBeGreaterThan(defined(pinOf(screen.container, 'plenty')[0]).width);
    // Every station red, open or empty; only the closed one grey.
    const open = screen.container.querySelectorAll<HTMLElement>(
      `${STATIONS}:not([data-level='closed']) .bikes-pin-bubble`
    );
    expect(new Set([...open].map(pin => getComputedStyle(pin).backgroundColor))).toEqual(new Set(['rgb(231, 96, 79)']));
    // One dock is by the door: home stretches on its stem, its bubble clear above the station's.
    const byTheDoor = defined(pinOf(screen.container, 'plenty')[0]);
    expect(homePin).toHaveAttribute('data-stem');
    expect(home.bottom).toBeLessThan(byTheDoor.top);
    expect(pinOf(screen.container, 'plenty')).toHaveLength(1);
    // The station with a few would stand under the tab bar, so it isn't drawn.
    expect(pinOf(screen.container, 'few')).toHaveLength(0);
    expect(pinOf(screen.container, 'empty')).toHaveLength(1);
    expect(pinOf(screen.container, 'closed')).toHaveLength(1);
    expect(screen.container.querySelectorAll(':scope .bikes-pins .bikes-vehicle')).toHaveLength(4);
    // Each company's vehicles in its brand's colours, shown by its logo in the legend in the corner beside the map's
    // pin, scaled down to the logo's height: Ryde green ringed in black, each pin outlined so a white ring shows on the
    // cream. On the map, the pins are smaller than the stations'.
    const legend = screen.getByRole('list');
    expect([...legend.element().querySelectorAll('img')].map(logo => logo.alt)).toEqual(['Ryde', 'Voi']);
    for (const logo of legend.element().querySelectorAll('img')) {
      const box = logo.getBoundingClientRect();
      expect(box.height).toBe(20);
      expect(box.width).toBeGreaterThan(0);
      expect(box.width).toBeLessThanOrEqual(64);
    }
    const ryde = defined(
      screen.container.querySelector<SVGSVGElement>(':scope .bikes-legend li:first-child .bikes-vehicle')
    );
    const [line, shape] = [...ryde.querySelectorAll('path')].map(path => getComputedStyle(path));
    expect(shape?.stroke).toBe('rgb(17, 17, 17)');
    expect(shape?.fill).toBe('rgb(107, 198, 74)');
    expect(line?.stroke).toBe('rgb(110, 98, 80)');
    expect(line?.strokeOpacity).toBe('0.4');
    const key = ryde.getBoundingClientRect();
    expect([Math.round(key.width), Math.round(key.height)]).toEqual([16, 21]);
    const station = defined(pinOf(screen.container, 'plenty')[0]);
    for (const pin of screen.container.querySelectorAll(':scope .bikes-pins .bikes-vehicle')) {
      const box = pin.getBoundingClientRect();
      expect([Math.round(box.width), Math.round(box.height)]).toEqual([32, 42]);
      expect(box.width).toBeLessThan(station.width);
      expect(box.height).toBeLessThan(station.height);
    }
    // A solid card in the tab bar's cream, shadow and outline.
    const bar = defined(screen.container.querySelector<HTMLElement>(':scope .floating-bar .dashboard-bar'));
    await expect.element(legend).toHaveStyle({
      backgroundColor: 'rgb(255, 250, 240)',
      borderRadius: '22px',
      boxShadow: getComputedStyle(bar).boxShadow
    });

    await expect.element(screen.getByText('Oslo Bysykkel · Voi · Ryde · Map: Protomaps © OpenStreetMap')).toBeVisible();
    await expect.element(screen.getByText('Sofienbergparken nord is closed')).toBeVisible();
    await expectScreenshot(screen.container, 'bikes-tab-dock-by-home');
  });

  it("badges each station's e-bikes on its pin", async () => {
    const screen = await render(<BikesOnMap bikes={EBIKE_DOCKS} />);
    // Nothing by the door: home stands as short as the stations.
    expect(screen.container.querySelector('.bikes-home')).not.toHaveAttribute('data-stem');
    // A badge on every station with e-bikes, none on those without.
    const badges = [...screen.container.querySelectorAll(STATIONS)].map(
      pin => pin.querySelector('.bikes-pin-ebikes')?.textContent
    );
    // The two stations without that would stand under the tab bar aren't drawn.
    expect(badges).toEqual(['2', '1', '4', '3']);
    await expectScreenshot(screen.container, 'bikes-tab-ebike-badges');
  });

  it('zooms out a little to bring a second dock into view', async () => {
    const { position, stations } = EBIKE_DOCKS;
    const [first, second] = [defined(stations[0]), defined(stations[1])];
    // Some 340 metres south, past the 300 the map shows unless a dock is worth more.
    const south = { ...second, latitude: position.latitude - 0.0031, longitude: position.longitude };
    const screen = await render(<BikesTab bikes={{ ...EBIKE_DOCKS, stations: [first, south] }} />);
    const view = defined(screen.container.querySelector('.bikes-view')).getBoundingClientRect();
    const bubbles = [...screen.container.querySelectorAll(`${STATIONS} > .bikes-pin-bubble`)];
    expect(bubbles).toHaveLength(2);
    for (const bubble of bubbles) expect(bubble.getBoundingClientRect().bottom).toBeLessThan(view.bottom);
  });

  it("hops a pin's bubble when its count changes and its e-bike badge when its e-bikes do, each a beat apart", async () => {
    const before = EBIKE_DOCKS;
    const screen = await render(<BikesTab bikes={before} />);
    const pin = (name: string) => {
      const index = before.stations.findIndex(station => station.name === name);
      return defined(screen.container.querySelectorAll<HTMLElement>(STATIONS)[index]);
    };
    const hops = (name: string) =>
      [pin(name).querySelector('.bikes-pin-bubble'), pin(name).querySelector('.bikes-pin-ebikes')].map(box =>
        box?.hasAttribute('data-hop')
      );
    expect(hops('W 45 St & 8 Ave')).toEqual([false, false]);

    // A bike taken from one station, and an e-bike swapped for a bike at another.
    const changed: Partial<Record<string, Partial<StoredBikes['stations'][number]['available']>>> = {
      'W 45 St & 8 Ave': { bike: 5 },
      'W 43 St & 6 Ave': { bike: 13, ebike: 3 }
    };
    const after: StoredBikes = {
      ...before,
      stations: before.stations.map(station => ({
        ...station,
        available: { ...station.available, ...changed[station.name] }
      }))
    };
    await screen.rerender(<BikesTab bikes={after} />);
    expect(hops('W 45 St & 8 Ave')).toEqual([true, false]);
    expect(hops('W 43 St & 6 Ave')).toEqual([false, true]);
    expect(hops('W 41 St & 8 Ave')).toEqual([false, false]);
    // Each pin, a station's or a parked e-bike's, keeps its own beat, so they don't waddle or hop in step.
    const beats = [
      ...screen.container.querySelectorAll<HTMLElement | SVGSVGElement>(`${STATIONS}, .bikes-pins .bikes-vehicle`)
    ].map(each => each.style.getPropertyValue('--beat'));
    expect(beats.length).toBeGreaterThan(screen.container.querySelectorAll(STATIONS).length);
    expect(new Set(beats).size).toBe(beats.length);
  });

  it("draws the tab bar as a cream capsule, the Bikes tab's pill dark, each tab big enough for a finger", async () => {
    const screen = await render(<BikesTab bikes={EBIKE_DOCKS} />);
    const bikes = screen.getByRole('tab', { name: 'Bikes' });
    await expect.element(bikes).toHaveAttribute('aria-selected', 'true');
    await expect.element(bikes).toHaveStyle({ backgroundColor: 'rgb(43, 36, 24)', color: 'rgb(242, 234, 214)' });
    await expect.element(screen.getByRole('tab', { name: 'Dashboard' })).toHaveStyle({ color: 'rgb(43, 36, 24)' });
    await expect.element(screen.getByText('Citi Bike · Data: Lime')).toBeVisible();
    expect(screen.container.querySelector('.bikes-closed')).toBeNull();
    expectTouchTargets(defined(screen.container.querySelector('.floating-bar')));
    // A cream capsule inset from the screen's edges, and nothing frosted behind it.
    const bar = defined(screen.container.querySelector<HTMLElement>(':scope .floating-bar .dashboard-bar'));
    await expect.element(bar).toHaveStyle({ backgroundColor: 'rgb(255, 250, 240)', borderRadius: '32px' });
    const box = bar.getBoundingClientRect();
    const view = defined(screen.container.querySelector('.bikes-view')).getBoundingClientRect();
    expect(box.top - view.top).toBe(12);
    expect(box.left - view.left).toBe(12);
    expect(view.right - box.right).toBe(12);
    const floating = defined(screen.container.querySelector('.floating-bar'));
    expect(getComputedStyle(floating, '::before').content).toBe('none');
    // The bar morphs between tabs: while a tab change runs it is lifted out of the screen's fade under its own name.
    expect(getComputedStyle(bar).viewTransitionName).toBe('none');
    document.documentElement.dataset['tabChange'] = '';
    expect(getComputedStyle(bar).viewTransitionName).toBe('tab-bar');
    delete document.documentElement.dataset['tabChange'];
    // No pin is drawn even partly under the capsule.
    for (const pin of screen.container.querySelectorAll(
      ':scope .bikes-pins .bikes-pin-bubble, :scope .bikes-pins .bikes-vehicle'
    )) {
      expect(pin.getBoundingClientRect().top).toBeGreaterThan(box.bottom);
    }
    expectNoSideScroll();
  });

  it("lays MapLibre's map over the whole view, under the pins, after MapLibre's own style sheet comes", async () => {
    // No extract to read: the map stays empty, but its box is what's measured.
    answerFetches(() => ({ status: 404 }));
    const tiles = { url: 'https://api.countdown.build/api/devices/bikes/map', headers: new Headers() };
    const screen = await render(<BikesTab bikes={EBIKE_DOCKS} tiles={tiles} />);
    const view = defined(screen.container.querySelector('.bikes-view'));
    const map = await vi.waitFor(() => defined(screen.container.querySelector('.bikes-map.maplibregl-map')), {
      timeout: 10_000
    });
    expect(getComputedStyle(map).position).toBe('absolute');
    const { top, left, width, height } = view.getBoundingClientRect();
    expect(map.getBoundingClientRect()).toMatchObject({ top, left, width, height });
    expect(height).toBeGreaterThan(0);
  });
});
