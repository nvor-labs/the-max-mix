// cspell:ignore Drammen
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fixture from '../../../vendor/countdown-api/src/countdown_api/fixtures/search.json';
import touchscreen from '../../../vendor/countdown-api/src/countdown_api/fixtures/touchscreen.json';
import panels from '../../../vendor/countdown-api/src/countdown_api/fixtures/device_panels.json';
import { stubRuntimeConfig } from '../config/runtimeConfig';
import * as registration from './registration';
import { SearchFailed, describeStop, learnStopNames, rememberStop, searchStops } from './search';

const SECRET = touchscreen.registration.secret;

function register() {
  vi.spyOn(registration, 'deviceCredentials').mockReturnValue({ deviceId: touchscreen.device_id, secret: SECRET });
}

function answer(status: number, body?: unknown) {
  const fetch = vi.fn<(input: string | URL | Request, init?: RequestInit) => Promise<Response>>(() =>
    Promise.resolve(
      new Response(body === undefined ? null : JSON.stringify(body), {
        status,
        headers: { 'Content-Type': 'application/json' }
      })
    )
  );
  vi.stubGlobal('fetch', fetch);
  return fetch;
}

beforeEach(() => {
  localStorage.clear();
  stubRuntimeConfig('countdownApi', 'https://api.countdown.build');
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('searchStops', () => {
  it("asks the screens' API with the device secret, and lists stations with their platforms under them", async () => {
    register();
    const fetch = answer(200, fixture.stops);
    const results = await searchStops(fixture.stops_query);
    const [input, init] = fetch.mock.calls[0] ?? [''];
    const request = new Request(input, init);
    expect(request.url).toBe('https://api.countdown.build/api/stops/search?q=oslo+s');
    expect(request.headers.get('Authorization')).toBe(`Bearer ${SECRET}`);
    expect(results.map(({ key, name, indent }) => ({ key, name, indent }))).toEqual([
      { key: 'entur:NSR:StopPlace:337', name: 'Oslo S', indent: false },
      { key: 'entur:NSR:Quay:7333', name: 'Oslo S', indent: true },
      { key: 'tfl:490000077E', name: 'Oval Station', indent: false }
    ]);
    expect(results[1]?.value).toEqual({ source: 'entur', id: 'NSR:Quay:7333' });
  });

  it('gives a London bus stop its letter, for its disc, and only its routes under it', async () => {
    register();
    answer(200, fixture.stops);
    const results = await searchStops(fixture.stops_query);
    expect(results.map(({ letter, detail }) => ({ letter, detail }))).toEqual([
      { letter: undefined, detail: 'Train & Metro • All platforms • L1, R10, 1, 2 (+12 more)' },
      { letter: undefined, detail: 'Platform 4 • towards Drammen • L1' },
      { letter: 'E', detail: '36, 185, 436' }
    ]);
  });

  it("shows the server's line under an LA Metro stop, which tells same-named bus stops apart by direction", async () => {
    register();
    const stop = { source: 'lametro', indent: false, area: 'Los Angeles' };
    answer(200, [
      {
        ...stop,
        id: 'LAMETRO:rail:80122S',
        name: '7th Street / Metro Center',
        value: { source: 'lametro', id: 'LAMETRO:rail:80122S' },
        mode: 'metro',
        letter: '',
        subtitle: 'Metro Rail • A, B, D, E',
        lines: ['A', 'B', 'D', 'E']
      },
      {
        ...stop,
        id: 'LAMETRO:bus:5765',
        name: 'Vermont / Sunset',
        value: { source: 'lametro', id: 'LAMETRO:bus:5765' },
        mode: 'bus',
        letter: 'NB',
        subtitle: 'Northbound • 206, 217, 754',
        lines: ['206', '217', '754']
      },
      {
        ...stop,
        id: 'LAMETRO:bus:5766',
        name: 'Vermont / Sunset',
        value: { source: 'lametro', id: 'LAMETRO:bus:5766' },
        mode: 'bus',
        letter: 'SB',
        subtitle: 'Southbound • 204, 754',
        lines: ['204', '754']
      }
    ]);
    const results = await searchStops('metro');
    expect(results.map(({ detail, letter }) => [detail, letter])).toEqual([
      ['Metro Rail • A, B, D, E', undefined],
      ['Northbound • 206, 217, 754', undefined],
      ['Southbound • 204, 754', undefined]
    ]);
    if (results[0]) rememberStop(results[0]);
    expect(describeStop({ source: 'lametro', id: 'LAMETRO:rail:80122S' }).detail).toBe(
      'Metro Rail • A, B, D, E · LA Metro'
    );
    expect(describeStop({ source: 'lametro', id: 'LAMETRO:bus:3' })).toEqual({
      name: 'LAMETRO:bus:3',
      detail: 'LA Metro'
    });
  });

  it("fails when the kiosk isn't registered, or the server refuses or can't be reached", async () => {
    const fetch = answer(200, fixture.stops);
    await expect(searchStops('oslo')).rejects.toBeInstanceOf(SearchFailed);
    expect(fetch).not.toHaveBeenCalled();
    register();
    answer(401, { error: 'unknown secret' });
    await expect(searchStops('oslo')).rejects.toBeInstanceOf(SearchFailed);
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.reject(new TypeError('Failed to fetch')))
    );
    await expect(searchStops('oslo')).rejects.toBeInstanceOf(SearchFailed);
  });
});

describe('a build that mocks the server', () => {
  it("searches countdown-api's example answer, asking nothing of the server", async () => {
    vi.stubEnv('VITE_COUNTDOWN_CONFIG', 'mock');
    const fetch = answer(500);
    const stops = await searchStops('anything');
    expect(stops.map(result => result.name)).toEqual(['Oslo S', 'Oslo S', 'Oval Station']);
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe('describeStop', () => {
  it("names a stop this kiosk added, and otherwise shows the stop's id", async () => {
    register();
    answer(200, fixture.stops);
    const [station] = await searchStops('oslo s');
    expect(describeStop({ source: 'entur', id: 'NSR:StopPlace:337' })).toEqual({
      name: 'NSR:StopPlace:337',
      detail: 'Entur'
    });
    if (station) rememberStop(station);
    expect(describeStop({ source: 'entur', id: 'NSR:StopPlace:337' })).toEqual({
      name: 'Oslo S',
      detail: 'Train & Metro • All platforms • L1, R10, 1, 2 (+12 more) · Entur'
    });
  });

  it('shows the id when the names kept are unreadable, or storage is unavailable', () => {
    localStorage.setItem('maxmix.savedStops', '{');
    expect(describeStop({ source: 'tfl', id: '490000077E' })).toEqual({ name: '490000077E', detail: 'TfL' });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('Quota exceeded');
    });
    rememberStop({
      key: 'tfl:490000077E',
      name: 'Oval Station',
      detail: '',
      indent: false,
      value: { source: 'tfl', id: '490000077E' }
    });
    expect(describeStop({ source: 'tfl', id: '490000077E' }).name).toBe('490000077E');
  });
});

describe('learnStopNames', () => {
  it("keeps the names of stops it doesn't know from their departures, and leaves the ones it knows", async () => {
    register();
    rememberStop({
      key: 'tfl:490000123W',
      name: 'Elephant & Castle',
      detail: '12, 35',
      letter: 'W',
      indent: false,
      value: { source: 'tfl', id: '490000123W' }
    });
    const fetch = answer(200, panels.arrivals);
    await expect(learnStopNames()).resolves.toBe(true);
    const [input, init] = fetch.mock.calls[0] ?? [''];
    expect(new Request(input, init).url).toBe('https://api.countdown.build/api/devices/arrivals');
    expect(describeStop({ source: 'tfl', id: '940GZZLUKNG' })).toEqual({
      name: 'Kennington',
      detail: 'TfL'
    });
    expect(describeStop({ source: 'tfl', id: '490000123W' })).toEqual({
      name: 'Elephant & Castle',
      detail: '12, 35 · TfL',
      letter: 'W'
    });
    await expect(learnStopNames()).resolves.toBe(false);
  });

  it("learns the lines of New York's stations from one search by the name they share", async () => {
    register();
    const station = (id: string, lines: string[]) => ({
      source: 'mta',
      id,
      name: 'Times Sq-42 St',
      value: { source: 'mta', id },
      area: 'New York',
      mode: 'subway',
      letter: '',
      subtitle: `Subway • ${lines.join(', ')}`,
      lines,
      indent: false
    });
    const found = [
      station('MTA:127', ['1', '2', '3']),
      station('MTA:902', ['S']),
      // Not saved on this kiosk.
      station('MTA:R16', ['N', 'Q', 'R', 'W'])
    ];
    const departures = { ...panels.arrivals.stops[0]?.departures, name: 'Times Sq-42 St', mode: 'subway' };
    const stops = ['MTA:127', 'MTA:902'].map(id => ({ source: 'mta', id, departures }));
    const asked: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn((input: string | URL | Request, init?: RequestInit) => {
        const { url } = new Request(input, init);
        asked.push(url);
        return Promise.resolve(Response.json(url.includes('/stops/search') ? found : { stops }));
      })
    );

    await expect(learnStopNames()).resolves.toBe(true);

    expect(describeStop({ source: 'mta', id: 'MTA:127' })).toEqual({
      name: 'Times Sq-42 St',
      detail: 'MTA',
      lines: ['1', '2', '3']
    });
    expect(describeStop({ source: 'mta', id: 'MTA:902' }).lines).toEqual(['S']);
    expect(describeStop({ source: 'mta', id: 'MTA:R16' }).name).toBe('MTA:R16');
    expect(asked).toEqual([
      'https://api.countdown.build/api/devices/arrivals',
      'https://api.countdown.build/api/stops/search?q=Times+Sq-42+St'
    ]);
    // Known now, so not searched for again.
    await expect(learnStopNames()).resolves.toBe(false);
    expect(asked).toHaveLength(3);
  });

  it('learns nothing when the kiosk is not registered or the server refuses', async () => {
    const fetch = answer(500);
    await expect(learnStopNames()).resolves.toBe(false);
    expect(fetch).not.toHaveBeenCalled();
    register();
    await expect(learnStopNames()).resolves.toBe(false);
  });
});
