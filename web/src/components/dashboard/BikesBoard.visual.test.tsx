// cspell:ignore Ryde
import { describe, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-react';
import { DASHBOARD_NOW, stationsAt } from '../../../../e2e/fake-countdown';
import { departuresIn, OwnedDashboard } from '../../test/visualDashboard';
import { bikesAt, in0184, tiles0184 } from '../../test/visualBikes';
import { defined } from '../../test/defined';
import { boxOf } from '../../test/visual';

/** One stop's board and the scooters card after it: the two places along the bottom. */
const oneStop = { arrivals: () => stationsAt(DASHBOARD_NOW, 1) };

describe('BikesBoard', () => {
  it("maps Oslo's three nearest scooters round home beside a stop, each in its company's colours", async () => {
    // Oslo's example has two Voi scooters and a Ryde one, an e-bike and stations: moved over the test's map extract.
    const screen = await render(
      <OwnedDashboard feed={oneStop} bikes={in0184(bikesAt('v1:bikes:59.9227,10.7586'))} bikeTiles={tiles0184()} />
    );
    const card = screen.getByRole('region', { name: 'Scooters nearby' });
    await expect.element(card).toBeVisible();
    await expect.element(card.getByText('nearest 3')).toHaveStyle({ color: 'rgba(247, 244, 236, 0.7)' });
    // No rows, counts or minutes: only the map.
    expect(card.getByRole('listitem').query()).toBeNull();

    // The map fills the card under its heading, rounded.
    const section = card.element();
    const place = defined(section.querySelector<HTMLElement>('.dashboard-bikes-place'));
    const head = defined(section.querySelector<HTMLElement>('.dashboard-board-head'));
    expect(place.getBoundingClientRect().top).toBeGreaterThan(head.getBoundingClientRect().bottom);
    expect(Math.abs(place.getBoundingClientRect().bottom - boxOf(card).bottom)).toBeLessThan(1);
    expect(getComputedStyle(place).borderRadius).toBe('16px');

    // Three pins, Voi's two and Ryde's ringed in its black, the rest ringed in white, each smaller than home's; none at
    // the map's edge.
    const pins = [...section.querySelectorAll<SVGSVGElement>('.dashboard-bikes-scooter')];
    const colours = pins.map(pin => {
      const shape = getComputedStyle(defined(pin.querySelector('path:last-of-type')));
      return [shape.fill, shape.stroke];
    });
    expect(colours.toSorted((a, b) => a.join(' ').localeCompare(b.join(' ')))).toEqual([
      ['rgb(107, 198, 74)', 'rgb(17, 17, 17)'],
      ['rgb(244, 107, 99)', 'rgb(255, 255, 255)'],
      ['rgb(244, 107, 99)', 'rgb(255, 255, 255)']
    ]);
    const map = place.getBoundingClientRect();
    const home = defined(section.querySelector<HTMLElement>('.dashboard-bikes-home')).getBoundingClientRect();
    for (const pin of pins) {
      const box = pin.getBoundingClientRect();
      expect([Math.round(box.width), Math.round(box.height)]).toEqual([26, 34]);
      expect(box.height).toBeLessThan(home.height);
    }
    for (const box of [...pins.map(pin => pin.getBoundingClientRect()), home]) {
      expect(box.left).toBeGreaterThan(map.left + 8);
      expect(box.right).toBeLessThan(map.right - 8);
      expect(box.top).toBeGreaterThan(map.top + 8);
      expect(box.bottom).toBeLessThan(map.bottom - 8);
    }
    await expect.element(defined(section.querySelector<HTMLElement>('.dashboard-bikes-home'))).toHaveStyle({
      backgroundColor: 'rgb(31, 58, 138)'
    });

    // In the right-hand place, beside the stop's board, as tall as it.
    const stop = screen.getByRole('region', { name: /^TfL / });
    expect(boxOf(card).left).toBeGreaterThan(boxOf(stop).right);
    expect(Math.abs(boxOf(card).bottom - boxOf(stop).bottom)).toBeLessThan(2);
    await vi.waitFor(() => defined(section.querySelector('.dashboard-bikes-map[data-drawn]')), { timeout: 15_000 });
    await expect.element(departuresIn(screen.container)).toMatchScreenshot('boards-scooters-oslo');
  });

  it('has no card without a scooter near, whatever else is', async () => {
    // Midtown has stations and e-bikes parked round home, and no scooter.
    const screen = await render(<OwnedDashboard feed={oneStop} bikes={bikesAt('v1:bikes:40.7580,-73.9855')} />);
    await expect.element(screen.getByRole('region', { name: /^TfL / })).toBeVisible();
    expect(screen.getByRole('region', { name: 'Scooters nearby' }).query()).toBeNull();
  });
});
