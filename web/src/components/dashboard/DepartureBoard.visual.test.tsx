// cspell:ignore Kjelsås Vestli
import { describe, expect, it } from 'vitest';
import { render } from 'vitest-browser-react';
import laBus from '../../../../vendor/countdown-api/src/countdown_api/fixtures/departures_lametro_bus.json';
import laRail from '../../../../vendor/countdown-api/src/countdown_api/fixtures/departures_lametro_rail.json';
import { DASHBOARD_NOW, linesAt, stationsAt } from '../../../../e2e/fake-countdown';
import { departuresIn, OwnedDashboard } from '../../test/visualDashboard';

/** A Tube station and an Entur station serving the metro and trams (Oslo's Majorstuen), read at DASHBOARD_NOW. */
function londonAndOslo() {
  const answer = stationsAt(DASHBOARD_NOW, 2);
  const [first, second] = answer.stops;
  if (!first || !second) throw new Error('too few stops');
  const [metro, tram] = second.departures.departures;
  if (!metro || !tram) throw new Error('too few departures');
  return {
    stops: [
      first,
      {
        ...second,
        source: 'entur',
        departures: {
          ...second.departures,
          name: 'Majorstuen',
          mode: 'metro',
          modes: ['metro', 'tram'],
          departures: [
            { ...metro, vehicle_id: null, line: '5', destination: 'Vestli', platform: '2', mode: 'metro' },
            { ...tram, vehicle_id: null, line: '12', destination: 'Kjelsås', platform: 'C', mode: 'tram' }
          ]
        }
      }
    ]
  };
}

/**
 * countdown-api's LA Metro examples, moved to DASHBOARD_NOW: 7th Street / Metro Center on the A and E lines, and a bus
 * stop on Broadway on the 2 and 10/48, with the Dodger Stadium Express after them, the longest route name Metro has.
 */
function losAngeles() {
  type LaDeparture = (typeof laBus.stops)[number]['value']['departures'][number];
  const [rail] = laRail.stops;
  const [bus] = laBus.stops;
  if (!rail || !bus) throw new Error('no LA Metro example');
  const by = DASHBOARD_NOW.getTime() - Date.parse(rail.value.fetched_at);
  const moved = (time: string) => new Date(Date.parse(time) + by).toISOString();
  const stop = ({ key, value }: typeof rail | typeof bus, more: LaDeparture[] = []) => ({
    source: 'lametro',
    id: key.replace('v1:departures:', ''),
    departures: {
      ...value,
      fetched_at: DASHBOARD_NOW.toISOString(),
      departures: [...value.departures, ...more].map(departure => ({
        ...departure,
        expected_at: moved(departure.expected_at)
      }))
    }
  });
  const [first] = bus.value.departures;
  if (!first) throw new Error('no bus departure');
  const express = { ...first, line: 'Dodger Stadium Express', destination: 'Dodger Stadium', vehicle_id: 'dse-1' };
  return { stops: [stop(rail), stop(bus, [{ ...express, expected_at: '2026-12-01T17:09:00Z' }])] };
}

/**
 * Every line TfL's arrivals name (its lineName), four to a station: each fits its square, as its first letter or, for
 * the DLR, the two "& City" lines and the Overground lines sharing a letter, a short form.
 */
const LINES = [
  ['Bakerloo', 'Central', 'Circle', 'District'],
  ['DLR', 'Elizabeth line', 'Hammersmith & City', 'Jubilee'],
  ['Liberty', 'Lioness', 'Metropolitan', 'Mildmay'],
  ['Northern', 'Piccadilly', 'Suffragette', 'Tram'],
  ['Victoria', 'Waterloo & City', 'Weaver', 'Windrush']
] as const;

describe('DepartureBoard', () => {
  it("heads a London stop with TfL's roundel and a Norwegian one with Ruter's mark, its modes on one board", async () => {
    const screen = await render(<OwnedDashboard feed={{ arrivals: londonAndOslo }} />);
    await expect.element(screen.getByRole('region', { name: 'TfL Elephant & Castle' })).toBeVisible();
    const oslo = screen.getByRole('region', { name: 'Ruter Majorstuen' });
    await expect.element(oslo).toBeVisible();
    expect(oslo.getByRole('img', { name: 'TfL' }).query()).toBeNull();
    // The metro and the tram on the one board, each a route number in its mode's colour.
    expect(oslo.getByRole('listitem').elements()).toHaveLength(2);
    await expect.element(oslo.getByText('5', { exact: true })).toHaveAttribute('data-mode', 'metro');
    await expect.element(oslo.getByText('12', { exact: true })).toHaveAttribute('data-mode', 'tram');
    await expect.element(oslo.getByText('Stop C')).toBeVisible();
    // Each board's mark drawn in its heading.
    const marks = screen.getByRole('img', { name: /^(TfL|Ruter)$/ }).elements() as HTMLImageElement[];
    expect(marks).toHaveLength(2);
    await expect.poll(() => marks.every(mark => mark.complete && mark.naturalWidth > 0)).toBe(true);
    for (const mark of marks) {
      const { width, height } = mark.getBoundingClientRect();
      expect(Math.min(width, height)).toBeGreaterThan(10);
    }
    await expect.element(departuresIn(screen.container)).toMatchScreenshot('boards-tfl-ruter');
  });

  it("heads LA Metro's boards with a train or a bus and Metro's credit, and fits its lines and long names", async () => {
    const screen = await render(<OwnedDashboard feed={{ arrivals: losAngeles }} />);
    const rail = screen.getByRole('region', { name: 'LA Metro 7th Street / Metro Center' });
    const bus = screen.getByRole('region', { name: 'LA Metro Broadway / 5th' });
    await expect.element(rail).toBeVisible();
    await expect.element(bus).toBeVisible();
    // A plain train and a plain bus, not Metro's logo.
    await expect.element(rail.getByRole('img', { name: 'LA Metro' })).toHaveClass('lucide-train-front');
    await expect.element(bus.getByRole('img', { name: 'LA Metro' })).toHaveClass('lucide-bus-front');
    // The rail lines as letters in Metro's colours, the trains' destinations without " Station".
    await expect.element(rail.getByText('A', { exact: true }).first()).toHaveStyle({ color: 'rgb(255, 255, 255)' });
    await expect.element(rail.getByText('E', { exact: true }).first()).toHaveStyle({ color: 'rgb(0, 0, 0)' });
    await expect.element(rail.getByText('Downtown Long Beach', { exact: true })).toBeVisible();
    await expect.element(rail.getByText('APU / Citrus College', { exact: true })).toBeVisible();

    for (const board of [rail, bus]) {
      // The credit, small, at the end of the heading, clear of the stop's name.
      const credit = board.getByText('Data: LA Metro');
      // eslint-disable-next-line no-await-in-loop -- one board at a time
      await expect.element(credit).toBeVisible();
      const name = board.getByRole('heading').element().getBoundingClientRect();
      const box = credit.element().getBoundingClientRect();
      expect(name.right).toBeLessThanOrEqual(box.left);
      expect(box.height).toBeLessThan(20);
    }

    // Each line's mark holds its text: the letters in their circles, and the bus routes in their chips, the named
    // one over two lines.
    const marks = [...screen.container.querySelectorAll<HTMLElement>('.dashboard-line-mark, .dashboard-route-plain')];
    expect(marks.map(mark => mark.textContent)).toEqual(
      expect.arrayContaining(['A', 'E', '2', '10/48', 'Dodger Stadium Express'])
    );
    const overflowing = marks.filter(mark => {
      const text = mark.firstElementChild as HTMLElement;
      return mark.scrollWidth > mark.clientWidth || text.scrollHeight > mark.clientHeight;
    });
    expect(overflowing.map(mark => mark.textContent)).toEqual([]);
    const named = marks.find(mark => mark.textContent === 'Dodger Stadium Express');
    expect(named?.getBoundingClientRect().width).toBeLessThanOrEqual(124);
    await expect.element(departuresIn(screen.container)).toMatchScreenshot('boards-lametro');
  });

  it('says when a New York station has no trains due, and whose: several share a name', async () => {
    const [station] = stationsAt(DASHBOARD_NOW, 1).stops;
    if (!station) throw new Error('no stop');
    const timesSquare = (id: string) => ({
      source: 'mta',
      id,
      departures: { ...station.departures, stop_id: id, name: 'Times Sq-42 St', mode: 'subway', departures: [] }
    });
    const kept = (lines: string[]) => ({ name: 'Times Sq-42 St', detail: '', lines });
    localStorage.setItem(
      'maxmix.savedStops',
      JSON.stringify({ 'mta:MTA:902': kept(['S']), 'mta:MTA:127': kept(['1', '2', '3']) })
    );
    const feed = { arrivals: () => ({ stops: [timesSquare('MTA:902'), timesSquare('MTA:127')] }) };
    const screen = await render(<OwnedDashboard feed={feed} />);
    const departures = departuresIn(screen.container);
    const messages = () => [...departures.querySelectorAll<HTMLElement>(':scope .dashboard-row-empty')];
    await expect
      .poll(() => messages().map(row => row.textContent))
      .toEqual(['No S trains in the next 30 minutes', 'No 123 trains in the next 30 minutes']);
    // Each on one line, inside its board.
    for (const row of messages()) {
      const words = row.firstElementChild?.getBoundingClientRect();
      expect(words?.height).toBeLessThan(40);
      expect(words?.right).toBeLessThanOrEqual(row.getBoundingClientRect().right);
    }
    await expect.element(departures).toMatchScreenshot('boards-none-due');
  });

  it("fits every line's mark in its square", async () => {
    const shown: string[] = [];
    // Two stations' boards at a time, the most the Dashboard shows.
    for (const stations of [LINES.slice(0, 2), LINES.slice(2, 4), LINES.slice(4)]) {
      // eslint-disable-next-line no-await-in-loop -- one Dashboard at a time
      const screen = await render(<OwnedDashboard feed={{ arrivals: () => linesAt(DASHBOARD_NOW, stations) }} />);
      // eslint-disable-next-line no-await-in-loop -- one Dashboard at a time
      await expect
        .element(screen.getByRole('listitem').filter({ hasText: 'Aldgate' }))
        .toHaveLength(stations.flat().length);
      const marks = [...screen.container.querySelectorAll('.dashboard-line-mark')];
      expect(marks.filter(mark => mark.scrollWidth > mark.clientWidth).map(mark => mark.textContent)).toEqual([]);
      shown.push(...marks.map(mark => mark.textContent));
      // eslint-disable-next-line no-await-in-loop -- one Dashboard at a time
      await screen.unmount();
    }
    expect(shown).toEqual(expect.arrayContaining(['C', 'DLR', 'E', 'H&C', 'Lib', 'Lion', 'M', 'W&C', 'Wea', 'Win']));
    expect(shown).toHaveLength(LINES.flat().length);
  });
});
