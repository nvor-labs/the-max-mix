// cspell:ignore ABCDEFGJLMNQRSWZ
import { act, fireEvent, render, renderHook, screen } from '@testing-library/react';
import type { DeviceNotices } from 'countdown-api';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { toLineIncidents } from '../../dashboard/lineIncidents';
import { SAMPLE, SAMPLE_NOW, sampleDashboard, useSimulatedNow } from '../../dashboard/sample';
import Dashboard from '../Dashboard';
import HourlyTrend from './HourlyTrend';
import Outlook from './Outlook';
import RailPages, { outlookDays, panelHeight, railPages } from './RailPages';
import TabBar from './TabBar';
import BikesBoard from './BikesBoard';
import DepartureBoard from './DepartureBoard';
import { LAMETRO_LINE_COLOURS, lineMark, MTA_LINE_COLOURS, mtaBullet } from './icons';

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('HourlyTrend', () => {
  it('writes the hours the place read them, in the chosen format', () => {
    render(<HourlyTrend {...SAMPLE.hourly} hours={SAMPLE.weather.views[0]?.hours ?? []} clockFormat="12h" />);
    expect(screen.getByText('10 AM')).toBeInTheDocument();
    expect(screen.getByText('2 PM')).toBeInTheDocument();
  });

  it('draws night hours with the moon', () => {
    render(
      <HourlyTrend
        {...SAMPLE.hourly}
        hours={[{ time: '2026-11-17T23:00:00Z', temperature: 3, sky: 'clear', isDay: false }]}
      />
    );
    expect(screen.getByText('23:00')).toBeInTheDocument();
  });

  it('writes half hours in either format, and midnight for a time it cannot read', () => {
    const hours = [
      { time: '2026-11-17T23:30:00Z', temperature: 3, sky: 'clear' as const, isDay: false },
      { time: 'soon', temperature: 3, sky: 'clear' as const, isDay: false }
    ];
    const { rerender } = render(<HourlyTrend {...SAMPLE.hourly} hours={hours} clockFormat="12h" />);
    expect(screen.getByText('11:30 PM')).toBeInTheDocument();
    expect(screen.getByText('12 AM')).toBeInTheDocument();
    rerender(<HourlyTrend {...SAMPLE.hourly} hours={hours} clockFormat="24h" />);
    expect(screen.getByText('23:30')).toBeInTheDocument();
    expect(screen.getByText('00:00')).toBeInTheDocument();
  });
});

describe('TabBar', () => {
  const base = { ...SAMPLE.tabBar, onSelect: vi.fn(), onSearch: null };

  it('has a Lights tab only on a kiosk with lights', () => {
    const { rerender } = render(<TabBar {...base} />);
    expect(screen.getAllByRole('tab')).toHaveLength(3);
    rerender(<TabBar {...base} hasLights />);
    expect(screen.getAllByRole('tab').map(tab => tab.textContent)).toEqual([
      'Spotify',
      'Dashboard',
      'Lights',
      'Settings'
    ]);
  });

  it('has a Messages tab only on a kiosk with clips, with a badge of the new ones', () => {
    const { rerender } = render(<TabBar {...base} hasMessages hasLights />);
    expect(screen.getAllByRole('tab').map(tab => tab.textContent)).toEqual([
      'Spotify',
      'Dashboard',
      'Messages',
      'Lights',
      'Settings'
    ]);
    rerender(<TabBar {...base} hasMessages unreadMessages={2} />);
    expect(screen.getByLabelText('2 new messages')).toHaveTextContent('2');
    rerender(<TabBar {...base} hasMessages unreadMessages={12} />);
    expect(screen.getByLabelText('12 new messages')).toHaveTextContent('9+');
  });

  it('shows only the icons, and the name of the tab showing, when the names do not all fit', () => {
    // The bar 1000 wide, its logo and end 200 each: 600 left, and the tabs with their names need 700.
    const widths = { 'dashboard-bar': 1000, 'dashboard-tabs-measure': 700, 'dashboard-brand': 200 };
    const width = (element: HTMLElement) =>
      Object.entries(widths).find(([name]) => element.classList.contains(name))?.[1] ?? 200;
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(function (this: HTMLElement) {
      return width(this);
    });
    vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(function (this: HTMLElement) {
      return width(this);
    });
    try {
      render(<TabBar {...base} hasPodcasts hasMessages hasLights />);
      const tabs = screen.getByRole('tablist');
      expect(tabs).toHaveAttribute('data-narrow');
      // Every tab keeps its name for a screen reader.
      expect(screen.getAllByRole('tab').map(tab => tab.textContent)).toEqual([
        'Spotify',
        'Podcasts',
        'Dashboard',
        'Messages',
        'Lights',
        'Settings'
      ]);
    } finally {
      vi.restoreAllMocks();
    }
  });

  it('shows every name where they fit', () => {
    render(<TabBar {...base} hasPodcasts />);
    expect(screen.getByRole('tablist')).not.toHaveAttribute('data-narrow');
  });

  it('shows the picture, or the initial, or nothing when nobody is signed in, and no search without a handler', () => {
    const { container, rerender } = render(
      <TabBar {...base} person={{ name: 'Max', pictureUrl: 'https://x/y.jpg' }} />
    );
    expect(container.querySelector('img')).toHaveAttribute('src', 'https://x/y.jpg');
    expect(screen.queryByRole('button', { name: 'Choose music' })).not.toBeInTheDocument();
    rerender(<TabBar {...base} person={{ name: '  ', pictureUrl: null }} />);
    expect(screen.getByRole('img', { name: 'Signed in as' })).toHaveTextContent('?');
    rerender(<TabBar {...base} person={null} />);
    expect(screen.queryByRole('img')).not.toBeInTheDocument();
  });

  it('searches when the magnifier is tapped', () => {
    const onSearch = vi.fn();
    render(<TabBar {...base} onSearch={onSearch} />);
    fireEvent.click(screen.getByRole('button', { name: 'Choose music' }));
    expect(onSearch).toHaveBeenCalled();
  });

  it('shows the song playing under the clock, its buttons working the player, and nothing without one', () => {
    const song = {
      title: 'Midnight City',
      artist: 'M83',
      artUrl: 'https://x/cover.jpg',
      isPlaying: true,
      progress: 0.4,
      controlsEnabled: true,
      onPlayPause: vi.fn(),
      onNext: vi.fn()
    };
    const { rerender } = render(<TabBar {...base} nowPlaying={song} />);
    const card = screen.getByRole('region', { name: 'Now playing' });
    expect(card).toHaveTextContent('Midnight City');
    expect(card).toHaveTextContent('M83');
    expect(card.querySelector('img')).toHaveAttribute('src', 'https://x/cover.jpg');
    fireEvent.click(screen.getByRole('button', { name: 'Pause' }));
    expect(screen.queryByRole('button', { name: 'Previous' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    expect(song.onPlayPause).toHaveBeenCalledTimes(1);
    expect(song.onNext).toHaveBeenCalledTimes(1);

    rerender(<TabBar {...base} nowPlaying={{ ...song, isPlaying: false, controlsEnabled: false }} />);
    expect(screen.getByRole('button', { name: 'Play' })).toBeDisabled();

    rerender(<TabBar {...base} nowPlaying={null} />);
    expect(screen.queryByRole('region', { name: 'Now playing' })).not.toBeInTheDocument();
  });
});

/** The icons heading the one board on screen, by their Lucide class. */
const modeIcons = () =>
  [...document.querySelectorAll('.dashboard-modes svg')].map(icon =>
    [...icon.classList].find(name => name.startsWith('lucide-'))
  );

describe('DepartureBoard', () => {
  it('grouped by route, shows each route once with its later times queued behind the next', () => {
    const [first] = SAMPLE.bus.departures;
    if (!first) throw new Error('no sample departure');
    const at = (minutes: number) => new Date(SAMPLE_NOW.getTime() + minutes * 60_000).toISOString();
    const trip = (vehicleId: string, minutes: number, destination = first.destination) => ({
      ...first,
      vehicleId,
      destination,
      expectedAt: at(minutes)
    });
    const departures = [
      trip('a', 2),
      trip('b', 4, 'Peckham'),
      trip('c', 9),
      trip('d', 15),
      trip('e', 21),
      trip('f', 27),
      trip('g', -3)
    ];
    const { container } = render(
      <DepartureBoard {...SAMPLE.bus} departures={departures} now={SAMPLE_NOW} groupByRoute />
    );
    const rows = container.querySelectorAll(':scope .dashboard-rows li');
    expect(rows).toHaveLength(2);
    const slots = (row: Element | undefined) =>
      [...(row?.querySelectorAll<HTMLElement>('.dashboard-stack-item') ?? [])].map(item => item.dataset['slot']);
    expect(slots(rows[0])).toEqual(['front', 'queued1', 'queued2', 'queued3']);
    expect(slots(rows[1])).toEqual(['front']);
  });

  it('grouped by route, brings the next time to the front a minute after the front one was due, the rest a place up', () => {
    const [first] = SAMPLE.tube.departures;
    if (!first) throw new Error('no sample departure');
    const at = (minutes: number) => new Date(SAMPLE_NOW.getTime() + minutes * 60_000);
    const departures = [2, 9, 15, 21].map(minutes => ({
      ...first,
      vehicleId: `morden-${String(minutes)}`,
      destination: 'Morden',
      expectedAt: at(minutes).toISOString()
    }));
    const board = (now: Date) => <DepartureBoard {...SAMPLE.tube} departures={departures} now={now} groupByRoute />;
    // What each time in the queue says, front first: a minute rolling away and a time fading out have gone.
    const queue = (container: HTMLElement) =>
      [...container.querySelectorAll<HTMLElement>(':scope .dashboard-stack-item:not([data-slot="gone"])')].map(
        item =>
          `${item.dataset['slot'] ?? ''}:${item.querySelector(':scope > :not([data-roll="out"])')?.textContent ?? ''}`
      );

    const { container, rerender } = render(board(SAMPLE_NOW));
    expect(queue(container)).toEqual(['front:2min', 'queued1:9min', 'queued2:15min', 'queued3:21min']);
    rerender(board(at(2.5)));
    expect(queue(container)[0]).toBe('front:Due');
    rerender(board(at(3.5)));
    expect(queue(container)).toEqual(['front:6min', 'queued1:12min', 'queued2:18min']);
  });

  it('says when nothing is due, by what stops there, but not from old data', () => {
    const { rerender } = render(
      <DepartureBoard {...SAMPLE.tube} network="mta" stopModes={['subway']} departures={[]} now={SAMPLE_NOW} />
    );
    expect(screen.getByRole('listitem')).toHaveTextContent('No trains in the next 30 minutes');
    localStorage.setItem(
      'maxmix.savedStops',
      JSON.stringify({ 'mta:MTA:127': { name: 'Times Sq-42 St', detail: '', lines: ['1', '2', '3'] } })
    );
    rerender(<DepartureBoard {...SAMPLE.tube} id="MTA:127" network="mta" departures={[]} now={SAMPLE_NOW} />);
    expect(screen.getByRole('listitem')).toHaveTextContent('No 123 trains in the next 30 minutes');
    expect(screen.getByText('2').parentElement).toHaveClass('dashboard-status-bullet');
    rerender(<DepartureBoard {...SAMPLE.bus} stopModes={['bus']} departures={[]} now={SAMPLE_NOW} groupByRoute />);
    expect(screen.getByRole('listitem')).toHaveTextContent('No buses in the next 30 minutes');
    rerender(
      <DepartureBoard {...SAMPLE.tube} network="entur" stopModes={['metro']} departures={[]} now={SAMPLE_NOW} />
    );
    expect(screen.getByRole('listitem')).toHaveTextContent('No departures in the next 30 minutes');
    rerender(<DepartureBoard {...SAMPLE.tube} departures={[]} now={SAMPLE_NOW} stale />);
    expect(screen.queryByRole('listitem')).not.toBeInTheDocument();
  });

  it("heads a New York station's board with a train, and signs its lines as the MTA's bullets", () => {
    const [first] = SAMPLE.tube.departures;
    if (!first) throw new Error('no sample departure');
    const train = (vehicleId: string, line: string) => ({ ...first, vehicleId, mode: 'subway', line, lineId: line });
    render(
      <DepartureBoard
        {...SAMPLE.tube}
        network="mta"
        stopName="Times Sq-42 St"
        departures={[train('a', 'A'), train('b', '6X'), train('c', 'GS'), train('d', 'SI')]}
      />
    );
    expect(modeIcons()).toEqual(['lucide-train-front']);
    const bullet = (text: string) => screen.getByText(text).parentElement;
    expect(bullet('A')).toHaveClass('dashboard-line-bullet');
    expect(bullet('A')).toHaveStyle({ background: '#0039A6' });
    expect(bullet('6')).toHaveAttribute('data-express', 'true');
    expect(bullet('6')).toHaveStyle({ background: '#00933C' });
    expect(bullet('S')).toHaveStyle({ background: '#808183' });
    expect(bullet('S')).not.toHaveAttribute('data-express');
    expect(bullet('SIR')).toHaveAttribute('data-length', '3');
  });

  it("heads an LA Metro station's board with a train and the credit, its lines as letters in their colours", () => {
    const [first] = SAMPLE.tube.departures;
    if (!first) throw new Error('no sample departure');
    const train = (vehicleId: string, line: string) => ({ ...first, vehicleId, mode: 'metro', line, lineId: line });
    render(
      <DepartureBoard
        {...SAMPLE.tube}
        network="lametro"
        stopName="7th Street / Metro Center"
        stopModes={['metro']}
        credit="Data: LA Metro"
        departures={[train('a', 'A'), train('e', 'E'), train('k', 'K'), train('x', 'X')]}
      />
    );
    expect(screen.getByRole('region', { name: 'LA Metro 7th Street / Metro Center' })).toBeInTheDocument();
    expect(modeIcons()).toEqual(['lucide-train-front']);
    expect(screen.getByText('Data: LA Metro')).toHaveClass('dashboard-board-credit');
    const bullet = (text: string) => screen.getByText(text, { exact: true }).parentElement;
    expect(bullet('A')).toHaveClass('dashboard-line-bullet');
    expect(bullet('A')).toHaveStyle({ background: '#0072BC', color: '#fff' });
    expect(bullet('E')).toHaveStyle({ background: '#FDB913', color: '#000' });
    expect(bullet('K')).toHaveStyle({ background: '#E56DB1', color: '#000' });
    // A line Metro may add later, in the plain grey.
    expect(bullet('X')).toHaveStyle({ background: '#3a4252' });
  });

  it("heads an LA Metro bus stop's board with a bus, its routes as plain chips sized by their length", () => {
    const [first] = SAMPLE.tube.departures;
    if (!first) throw new Error('no sample departure');
    const bus = (vehicleId: string, line: string) => ({ ...first, vehicleId, mode: 'bus', line, lineId: line });
    render(
      <DepartureBoard
        {...SAMPLE.tube}
        network="lametro"
        stopName="Broadway / 5th"
        stopModes={['bus']}
        departures={[bus('a', '2'), bus('b', '10/48'), bus('c', 'Dodger Stadium Express')]}
      />
    );
    expect(modeIcons()).toEqual(['lucide-bus-front']);
    // No credit given, none shown.
    expect(document.querySelector('.dashboard-board-credit')).toBeNull();
    const chip = (text: string) => screen.getByText(text).parentElement;
    expect(chip('2')).toHaveClass('dashboard-route', 'dashboard-route-plain');
    expect(chip('2')).toHaveAttribute('data-length', '1');
    expect(chip('10/48')).toHaveAttribute('data-length', '5');
    expect(chip('Dodger Stadium Express')).toHaveAttribute('data-length', '6');
  });

  it('draws a Tube line it has no colour for as its letter in a plain square', () => {
    const [first] = SAMPLE.tube.departures;
    if (!first) throw new Error('no sample departure');
    render(<DepartureBoard {...SAMPLE.tube} departures={[{ ...first, lineId: 'tram', line: 'Tram' }]} stale />);
    expect(screen.getByText('T')).toHaveClass('dashboard-line-mark');
  });

  it("writes a Tube line as its first letter, and the DLR and the two '& City' lines in their short forms", () => {
    const [first] = SAMPLE.tube.departures;
    if (!first) throw new Error('no sample departure');
    render(
      <DepartureBoard
        {...SAMPLE.tube}
        departures={[{ ...first, lineId: 'hammersmith-city', line: 'Hammersmith & City' }]}
      />
    );
    expect(screen.getByText('H&C')).toHaveClass('dashboard-line-mark');
    expect(screen.getByText('H&C')).toHaveAttribute('data-length', '3');
    const marks = [
      ['central', 'Central'],
      ['circle', 'Circle'],
      ['elizabeth', 'Elizabeth line'],
      ['dlr', 'DLR'],
      ['waterloo-city', 'Waterloo & City'],
      ['liberty', 'Liberty'],
      ['lioness', 'Lioness'],
      ['mildmay', 'Mildmay'],
      ['weaver', 'Weaver'],
      ['windrush', 'Windrush']
    ].map(([lineId = '', name = '']) => lineMark(lineId, name));
    expect(marks).toEqual(['C', 'C', 'E', 'DLR', 'W&C', 'Lib', 'Lion', 'M', 'Wea', 'Win']);
  });

  it('heads a stop with an icon for each of its modes, and its letter if it has one, named with its network', () => {
    const { rerender } = render(<DepartureBoard {...SAMPLE.bus} stopLetter="E" />);
    expect(screen.getByRole('region', { name: 'TfL Elephant & Castle E' })).toBeInTheDocument();
    expect(modeIcons()).toEqual(['lucide-bus-front']);
    rerender(<DepartureBoard {...SAMPLE.tube} />);
    expect(modeIcons()).toEqual(['lucide-train-front']);
    // Trains of two kinds are one icon.
    const modes = ['metro', 'rail', 'tram', 'bus', 'water'];
    rerender(<DepartureBoard {...SAMPLE.tube} network="entur" stopName="Jernbanetorget" stopModes={modes} />);
    expect(screen.getByRole('region', { name: 'Ruter Jernbanetorget' })).toBeInTheDocument();
    expect(modeIcons()).toEqual(['lucide-train-front', 'lucide-tram-front', 'lucide-bus-front', 'lucide-ship']);
  });

  it("shows a departure that's only the timetable's as its clock time, dimmed, and a live one counting down", () => {
    const row = { detail: null, mode: 'tube', line: 'Northern', lineId: 'northern' };
    const soon = new Date(SAMPLE_NOW.getTime() + 5 * 60_000).toISOString();
    const later = new Date(SAMPLE_NOW.getTime() + 90 * 60_000).toISOString();
    const { unmount } = render(
      <DepartureBoard
        {...SAMPLE.tube}
        now={SAMPLE_NOW}
        departures={[
          { ...row, vehicleId: 'a', destination: 'Morden', expectedAt: soon },
          { ...row, vehicleId: 'b', destination: 'Edgware', expectedAt: later, scheduledAt: '05:42' }
        ]}
      />
    );
    expect(screen.getByText('05:42')).toHaveClass('dashboard-mins', 'scheduled');
    expect(screen.getByText('5')).not.toHaveClass('scheduled');
    expect(screen.getAllByText('min')).toHaveLength(1);
    unmount();
    render(
      <DepartureBoard
        {...SAMPLE.tube}
        departures={[{ ...row, vehicleId: 'b', destination: 'Edgware', expectedAt: later, scheduledAt: '5:42 AM' }]}
      />
    );
    expect(screen.getByText('AM').tagName).toBe('SMALL');
    expect(screen.getByText('AM').parentElement).toHaveTextContent(/^5:42AM$/);
  });

  it("mixes a stop's modes, each line drawn its network's way", () => {
    const row = { vehicleId: '', destination: 'Somewhere', detail: null, expectedAt: SAMPLE_NOW.toISOString() };
    const { unmount } = render(
      <DepartureBoard
        {...SAMPLE.tube}
        departures={[
          { ...row, vehicleId: 'a', mode: 'tube', line: 'Northern', lineId: 'northern' },
          { ...row, vehicleId: 'b', mode: 'bus', line: '12', lineId: '12' }
        ]}
      />
    );
    expect(screen.getByText('N')).toHaveClass('dashboard-line-mark');
    expect(screen.getByText('12')).toHaveClass('dashboard-route');
    unmount();
    render(
      <DepartureBoard
        {...SAMPLE.tube}
        network="entur"
        departures={[
          { ...row, vehicleId: 'a', mode: 'metro', line: '5', lineId: '5' },
          { ...row, vehicleId: 'b', mode: 'tram', line: '12', lineId: '12' },
          { ...row, vehicleId: 'c', mode: 'rail', line: 'VY190', lineId: 'vy190' }
        ]}
      />
    );
    // Norway's lines are all route numbers, coloured by mode, a long one squeezed into the same width.
    expect(screen.getByText('5')).toHaveAttribute('data-mode', 'metro');
    expect(screen.getByText('12')).toHaveAttribute('data-mode', 'tram');
    expect(screen.getByText('VY190')).toHaveAttribute('data-length', '5');
    expect(screen.queryByText('5')).not.toHaveClass('dashboard-line-mark');
  });
});

describe('BikesBoard', () => {
  it('draws the scooters further south over those further north, all over home, and dims them once stale', () => {
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(440);
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(244);
    const scooter = (key: string, latitude: number, fill: string) => ({
      key,
      latitude,
      longitude: 10.758,
      fill,
      ring: '#fff'
    });
    // Nearest first, as the card is given them; the drawing order is north to south.
    const { container } = render(
      <BikesBoard
        id="bikes"
        home={{ latitude: 59.912, longitude: 10.758 }}
        scooters={[
          scooter('middle', 59.9122, '#34d186'),
          scooter('south', 59.9115, '#f46b63'),
          scooter('north', 59.913, '#6bc64a')
        ]}
        now={SAMPLE_NOW}
        stale
      />
    );
    const pins = container.querySelector('.dashboard-bikes-pins');
    expect(pins).toHaveAttribute('data-stale', 'true');
    expect(pins?.firstElementChild).toHaveClass('dashboard-bikes-home');
    const fills = [...container.querySelectorAll('svg.dashboard-bikes-scooter')].map(pin =>
      pin.querySelectorAll('path')[1]?.getAttribute('fill')
    );
    expect(fills).toEqual(['#6bc64a', '#34d186', '#f46b63']);
  });
});

describe('mtaBullet', () => {
  it("writes GTFS's route ids as the MTA's bullets: an express as its line's diamond, the shuttles as S, SI as SIR", () => {
    expect(['1', 'A', 'W', '6X', '5X', '7X', 'FX', 'GS', 'FS', 'H', 'SI'].map(route => mtaBullet(route))).toEqual([
      { text: '1', express: false },
      { text: 'A', express: false },
      { text: 'W', express: false },
      { text: '6', express: true },
      { text: '5', express: true },
      { text: '7', express: true },
      { text: 'F', express: true },
      { text: 'S', express: false },
      { text: 'S', express: false },
      { text: 'S', express: false },
      { text: 'SIR', express: false }
    ]);
  });

  it('has a colour for every bullet, in its trunk line', () => {
    expect(MTA_LINE_COLOURS['3']).toEqual(['#EE352E', '#fff']);
    expect(MTA_LINE_COLOURS['Q']).toEqual(['#FCCC0A', '#000']);
    expect(MTA_LINE_COLOURS['S']).toEqual(['#808183', '#fff']);
    expect(MTA_LINE_COLOURS['SIR']).toEqual(['#0039A6', '#fff']);
    for (const bullet of '1234567ABCDEFGJLMNQRSWZ') expect(MTA_LINE_COLOURS[bullet]).toBeDefined();
  });
});

describe('LAMETRO_LINE_COLOURS', () => {
  it("has Metro's colour for each rail line, with black on the E's gold and the K's pink", () => {
    expect(LAMETRO_LINE_COLOURS).toEqual({
      A: ['#0072BC', '#fff'],
      B: ['#EB131B', '#fff'],
      C: ['#58A738', '#fff'],
      D: ['#A05DA5', '#fff'],
      E: ['#FDB913', '#000'],
      K: ['#E56DB1', '#000']
    });
  });
});

describe('railPages', () => {
  // The rail under the weather is 460px tall: the heading and six notices, or three notices and the status.
  const HEIGHT = 460;

  it('stacks the notices over the Tube status on one page when both fit', () => {
    expect(railPages(3, [panelHeight(4)], HEIGHT)).toEqual([{ from: 0, to: 3, panels: [0] }]);
  });

  it('pages the notices as many as fit, the status under the last page when it fits there', () => {
    expect(railPages(8, [panelHeight(2)], HEIGHT)).toEqual([
      { from: 0, to: 6, panels: [] },
      { from: 6, to: 8, panels: [0] }
    ]);
  });

  it('gives the status a page of its own when the last page has no room for it', () => {
    expect(railPages(6, [panelHeight(4)], HEIGHT)).toEqual([
      { from: 0, to: 6, panels: [] },
      { from: 6, to: 6, panels: [0] }
    ]);
  });

  it('shows the status alone without notices, and the empty notice board without either', () => {
    expect(railPages(0, [panelHeight(12)], HEIGHT)).toEqual([{ from: 0, to: 0, panels: [0] }]);
    expect(railPages(0, [], HEIGHT)).toEqual([{ from: 0, to: 0, panels: [] }]);
  });

  it("stacks the Tube's and the subway's status, and pages the subway's on when both don't fit under the notices", () => {
    expect(railPages(1, [panelHeight(3), panelHeight(3)], HEIGHT)).toEqual([{ from: 0, to: 1, panels: [0, 1] }]);
    expect(railPages(3, [panelHeight(4), panelHeight(5)], HEIGHT)).toEqual([
      { from: 0, to: 3, panels: [0] },
      { from: 3, to: 3, panels: [1] }
    ]);
    expect(railPages(0, [panelHeight(8), panelHeight(6)], HEIGHT)).toEqual([
      { from: 0, to: 0, panels: [0] },
      { from: 0, to: 0, panels: [1] }
    ]);
  });
});

describe('outlookDays', () => {
  // The rail under the weather is 460px tall.
  const HEIGHT = 460;

  it('shows every day over the Tube status when they fit', () => {
    expect(outlookDays(5, 0, [panelHeight(2)], HEIGHT)).toBe(5);
  });

  it('shows the days that fit over a few notices, and none when fewer than three would', () => {
    // Two notices and two status rows leave room for three days.
    expect(outlookDays(5, 2, [panelHeight(2)], HEIGHT)).toBe(3);
    expect(outlookDays(5, 3, [panelHeight(2)], HEIGHT)).toBe(0);
    expect(outlookDays(5, 0, [panelHeight(12)], HEIGHT)).toBe(0);
  });

  it('shows none without days or before the rail is measured', () => {
    expect(outlookDays(0, 0, [panelHeight(2)], HEIGHT)).toBe(0);
    expect(outlookDays(5, 0, [panelHeight(2)], 0)).toBe(0);
  });
});

describe('Outlook', () => {
  it("names each day and gives its low and high, its bar spanning its range of the outlook's", () => {
    render(
      <Outlook
        days={[
          { date: '2026-11-20', high: 12, low: 4, sky: 'cloudy' },
          { date: '2026-11-21', high: 8, low: 6, sky: 'rain' }
        ]}
      />
    );
    const [friday, saturday] = screen.getAllByRole('listitem') as [HTMLElement, HTMLElement];
    expect(friday).toHaveTextContent('Fri4°12°');
    expect(saturday).toHaveTextContent('Sat6°8°');
    const bar = saturday.querySelector<HTMLElement>(':scope .dashboard-outlook-range span');
    expect(bar?.style.left).toBe('25%');
    expect(bar?.style.width).toBe('25%');
  });
});

describe('RailPages', () => {
  it('opens a notice over the whole panel, outside the sliding pages', () => {
    render(<RailPages notices={SAMPLE.notices.notices} lineStatus={null} time={0} />);
    fireEvent.click(screen.getByRole('button', { name: /Weather warning/ }));
    const sheet = screen.getByRole('dialog');
    expect(sheet.closest('.dashboard-rail-pages')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('has no incidents panel while nothing is wrong at the Norwegian stops, just the notice board', () => {
    // Real time not working on tram 19: worth knowing, not an incident.
    const general = {
      summary: [{ value: 'Real time updates not working', language: 'en' }],
      validityPeriod: { startTime: '2026-11-17T00:00:00Z', endTime: null },
      severity: 'normal',
      reportType: 'general'
    };
    const tram = { id: 'RUT:Line:19', publicCode: '19', transportMode: 'tram', situations: [general] };
    const stopPlace = { name: 'Majorstuen', situations: [], quays: [{ lines: [tram] }], estimatedCalls: [] };
    const stopId = 'NSR:StopPlace:58381';
    const notices = {
      entur_stops: [
        { stop_id: stopId, situations: { fetched_at: SAMPLE_NOW.toISOString(), stop_id: stopId, data: { stopPlace } } }
      ]
    } as unknown as DeviceNotices;

    render(<RailPages notices={[]} lineStatus={null} incidents={toLineIncidents(notices, SAMPLE_NOW)} time={0} />);

    expect(screen.getByRole('heading', { name: /Notice board/ })).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Disruptions' })).not.toBeInTheDocument();
  });
});

describe('Dashboard', () => {
  it('scales the 1280×800 panel to the tighter of the space’s width and height, centred', () => {
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe = vi.fn();
        disconnect = vi.fn();
      }
    );
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1024);
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(600);
    const { container } = render(
      <Dashboard
        tabBar={{ ...SAMPLE.tabBar, onSelect: vi.fn(), onSearch: null }}
        {...sampleDashboard(SAMPLE_NOW, '24h')}
      />
    );
    expect(container.querySelector('.dashboard-scaler')).toHaveStyle({
      transform: 'translate(32px, 0px) scale(0.75)'
    });
  });
});

describe('useSimulatedNow', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
  });

  it('runs on from the sample time and goes back to the start after twelve minutes', () => {
    const { result } = renderHook(() => useSimulatedNow());
    expect(result.current).toEqual(SAMPLE_NOW);
    act(() => {
      vi.advanceTimersByTime(90_000);
    });
    expect(result.current.getTime()).toBe(SAMPLE_NOW.getTime() + 90_000);
    act(() => {
      vi.advanceTimersByTime(11 * 60_000);
    });
    expect(result.current.getTime()).toBe(SAMPLE_NOW.getTime() + 30_000);
  });
});
