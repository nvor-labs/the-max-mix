import type { TouchscreenConfig } from 'countdown-api';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fixture from '../../../vendor/countdown-api/src/countdown_api/fixtures/touchscreen.json';
import { stubRuntimeConfig } from '../config/runtimeConfig';
import { cachedDeviceConfig, forgetDeviceConfig } from './config';
import { isSeedFromProdPending } from './registration';
import { copyConfig, seedConfigFromProduction } from './seedConfig';

const RUN = 'https://api.countdown.run';
const BUILD = 'https://api.countdown.build';
const PI = 'http://127.0.0.1:7341';
const SECRET = 'beta-secret';

// A new device on the dev server, with its defaults: production's config differs from it in a few sections only.
const DEV = fixture.config as TouchscreenConfig;
const PRODUCTION: TouchscreenConfig = {
  ...DEV,
  clock_format: '12h',
  language: 'nb',
  holidays: { days_ahead: 7 },
  display: { ...DEV.display, brightness: 40 }
};

/** A Pi moved from stable to beta, set up on production with `production`'s config, and paired on the dev server. */
function movedFromProduction(production: TouchscreenConfig = PRODUCTION) {
  localStorage.setItem(
    `maxmix.identityFor:${RUN}`,
    JSON.stringify({
      'maxmix.deviceSecret': 'stable-secret',
      'maxmix.deviceId': 'stable-device',
      'maxmix.deviceConfig': JSON.stringify(production)
    })
  );
  localStorage.setItem('maxmix.deviceApi', BUILD);
  localStorage.setItem('maxmix.seedFromProdPending', '1');
  localStorage.setItem('maxmix.deviceSecret', SECRET);
  localStorage.setItem('maxmix.deviceId', 'beta-device');
}

interface Saved {
  section: string;
  ifMatch: string | null;
  body: unknown;
}

/**
 * The dev server: its config and version, which each section saved moves on, as countdown-server's PUT does. `refuse`
 * answers a section's save with that status instead. `token` is the one the Pi keeps for the dev server's device,
 * which every call then carries in place of the secret.
 */
function devServer({
  config = DEV,
  refuse = {},
  token = null
}: { config?: TouchscreenConfig; refuse?: Record<string, number>; token?: string | null } = {}) {
  let current: TouchscreenConfig = structuredClone(config);
  let version = 1;
  const saved: Saved[] = [];
  const origins = new Set<string>();
  const reply = (status: number, body?: unknown) =>
    new Response(body === undefined ? null : JSON.stringify(body), {
      status,
      headers: { 'Content-Type': 'application/json', ETag: `"v${version}"` }
    });
  const fetch = vi.fn((input: string | URL | Request, init?: RequestInit) => {
    const request = new Request(input, init);
    const { origin, pathname, search } = new URL(request.url);
    origins.add(origin);
    if (origin === PI) {
      expect(pathname + search).toBe(`/oauth/token?api=${encodeURIComponent(BUILD)}`);
      return Promise.resolve(token ? Response.json({ accessToken: token }) : new Response(null, { status: 404 }));
    }
    expect(request.headers.get('Authorization')).toBe(`Bearer ${token ?? SECRET}`);
    if (pathname === '/api/devices/config' && request.method === 'GET') return Promise.resolve(reply(200, current));
    const section = /^\/api\/devices\/config\/(\w+)$/.exec(pathname)?.[1];
    if (!section || request.method !== 'PUT') return Promise.resolve(reply(404));
    return request.json().then((body: unknown) => {
      saved.push({ section, ifMatch: request.headers.get('If-Match'), body });
      const status = refuse[section];
      if (status) return reply(status, { error: 'refused' });
      if (request.headers.get('If-Match') !== `"v${version}"`) return reply(409, { error: 'changed' });
      current = { ...current, [section]: body };
      version += 1;
      return reply(200, current);
    });
  });
  vi.stubGlobal('fetch', fetch);
  return { fetch, saved, origins, config: () => current };
}

beforeEach(() => {
  forgetDeviceConfig();
  localStorage.clear();
  stubRuntimeConfig('countdownApi', BUILD);
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  history.replaceState(null, '', '/');
});

describe('seedConfigFromProduction', () => {
  it("saves each of production's sections that differs, one after another, each on the version the one before answered", async () => {
    movedFromProduction();
    const server = devServer();
    const seeded = await seedConfigFromProduction();
    expect(server.saved).toEqual([
      { section: 'clock_format', ifMatch: '"v1"', body: '12h' },
      { section: 'language', ifMatch: '"v2"', body: 'nb' },
      { section: 'display', ifMatch: '"v3"', body: PRODUCTION.display },
      { section: 'holidays', ifMatch: '"v4"', body: { days_ahead: 7 } }
    ]);
    expect(seeded).toEqual(PRODUCTION);
    expect(cachedDeviceConfig()).toEqual(PRODUCTION);
    expect(isSeedFromProdPending()).toBe(false);
  });

  it('reads and writes the dev server with the token the Pi keeps for its device there, and asks production nothing', async () => {
    history.replaceState(null, '', '/?kiosk=1');
    movedFromProduction();
    const server = devServer({ token: 'a-dev-token' });
    await expect(seedConfigFromProduction()).resolves.toEqual(PRODUCTION);
    expect(server.saved).toHaveLength(4);
    expect(server.origins).toEqual(new Set([PI, BUILD]));
  });

  it('copies with the secret on a kiosk whose Pi has no client for the dev server', async () => {
    history.replaceState(null, '', '/?kiosk=1');
    movedFromProduction();
    const server = devServer();
    await expect(seedConfigFromProduction()).resolves.toEqual(PRODUCTION);
    expect(server.saved).toHaveLength(4);
  });

  it('leaves the weather without a place, the notice board without a postcode, and sections production never had', async () => {
    const production = {
      ...PRODUCTION,
      weather: { location: '', key: null },
      notice_board: { postcode: null, country: null, address: null }
    } as TouchscreenConfig;
    delete production.lyrics;
    movedFromProduction(production);
    const server = devServer({ config: { ...DEV, lyrics: { size: 'small', align: 'left' } } });
    await seedConfigFromProduction();
    const sections = server.saved.map(save => save.section);
    expect(sections).not.toContain('weather');
    expect(sections).not.toContain('notice_board');
    expect(sections).not.toContain('lyrics');
    expect(server.config().weather).toEqual(DEV.weather);
  });

  it('goes on past a section the server refuses, and still keeps the config and drops the mark', async () => {
    movedFromProduction();
    const server = devServer({ refuse: { language: 400, display: 503 } });
    const seeded = await seedConfigFromProduction();
    expect(server.saved.map(save => [save.section, save.ifMatch])).toEqual([
      ['clock_format', '"v1"'],
      ['language', '"v2"'],
      ['display', '"v2"'],
      ['holidays', '"v2"']
    ]);
    expect(seeded).toEqual({ ...DEV, clock_format: '12h', holidays: { days_ahead: 7 } });
    expect(cachedDeviceConfig()).toEqual(seeded);
    expect(isSeedFromProdPending()).toBe(false);
  });

  it('reads the config again when it changed under the copy, and goes on from there', async () => {
    movedFromProduction();
    const server = devServer({ refuse: { clock_format: 409 } });
    await seedConfigFromProduction();
    expect(server.fetch.mock.calls.filter(([, init]) => (init?.method ?? 'GET') === 'GET')).toHaveLength(2);
    expect(server.saved.map(save => save.section)).toEqual(['clock_format', 'language', 'display', 'holidays']);
    expect(server.config()).toEqual({ ...PRODUCTION, clock_format: DEV.clock_format });
  });

  it('leaves the copy for the next start when the server cannot be reached', async () => {
    movedFromProduction();
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.reject(new TypeError('Failed to fetch')))
    );
    await expect(seedConfigFromProduction()).resolves.toBeNull();
    expect(isSeedFromProdPending()).toBe(true);
    devServer({ config: { ...DEV } }).fetch.mockResolvedValueOnce(new Response(null, { status: 503 }));
    await expect(seedConfigFromProduction()).resolves.toBeNull();
    expect(isSeedFromProdPending()).toBe(true);
    expect(cachedDeviceConfig()).toBeNull();
  });

  it('asks nothing on production, without the mark, or before the kiosk is paired on beta', async () => {
    const server = devServer();
    // Never moved from production.
    await expect(seedConfigFromProduction()).resolves.toBeNull();
    // Moved, but not paired on beta yet: the copy waits.
    movedFromProduction();
    localStorage.removeItem('maxmix.deviceId');
    await expect(seedConfigFromProduction()).resolves.toBeNull();
    expect(isSeedFromProdPending()).toBe(true);
    // On production itself, whatever is marked: nothing ever goes that way.
    localStorage.setItem('maxmix.deviceId', 'beta-device');
    stubRuntimeConfig('countdownApi', RUN);
    await expect(seedConfigFromProduction()).resolves.toBeNull();
    expect(server.fetch).not.toHaveBeenCalled();
  });

  it('drops the mark when production left no config to copy', async () => {
    movedFromProduction();
    localStorage.setItem(`maxmix.identityFor:${RUN}`, JSON.stringify({ 'maxmix.deviceId': 'stable-device' }));
    const server = devServer();
    await expect(seedConfigFromProduction()).resolves.toBeNull();
    expect(isSeedFromProdPending()).toBe(false);
    expect(server.fetch).not.toHaveBeenCalled();
  });

  it('makes one copy for calls made while it is under way', async () => {
    movedFromProduction();
    const server = devServer();
    const [first, second] = await Promise.all([seedConfigFromProduction(), seedConfigFromProduction()]);
    expect(first).toEqual(PRODUCTION);
    expect(second).toBe(first);
    expect(server.saved).toHaveLength(4);
    // Once made, there is nothing more to copy.
    await expect(seedConfigFromProduction()).resolves.toBeNull();
    expect(server.saved).toHaveLength(4);
  });
});

describe('copyConfig', () => {
  const KEPT: TouchscreenConfig = {
    ...DEV,
    clock_format: '12h',
    weather: { ...DEV.weather, key: 'kept-place' },
    notice_board: { ...DEV.notice_board, postcode: '0150' }
  };
  const sections = ({ saved }: ReturnType<typeof devServer>) => saved.map(({ section }) => section);

  it('leaves the place this run has set, and saves the rest', async () => {
    movedFromProduction();
    const server = devServer({ config: { ...DEV, notice_board: { ...DEV.notice_board, postcode: '5003' } } });
    await copyConfig(KEPT, 'the kept', true);
    expect(cachedDeviceConfig()?.notice_board.postcode).toBe('5003');
    expect(sections(server)).toEqual(['clock_format']);
  });

  it('saves the kept place when this run has set none, as with Location skipped', async () => {
    movedFromProduction();
    const server = devServer({ config: { ...DEV, notice_board: { ...DEV.notice_board, postcode: null } } });
    await copyConfig(KEPT, 'the kept', true);
    expect(cachedDeviceConfig()?.notice_board.postcode).toBe('0150');
    expect(sections(server)).toEqual(['clock_format', 'weather', 'notice_board']);
  });

  it('says when the server stopped answering halfway, and saves only what is left the next time', async () => {
    movedFromProduction();
    const server = devServer();
    const answer = server.fetch.getMockImplementation();
    let calls = 0;
    server.fetch.mockImplementation((input, init) => {
      calls += 1;
      if (calls === 3) return Promise.reject(new TypeError('offline'));
      return answer ? answer(input, init) : Promise.reject(new Error('no server'));
    });
    vi.spyOn(console, 'warn').mockReturnValue();
    expect(await copyConfig(KEPT, 'the kept')).toMatchObject({ isWhole: false });
    expect(sections(server)).toEqual(['clock_format']);
    expect(await copyConfig(KEPT, 'the kept')).toMatchObject({ isWhole: true });
    expect(sections(server)).toEqual(['clock_format', 'weather']);
  });
});
