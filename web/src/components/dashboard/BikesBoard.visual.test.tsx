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

    // Three dots, Voi's two and Ryde's ringed in its black, the rest ringed in white; none at the map's edge.
    const dots = [...section.querySelectorAll<HTMLElement>('.dashboard-bikes-scooter')];
    expect(dots.map(dot => [getComputedStyle(dot).backgroundColor, getComputedStyle(dot).borderTopColor])).toEqual([
      ['rgb(244, 107, 99)', 'rgb(255, 255, 255)'],
      ['rgb(244, 107, 99)', 'rgb(255, 255, 255)'],
      ['rgb(107, 198, 74)', 'rgb(17, 17, 17)']
    ]);
    const map = place.getBoundingClientRect();
    const home = defined(section.querySelector<HTMLElement>('.dashboard-bikes-home')).getBoundingClientRect();
    expect(dots.map(dot => Math.round(dot.getBoundingClientRect().width))).toEqual([26, 26, 26]);
    for (const box of [...dots.map(dot => dot.getBoundingClientRect()), home]) {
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
