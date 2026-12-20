import { describe, expect, it } from 'vitest';
import { page } from 'vitest/browser';
import { render } from 'vitest-browser-react';
import { DASHBOARD_NOW } from '../../../../e2e/fake-countdown';
import { OwnedDashboard } from '../../test/visualDashboard';

// A kiosk with New York subway stops has the subway's status where a London one has the Tube's: each status a row of its
// lines' MTA bullets, in Helvetica (the bundled TeX Gyre Heros), the quiet lines wrapping onto rows of six, with the
// statuses in a column of their own beside them.

const at = (minutes: number) => new Date(DASHBOARD_NOW.getTime() + minutes * 60_000).toISOString();

/** A train from Times Sq-42 St, `minutes` from DASHBOARD_NOW. */
const departure = (line: string, destination: string, minutes: number) => ({
  vehicle_id: null,
  line,
  destination,
  expected_at: at(minutes),
  platform: null,
  mode: 'subway',
  scheduled: false
});

/** Times Sq-42 St, as countdown-server's getArrivals answers it. */
function timesSquare() {
  return {
    stops: [
      {
        source: 'mta',
        id: 'MTA:127',
        departures: {
          fetched_at: DASHBOARD_NOW.toISOString(),
          stop_id: 'MTA:127',
          name: 'Times Sq-42 St',
          mode: 'subway',
          stop_letter: null,
          modes: ['subway'],
          departures: [departure('1', 'Van Cortlandt Park-242 St', 2), departure('2', 'Wakefield-241 St', 5)]
        }
      }
    ]
  };
}

const alert = (id: string, alertType: string, routeIds: string[], start = at(-60)) => ({
  id,
  alert_type: alertType,
  route_ids: routeIds,
  stop_ids: [],
  header_text: `${alertType} on the ${routeIds.join(', ')}`,
  description_text: null,
  active_periods: [{ start, end: null }]
});

/** A bad evening: the F part suspended, delays on the A, C, E and the 6's express, the N and Q skipping stops. */
function mtaNetwork() {
  return {
    fetched_at: DASHBOARD_NOW.toISOString(),
    alerts: [
      alert('lmm:alert:1', 'Delays', ['A', 'C', 'E']),
      alert('lmm:alert:2', 'Part Suspended', ['F']),
      alert('lmm:alert:3', 'Delays', ['6X']),
      alert('lmm:planned_work:4', 'Planned - Stops Skipped', ['N', 'Q']),
      // Starts tomorrow, so not yet.
      alert('lmm:planned_work:5', 'Planned - Suspended', ['L'], at(24 * 60))
    ]
  };
}

describe('TubeStatus on the subway', () => {
  it("lists each status as a row of the subway's bullets in Helvetica, inside the rail", async () => {
    const screen = await render(<OwnedDashboard feed={{ none: true, arrivals: timesSquare, mtaNetwork }} />);
    const panel = screen.getByRole('region', { name: 'Subway status' });
    await expect.element(panel).toBeVisible();
    expect(screen.getByRole('region', { name: 'Tube status' }).query()).toBeNull();

    const rows = panel.getByRole('listitem').elements();
    expect(rows.map(row => row.querySelector('.dashboard-line-status')?.textContent)).toEqual([
      'Part suspended',
      'Delays',
      'Stops skipped',
      'Good service'
    ]);
    expect(panel.getByRole('img', { name: '6, A, C, E' }).query()).not.toBeNull();
    expect(panel.getByRole('img', { name: 'F' }).query()).not.toBeNull();
    // The L's suspension hasn't started: it's one of the 17 quiet lines, which wrap onto three rows of six.
    const quiet = rows.at(-1);
    expect(quiet?.querySelectorAll('.dashboard-status-bullet')).toHaveLength(17);
    expect(quiet?.getBoundingClientRect().height).toBeCloseTo(3 * 34, 0);

    // The bundled Helvetica, not a fallback.
    await document.fonts.ready;
    expect(document.fonts.check("700 15px 'TeX Gyre Heros'")).toBe(true);
    expect(getComputedStyle(panel.element()).fontFamily).toMatch(/^"?TeX Gyre Heros/);

    // Every bullet inside its row and the rail, none spilling past the panel's edge.
    const edge = panel.element().getBoundingClientRect().right;
    for (const row of rows) {
      const { top, bottom } = row.getBoundingClientRect();
      for (const bullet of row.querySelectorAll('.dashboard-status-bullet')) {
        const box = bullet.getBoundingClientRect();
        expect(box.top).toBeGreaterThanOrEqual(top - 1);
        expect(box.bottom).toBeLessThanOrEqual(bottom + 1);
        expect(box.right).toBeLessThanOrEqual(edge + 1);
      }
    }

    // The statuses line up in a column of their own, clear of every bullet and whole inside the panel.
    const statuses = rows.map(row => {
      const range = document.createRange();
      range.selectNodeContents(row.querySelector('.dashboard-line-status') ?? row);
      return range.getBoundingClientRect();
    });
    const column = statuses[0]?.left ?? 0;
    for (const status of statuses) {
      expect(status.left).toBeCloseTo(column, 0);
      expect(status.right).toBeLessThanOrEqual(edge + 1);
    }
    const bullets = rows.flatMap(row => [...row.querySelectorAll('.dashboard-status-bullet')]);
    const clear = column - Math.max(...bullets.map(bullet => bullet.getBoundingClientRect().right));
    expect(clear).toBeGreaterThanOrEqual(15);
    await expect.element(panel).toMatchScreenshot('subway-status');
  });

  it("shows the subway's status under the Tube's on a kiosk with stops in both cities", async () => {
    // A quiet subway (four rows of bullets) fits under the Tube's status on the one page.
    const quietSubway = () => ({ fetched_at: DASHBOARD_NOW.toISOString(), alerts: [] });
    const screen = await render(
      <OwnedDashboard feed={{ none: true, arrivals: timesSquare, mtaNetwork: quietSubway, london: true }} />
    );
    const tube = screen.getByRole('region', { name: 'Tube status' });
    const subway = screen.getByRole('region', { name: 'Subway status' });
    await expect.element(tube).toBeVisible();
    await expect.element(subway).toBeVisible();
    expect(tube.element().getBoundingClientRect().bottom).toBeLessThanOrEqual(
      subway.element().getBoundingClientRect().top
    );
    const rail = subway.element().closest('.dashboard-rail')?.getBoundingClientRect();
    expect(subway.element().getBoundingClientRect().bottom).toBeLessThanOrEqual((rail?.bottom ?? 0) + 1);
  });

  it('fits the 7 inch screen', async () => {
    await page.viewport(1024, 600);
    const screen = await render(<OwnedDashboard feed={{ none: true, arrivals: timesSquare, mtaNetwork }} />);
    const panel = screen.getByRole('region', { name: 'Subway status' });
    await expect.element(panel).toBeVisible();
    const rail = panel.element().closest('.dashboard-rail')?.getBoundingClientRect();
    const box = panel.element().getBoundingClientRect();
    expect(box.bottom).toBeLessThanOrEqual((rail?.bottom ?? 0) + 1);
    expect(box.right).toBeLessThanOrEqual((rail?.right ?? 0) + 1);
  });
});
