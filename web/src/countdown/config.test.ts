import type { TouchscreenConfig } from 'countdown-api';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fixture from '../../../vendor/countdown-api/src/countdown_api/fixtures/touchscreen.json';
import { putConfigSection } from '../../../vendor/countdown-api/src/countdown_api/client';
import { stubRuntimeConfig } from '../config/runtimeConfig';
import { cachedDeviceConfig, forgetDeviceConfig, loadDeviceConfig, saveConfigSection, serverClient } from './config';
import * as registration from './registration';

const SECRET = fixture.registration.secret;

function register() {
  vi.spyOn(registration, 'deviceCredentials').mockReturnValue({ deviceId: fixture.device_id, secret: SECRET });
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
  forgetDeviceConfig();
  localStorage.clear();
  stubRuntimeConfig('countdownApi', 'https://countdown.build');
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  history.replaceState(null, '', '/');
});

describe('serverClient', () => {
  const PI_TOKEN = 'http://127.0.0.1:7341/oauth/token?api=https%3A%2F%2Fcountdown.build';
  /** The Pi answers `pi()` when asked for the token; the server answers the config. Keeps who was asked, and as whom. */
  function serve(pi: () => Response | Error) {
    const asked: [string, string | null][] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn((...sent: Parameters<typeof globalThis.fetch>) => {
        const request = new Request(...sent);
        asked.push([request.url, request.headers.get('Authorization')]);
        if (!request.url.startsWith('http://127.0.0.1:7341/')) return Promise.resolve(Response.json(fixture.config));
        const answered = pi();
        return answered instanceof Error ? Promise.reject(answered) : Promise.resolve(answered);
      })
    );
    return asked;
  }

  it('is none before the kiosk is registered, or with no server', () => {
    expect(serverClient()).toBeNull();
    register();
    expect(serverClient()).toMatchObject({ baseUrl: 'https://countdown.build', secret: SECRET });
    stubRuntimeConfig('countdownApi', '');
    expect(serverClient()).toBeNull();
  });

  it("sends the token the Pi keeps for the kiosk's device, read anew for each call", async () => {
    history.replaceState(null, '', '/?kiosk=1');
    register();
    let token = 'a-token';
    const asked = serve(() => Response.json({ accessToken: token, expiresAt: 1_800_000_000_000 }));
    await expect(loadDeviceConfig()).resolves.toEqual(fixture.config);
    token = 'the-next-token';
    await loadDeviceConfig();
    expect(asked).toEqual([
      [PI_TOKEN, null],
      ['https://countdown.build/api/devices/config', 'Bearer a-token'],
      [PI_TOKEN, null],
      ['https://countdown.build/api/devices/config', 'Bearer the-next-token']
    ]);
  });

  it('sends the secret while the Pi has no client, cannot reach Pocket ID, or cannot be reached itself', async () => {
    history.replaceState(null, '', '/?kiosk=1');
    register();
    const answersOfNone = [
      new Response(null, { status: 404 }),
      Response.json({ error: 'unreachable' }, { status: 503 }),
      new TypeError('Failed to fetch')
    ];
    for (const none of answersOfNone) {
      const asked = serve(() => none);
      // eslint-disable-next-line no-await-in-loop
      await expect(loadDeviceConfig()).resolves.toEqual(fixture.config);
      expect(asked.at(-1)).toEqual(['https://countdown.build/api/devices/config', `Bearer ${SECRET}`]);
    }
  });

  /** The server refuses each of `refusals` as a bearer; the Pi's tokens are `kept`, and `renewed` when asked for a new one. */
  function refuse(refusals: string[], kept: string, renewed: string) {
    history.replaceState(null, '', '/?kiosk=1');
    register();
    const asked: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (...sent: Parameters<typeof globalThis.fetch>) => {
        const request = new Request(...sent);
        if (request.url.startsWith('http://127.0.0.1:7341/')) {
          const accessToken = request.url.includes('refresh=1') ? renewed : kept;
          return accessToken ? Response.json({ accessToken }) : new Response(null, { status: 503 });
        }
        const bearer = request.headers.get('Authorization')?.replace('Bearer ', '') ?? '';
        asked.push(
          `${request.method} ${bearer} ${request.headers.get('If-Match') ?? ''} ${await request.text()}`.trim()
        );
        return refusals.includes(bearer) ? new Response('no', { status: 401 }) : Response.json(fixture.config);
      })
    );
    return asked;
  }

  it('sends a call again with a new token when the server refuses the one it had', async () => {
    const asked = refuse(['old'], 'old', 'new');
    await expect(loadDeviceConfig()).resolves.toEqual(fixture.config);
    expect(asked).toEqual(['GET old', 'GET new']);
  });

  it('goes on with the secret when the server refuses the new token too, or there is no new one', async () => {
    const asked = refuse(['old', 'new'], 'old', 'new');
    await expect(loadDeviceConfig()).resolves.toEqual(fixture.config);
    expect(asked).toEqual(['GET old', 'GET new', `GET ${SECRET}`]);
    const askedWithNone = refuse(['old'], 'old', '');
    await expect(loadDeviceConfig()).resolves.toEqual(fixture.config);
    expect(askedWithNone).toEqual(['GET old', `GET ${SECRET}`]);
  });

  it('asks the server for the client again, once a minute at most, when it refuses tokens Pocket ID gives for it', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    refuse(['old', 'new'], 'old', 'new');
    localStorage.setItem('maxmix.deviceId', fixture.device_id);
    localStorage.setItem('maxmix.deviceSecret', SECRET);
    const renewals = () =>
      vi
        .mocked(fetch)
        .mock.calls.filter(([input]) => input instanceof URL && input.href.endsWith('/api/devices/oauth-client'));
    await loadDeviceConfig();
    await loadDeviceConfig();
    expect(renewals()).toHaveLength(1);
    expect(new Headers(renewals()[0]?.[1]?.headers).get('Authorization')).toBe(`Bearer ${SECRET}`);
    vi.setSystemTime(Date.now() + registration.CLIENT_RENEWAL_INTERVAL_MS);
    await loadDeviceConfig();
    expect(renewals()).toHaveLength(2);
    vi.useRealTimers();
  });

  it("takes the server's word for it when it refuses the secret", async () => {
    const asked = refuse(['old', 'new', SECRET], 'old', 'new');
    await expect(loadDeviceConfig()).resolves.toBeNull();
    expect(asked).toHaveLength(3);
    const askedWithSecret = refuse([SECRET], '', '');
    await expect(loadDeviceConfig()).resolves.toBeNull();
    expect(askedWithSecret).toEqual([`GET ${SECRET}`]);
  });

  it('sends the whole of a save again, its version and body included', async () => {
    const asked = refuse(['old'], 'old', 'new');
    const client = serverClient();
    if (!client) throw new Error('The kiosk is registered.');
    const headers = { 'If-Match': '"7"' };
    await putConfigSection(client, { section: 'weather' }, {}, fixture.config.weather, { headers });
    expect(asked).toHaveLength(2);
    expect(asked[0]).toMatch(/^PUT old "7" \{/);
    expect(asked[1]).toBe(asked[0]?.replace('old', 'new'));
  });

  it('asks no Pi for a token in a browser that is not the kiosk, and sends the secret', async () => {
    register();
    const asked = serve(() => Response.json({ accessToken: 'a-token' }));
    await loadDeviceConfig();
    expect(asked).toEqual([['https://countdown.build/api/devices/config', `Bearer ${SECRET}`]]);
  });
});

describe('loadDeviceConfig', () => {
  it('asks nothing of the server before the kiosk is registered', async () => {
    const fetch = answer(200, fixture.config);
    await expect(loadDeviceConfig()).resolves.toBeNull();
    expect(fetch).not.toHaveBeenCalled();
  });

  it('gets the config with the device secret, and keeps it', async () => {
    register();
    const fetch = answer(200, fixture.config);
    await expect(loadDeviceConfig()).resolves.toEqual(fixture.config);
    const [input, init] = fetch.mock.calls[0] ?? [''];
    const request = new Request(input, init);
    expect(request.url).toBe('https://countdown.build/api/devices/config');
    expect(request.method).toBe('GET');
    expect(request.headers.get('Authorization')).toBe(`Bearer ${SECRET}`);
    expect(cachedDeviceConfig()).toEqual(fixture.config);
  });

  it('falls back to the last config when the server refuses or cannot be reached', async () => {
    register();
    answer(200, fixture.config);
    await loadDeviceConfig();

    answer(401);
    await expect(loadDeviceConfig()).resolves.toEqual(fixture.config);
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.reject(new TypeError('Failed to fetch')))
    );
    await expect(loadDeviceConfig()).resolves.toEqual(fixture.config);
  });

  it("takes no e-paper screen's config", async () => {
    register();
    answer(200, { ...fixture.config, type: 'epaper' });
    await expect(loadDeviceConfig()).resolves.toBeNull();
    expect(cachedDeviceConfig()).toBeNull();
  });

  it("gives countdown-api's example config in a build that mocks the server", async () => {
    vi.stubEnv('VITE_COUNTDOWN_CONFIG', 'mock');
    const fetch = answer(500);
    await expect(loadDeviceConfig()).resolves.toEqual(fixture.config);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('ignores a kept config it cannot read', async () => {
    localStorage.setItem('maxmix.deviceConfig', '{');
    await expect(loadDeviceConfig()).resolves.toBeNull();
    localStorage.setItem('maxmix.deviceConfig', JSON.stringify({ type: 'epaper' }));
    expect(cachedDeviceConfig()).toBeNull();
  });

  it('forgets the kept config, and copes without storage', () => {
    localStorage.setItem('maxmix.deviceConfig', JSON.stringify(fixture.config));
    forgetDeviceConfig();
    expect(cachedDeviceConfig()).toBeNull();
    vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    expect(() => forgetDeviceConfig()).not.toThrow();
  });
});

describe('saveConfigSection', () => {
  const OWNED = fixture.config as TouchscreenConfig;
  const SECTION = fixture.section_save;

  /** Answers the config with `etag` as its version, then loads it, as the kiosk does at start. */
  async function loaded(etag: string) {
    register();
    vi.stubGlobal(
      'fetch',
      vi.fn(() =>
        Promise.resolve(
          Response.json(fixture.config, {
            status: 200,
            headers: { 'Content-Type': 'application/json', ETag: etag }
          })
        )
      )
    );
    await loadDeviceConfig();
  }

  function saved(status = 200) {
    return vi.fn<(input: string | URL | Request, init?: RequestInit) => Promise<Response>>(() =>
      Promise.resolve(
        status === 200
          ? Response.json(SECTION.config, {
              status,
              headers: { 'Content-Type': 'application/json', ETag: SECTION.etag }
            })
          : new Response(null, { status })
      )
    );
  }

  it('puts the section whole with the version it was changed from, and keeps the answer and its version', async () => {
    await loaded(SECTION.if_match);
    const fetch = saved();
    vi.stubGlobal('fetch', fetch);
    const result = await saveConfigSection('style', SECTION.body as TouchscreenConfig['style']);
    expect(result).toEqual({ saved: SECTION.config });
    const [input, init] = fetch.mock.calls[0] ?? [''];
    const request = new Request(input, init);
    expect(request.method).toBe('PUT');
    expect(request.url).toBe(`https://countdown.build/api/devices/config/${SECTION.section}`);
    expect(request.headers.get('Authorization')).toBe(`Bearer ${SECRET}`);
    expect(request.headers.get('If-Match')).toBe(SECTION.if_match);
    await expect(request.json()).resolves.toEqual(SECTION.body);
    expect(cachedDeviceConfig()).toEqual(SECTION.config);

    // The next save goes from the version this one answered.
    await saveConfigSection('clock_format', '12h');
    const [nextInput, nextInit] = fetch.mock.calls[1] ?? [''];
    expect(new Request(nextInput, nextInit).headers.get('If-Match')).toBe(SECTION.etag);
  });

  it('sends saves one at a time, each from the version the one before answered', async () => {
    await loaded(SECTION.if_match);
    const fetch = saved();
    vi.stubGlobal('fetch', fetch);
    await Promise.all([
      saveConfigSection('clock_format', '12h'),
      saveConfigSection('display', { ...OWNED.display, sleep_minutes: 30 })
    ]);
    const versions = fetch.mock.calls.map(([input, init]) => new Request(input, init).headers.get('If-Match'));
    expect(versions).toEqual([SECTION.if_match, SECTION.etag]);
  });

  it('calls a stale or missing version a conflict, and anything else that goes wrong a failure', async () => {
    register();
    const fetch = saved();
    vi.stubGlobal('fetch', fetch);
    await expect(saveConfigSection('clock_format', '12h')).resolves.toEqual({ error: 'conflict' });
    expect(fetch).not.toHaveBeenCalled();

    await loaded(SECTION.if_match);
    vi.stubGlobal('fetch', saved(409));
    await expect(saveConfigSection('clock_format', '12h')).resolves.toEqual({ error: 'conflict' });
    vi.stubGlobal('fetch', saved(428));
    await expect(saveConfigSection('clock_format', '12h')).resolves.toEqual({ error: 'conflict' });
    vi.stubGlobal('fetch', saved(400));
    await expect(saveConfigSection('clock_format', '12h')).resolves.toEqual({ error: 'failed' });
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.reject(new TypeError('Failed to fetch')))
    );
    await expect(saveConfigSection('clock_format', '12h')).resolves.toEqual({ error: 'failed' });
  });

  it('saves nothing before the kiosk is registered', async () => {
    const fetch = saved();
    vi.stubGlobal('fetch', fetch);
    await expect(saveConfigSection('clock_format', '12h')).resolves.toEqual({ error: 'failed' });
    expect(fetch).not.toHaveBeenCalled();
  });

  it('answers as the server would in a build that mocks it', async () => {
    vi.stubEnv('VITE_COUNTDOWN_CONFIG', 'mock');
    const fetch = answer(500);
    await expect(saveConfigSection('clock_format', '12h')).resolves.toEqual({
      saved: { ...OWNED, clock_format: '12h' }
    });
    await expect(saveConfigSection('display', { ...OWNED.display, sleep_minutes: 30 })).resolves.toEqual({
      saved: { ...OWNED, clock_format: '12h', display: { ...OWNED.display, sleep_minutes: 30 } }
    });
    expect(fetch).not.toHaveBeenCalled();
  });
});
