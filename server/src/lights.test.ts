// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';
import { deviceAuth } from './device-auth.ts';
import type { CallResult, Follow, FollowHandlers, Session, SessionStore, TokenResult } from './home-assistant.ts';
import { fetchLightsConfig, Lights, parseLightsConfig, validConfigRequest, validSetRequest } from './lights.ts';
import type { ConfigRequest, LightsConfig, LightsStatus } from './lights.ts';
import { TokenError } from './oauth-client.ts';
import type { GetBearerToken } from './oauth-client.ts';

const HOME = 'https://home.example';
const REQUEST: ConfigRequest = { server: 'https://api.countdown.run', secret: 'device-secret' };
const CONFIG: LightsConfig = {
  url: HOME,
  lights: [
    { id: 'light.kitchen', name: 'Worktop' },
    { id: 'switch.kettle', name: null }
  ]
};
const CLIENT = { clientId: 'http://127.0.0.1:7341/', redirectUri: 'http://127.0.0.1:7341/lights/callback' };
const TOKEN = 'first.token.one';
const NEW_TOKEN = 'second.token.two';
const SECTION = { home_assistant_url: HOME, entities: [{ entity_id: 'light.kitchen', name: 'Worktop' }] };
const KITCHEN: LightsConfig = { url: HOME, lights: [{ id: 'light.kitchen', name: 'Worktop' }] };

/** countdown-server's config route, answering each request with the next status: the config with a 200. */
function configRoute(...statuses: number[]) {
  const left = [...statuses];
  const fetched = vi.fn<typeof fetch>(() => {
    const status = left.shift() ?? 500;
    const config = { type: 'touchscreen', lights: SECTION };
    return Promise.resolve(status === 200 ? Response.json(config) : new Response(null, { status }));
  });
  vi.stubGlobal('fetch', fetched);
  /** What each request came with, in turn. */
  const bearers = () => fetched.mock.calls.map(([, init]) => new Headers(init?.headers).get('Authorization'));
  return { fetched, bearers };
}

/** The screen's tokens, one answer per ask: a token, null for no client, or what asking fails with. */
function accessTokens(...given: (string | null | Error)[]) {
  const left = [...given];
  return vi.fn<GetBearerToken>(() => {
    const next = left.shift();
    if (next === undefined) return Promise.reject(new Error('No token was expected to be asked for.'));
    return typeof next === 'string' || next === null ? Promise.resolve(next) : Promise.reject(next);
  });
}

/** The config's lights as a caller with these tokens reads them. */
const fetchConfigWith = (getBearerToken: GetBearerToken) => fetchLightsConfig(REQUEST, deviceAuth({ getBearerToken }));

/** Pocket ID would not have the client: what asking for a token then fails with. */
const refusal = (status: number) =>
  new TokenError('refused', `No token for https://api.countdown.run: Pocket ID answered ${status}.`);

const nothingToStop = () => {
  // Nothing is followed while signed out.
};

/** Lights that read the config themselves, with `getBearerToken`, signed out of Home Assistant. */
function tokenLights(getBearerToken?: GetBearerToken) {
  const warnings: string[] = [];
  const store: SessionStore = {
    save: () => Promise.resolve(),
    read: () => Promise.resolve(null),
    remove: () => Promise.resolve()
  };
  const subject = new Lights({
    store,
    follow: () => nothingToStop,
    call: () => Promise.resolve('done'),
    getBearerToken,
    warn: line => {
      warnings.push(line);
    }
  });
  return { subject, warnings };
}

const idsOf = (status: LightsStatus) => status.lights.map(light => light.id);
const SESSION: Session = { url: HOME, clientId: 'https://client.example/', refreshToken: 'refresh-1' };
const KITCHEN_ON = {
  a: {
    'light.kitchen': {
      s: 'on',
      a: { brightness: 128, friendly_name: 'Kitchen', supported_color_modes: ['brightness'] }
    }
  }
};

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

interface Following {
  url: string;
  token: string;
  ids: string[];
  handlers: FollowHandlers;
  isStopped: boolean;
}

/** The next answer of a list, whose last one is given again after. */
const nextOf = <T>(answers: T[], fallback: T): T => (answers.length > 1 ? answers.shift() : answers[0]) ?? fallback;

/** Lights with a fake Home Assistant: `tokens` are what each refresh answers, in turn (the last one again after). */
function lights(
  options: { session?: Session | null; tokens?: TokenResult[]; calls?: CallResult[]; hasOwnClock?: boolean } = {}
) {
  let session = options.session === undefined ? SESSION : options.session;
  const tokens = options.tokens ?? [{ accessToken: 'access-1', expiresInMs: 1_800_000, refreshToken: null }];
  const results = options.calls ?? ['done'];
  const followings: Following[] = [];
  const called: [string, string, Record<string, unknown>][] = [];
  const store: SessionStore = {
    save: kept => {
      session = kept;
      return Promise.resolve();
    },
    read: () => Promise.resolve(session),
    remove: () => {
      session = null;
      return Promise.resolve();
    }
  };
  const follow: Follow = (url, token, ids, handlers) => {
    const following: Following = { url, token, ids, handlers, isStopped: false };
    followings.push(following);
    return () => {
      following.isStopped = true;
    };
  };
  let config: LightsConfig | null | 'failed' = CONFIG;
  let now = 0;
  const refresh = vi.fn(() => Promise.resolve(nextOf(tokens, { error: 'failed' })));
  const exchange = vi.fn<(url: string, clientId: string, code: string) => Promise<TokenResult>>(() =>
    Promise.resolve({ accessToken: 'access-new', expiresInMs: 1_800_000, refreshToken: 'refresh-new' })
  );
  const subject = new Lights({
    store,
    follow,
    call: (_url, token, service, data) => {
      called.push([token, service, data]);
      return Promise.resolve(nextOf(results, 'failed'));
    },
    fetchConfig: () => Promise.resolve(config),
    exchange,
    refresh,
    retryMs: 1000,
    ...(!options.hasOwnClock && { now: () => now })
  });
  const statuses: LightsStatus[] = [];
  subject.add(status => {
    statuses.push(status);
  });
  return {
    subject,
    followings,
    called,
    statuses,
    refresh,
    exchange,
    session: () => session,
    setNow: (time: number) => {
      now = time;
    },
    setConfig: (next: LightsConfig | null | 'failed') => {
      config = next;
    }
  };
}

describe('parseLightsConfig', () => {
  it('takes the address and the entities, with their names', () => {
    const section = {
      home_assistant_url: 'https://home.example/lovelace',
      entities: [{ entity_id: 'light.kitchen', name: ' Worktop ' }, { entity_id: 'switch.kettle' }]
    };
    expect(parseLightsConfig(section)).toEqual(CONFIG);
  });

  it('drops what is not a light, a switch or a group, and anything listed twice', () => {
    const entities = [
      { entity_id: 'lock.front_door' },
      { entity_id: 'light.kitchen' },
      { entity_id: 'light.kitchen', name: 'Again' },
      { entity_id: 'Light.Hall' },
      'light.hall',
      null
    ];
    expect(parseLightsConfig({ home_assistant_url: HOME, entities })?.lights).toEqual([
      { id: 'light.kitchen', name: null }
    ]);
  });

  it('takes a Home Assistant reached over plain http, as many are at home', () => {
    // eslint-disable-next-line sonarjs/no-clear-text-protocols -- plain http is what it takes
    const section = { home_assistant_url: 'http://homeassistant.local:8123', entities: [] };
    // eslint-disable-next-line sonarjs/no-clear-text-protocols -- plain http is what it takes
    expect(parseLightsConfig(section)).toEqual({ url: 'http://homeassistant.local:8123', lights: [] });
  });

  it('is nothing without a web address or a list', () => {
    expect(parseLightsConfig(null)).toBeNull();
    expect(parseLightsConfig({ entities: [] })).toBeNull();
    expect(parseLightsConfig({ home_assistant_url: 'ftp://home.example', entities: [] })).toBeNull();
    expect(parseLightsConfig({ home_assistant_url: HOME })).toBeNull();
  });
});

describe('the requests', () => {
  it('takes a server and a secret for the config', () => {
    expect(validConfigRequest({ server: 'https://api.countdown.run/api', secret: 'device-secret' })).toEqual(REQUEST);
    const build = { server: 'https://api.countdown.build', secret: 'device-secret' };
    expect(validConfigRequest(build)).toEqual(build);
    expect(validConfigRequest({ server: 'api.countdown.run', secret: 'device-secret' })).toBeNull();
    expect(validConfigRequest({ server: 'https://api.countdown.run', secret: 'two words' })).toBeNull();
    expect(validConfigRequest(null)).toBeNull();
  });

  it('takes only a countdown-server it knows, since the device secret goes there', () => {
    for (const server of ['https://evil.example', 'https://countdown.run', 'https://api.countdown.run:8443']) {
      expect(validConfigRequest({ server, secret: 'device-secret' })).toBeNull();
    }
    const allowed = new Set(['https://api.example']);
    expect(validConfigRequest({ server: 'https://api.example/x', secret: 'device-secret' }, allowed)).toEqual({
      server: 'https://api.example',
      secret: 'device-secret'
    });
    expect(validConfigRequest(REQUEST, allowed)).toBeNull();
  });

  it('takes on, off and a brightness for a light', () => {
    expect(validSetRequest({ id: 'light.kitchen', on: false })).toEqual({
      id: 'light.kitchen',
      on: false,
      brightness: null,
      colour: null
    });
    expect(validSetRequest({ id: 'light.kitchen', on: true, brightness: 100 })).toEqual({
      id: 'light.kitchen',
      on: true,
      brightness: 100,
      colour: null
    });
    expect(validSetRequest({ id: 'light.kitchen', on: true, brightness: 0 })).toBeNull();
    expect(validSetRequest({ id: 'light.kitchen', on: false, brightness: 50 })).toBeNull();
    expect(validSetRequest({ id: 'switch.kettle', on: true, brightness: 50 })).toBeNull();
    expect(validSetRequest({ id: 'light.kitchen', on: 'yes' })).toBeNull();
    expect(validSetRequest({ id: 'cover.garage', on: true })).toBeNull();
  });

  it('takes a colour for a light being turned on, as a hue or a white', () => {
    expect(validSetRequest({ id: 'light.kitchen', on: true, colour: { hue: 240, saturation: 100 } })).toEqual({
      id: 'light.kitchen',
      on: true,
      brightness: null,
      colour: { hue: 240, saturation: 100 }
    });
    expect(validSetRequest({ id: 'light.kitchen', on: true, brightness: 50, colour: { kelvin: 2700 } })).toEqual({
      id: 'light.kitchen',
      on: true,
      brightness: 50,
      colour: { kelvin: 2700 }
    });
    expect(validSetRequest({ id: 'light.kitchen', on: false, colour: { kelvin: 2700 } })).toBeNull();
    expect(validSetRequest({ id: 'switch.kettle', on: true, colour: { kelvin: 2700 } })).toBeNull();
    expect(validSetRequest({ id: 'light.kitchen', on: true, colour: { hue: 400, saturation: 100 } })).toBeNull();
    expect(validSetRequest({ id: 'light.kitchen', on: true, colour: { hue: 10 } })).toBeNull();
    expect(validSetRequest({ id: 'light.kitchen', on: true, colour: { kelvin: 2700, hue: 10 } })).toBeNull();
    expect(validSetRequest({ id: 'light.kitchen', on: true, colour: 'red' })).toBeNull();
  });
});

describe('fetchLightsConfig', () => {
  it('reads the lights from the device config, with the secret', async () => {
    const section = { home_assistant_url: HOME, entities: [{ entity_id: 'light.kitchen', name: 'Worktop' }] };
    const fetched = vi.fn<typeof fetch>(() => Promise.resolve(Response.json({ type: 'touchscreen', lights: section })));
    vi.stubGlobal('fetch', fetched);
    expect(await fetchLightsConfig(REQUEST)).toEqual({ url: HOME, lights: [{ id: 'light.kitchen', name: 'Worktop' }] });
    const [url, init] = fetched.mock.calls[0] ?? [];
    expect((url as URL).href).toBe('https://api.countdown.run/api/devices/config');
    expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer device-secret');
  });

  it('is null for a config without lights, and failed when the config cannot be read', async () => {
    vi.stubGlobal('fetch', () => Promise.resolve(Response.json({ type: 'touchscreen' })));
    expect(await fetchLightsConfig(REQUEST)).toBeNull();
    vi.stubGlobal('fetch', () => Promise.resolve(new Response('', { status: 401 })));
    expect(await fetchLightsConfig(REQUEST)).toBe('failed');
    vi.stubGlobal('fetch', () => Promise.reject(new TypeError('offline')));
    expect(await fetchLightsConfig(REQUEST)).toBe('failed');
  });

  it("reads it with the screen's token for that server once it has a client there, and sends the secret nowhere", async () => {
    const { fetched, bearers } = configRoute(200);
    const getBearerToken = accessTokens(TOKEN);
    expect(await fetchConfigWith(getBearerToken)).toEqual(KITCHEN);
    expect(getBearerToken).toHaveBeenCalledExactlyOnceWith('https://api.countdown.run');
    const [url, init] = fetched.mock.calls[0] ?? [];
    expect((url as URL).href).toBe('https://api.countdown.run/api/devices/config');
    expect(init?.redirect).toBe('error');
    expect(bearers()).toEqual([`Bearer ${TOKEN}`]);
  });

  it('reads it with the secret while the screen has no client there', async () => {
    const { bearers } = configRoute(200);
    expect(await fetchConfigWith(accessTokens(null))).toEqual(KITCHEN);
    expect(bearers()).toEqual(['Bearer device-secret']);
  });

  it('asks once more with a new token after a 401, and then with the secret', async () => {
    const retried = configRoute(401, 200);
    const getBearerToken = accessTokens(TOKEN, NEW_TOKEN);
    expect(await fetchConfigWith(getBearerToken)).toEqual(KITCHEN);
    expect(retried.bearers()).toEqual([`Bearer ${TOKEN}`, `Bearer ${NEW_TOKEN}`]);
    expect(getBearerToken).toHaveBeenLastCalledWith('https://api.countdown.run', { forceRefresh: true });

    const untaken = configRoute(401, 401, 200);
    expect(await fetchConfigWith(accessTokens(TOKEN, NEW_TOKEN))).toEqual(KITCHEN);
    expect(untaken.bearers()).toEqual([`Bearer ${TOKEN}`, `Bearer ${NEW_TOKEN}`, 'Bearer device-secret']);

    const unknown = configRoute(401, 401, 401);
    const last = accessTokens(TOKEN, NEW_TOKEN);
    expect(await fetchConfigWith(last)).toBe('failed');
    expect(unknown.bearers()).toHaveLength(3);
    expect(last).toHaveBeenCalledTimes(2);
  });

  it('fails on any other answer to a token, without asking again', async () => {
    const { bearers } = configRoute(503);
    expect(await fetchConfigWith(accessTokens(TOKEN))).toBe('failed');
    expect(bearers()).toEqual([`Bearer ${TOKEN}`]);
  });
});

describe('Lights', () => {
  it('is off until a config has lights, and signed out without a sign-in', async () => {
    const { subject, setConfig, followings } = lights({ session: null });
    expect(subject.status()).toEqual({ state: 'off', lights: [] });
    setConfig(null);
    expect((await subject.configure(REQUEST)).state).toBe('off');
    setConfig(CONFIG);
    const status = await subject.configure(REQUEST);
    expect(status.state).toBe('signed-out');
    expect(status.lights.map(light => light.id)).toEqual(['light.kitchen', 'switch.kettle']);
    expect(followings).toEqual([]);
  });

  it('does not use a sign-in to another Home Assistant', async () => {
    const { subject, followings } = lights({ session: { ...SESSION, url: 'https://other.example' } });
    expect((await subject.configure(REQUEST)).state).toBe('signed-out');
    expect(followings).toEqual([]);
  });

  it('follows the allowed lights, and shows them under the names the config gives', async () => {
    const { subject, followings, statuses } = lights();
    expect((await subject.configure(REQUEST)).state).toBe('connecting');
    expect(followings).toHaveLength(1);
    expect(followings[0]).toMatchObject({ url: HOME, token: 'access-1', ids: ['light.kitchen', 'switch.kettle'] });
    followings[0]?.handlers.onOpen();
    followings[0]?.handlers.onEvent(KITCHEN_ON);
    expect(subject.status()).toEqual({
      state: 'ready',
      lights: [
        {
          id: 'light.kitchen',
          name: 'Worktop',
          on: true,
          brightness: 50,
          dimmable: true,
          colour: null,
          colourful: false,
          available: true
        },
        {
          id: 'switch.kettle',
          name: 'switch.kettle',
          on: false,
          brightness: null,
          dimmable: false,
          colour: null,
          colourful: false,
          available: false
        }
      ]
    });
    followings[0]?.handlers.onEvent({ c: { 'light.kitchen': { '+': { s: 'off' } } } });
    expect(statuses.at(-1)?.lights[0]).toMatchObject({ on: false, brightness: null });
  });

  it('keeps the lights as they were when the config cannot be read, and starts over when it changes', async () => {
    const { subject, followings, setConfig } = lights();
    await subject.configure(REQUEST);
    setConfig('failed');
    await subject.configure(REQUEST);
    await subject.configure(REQUEST);
    expect(followings).toHaveLength(1);
    setConfig({ url: HOME, lights: [{ id: 'light.hall', name: null }] });
    await subject.configure(REQUEST);
    expect(followings[0]?.isStopped).toBe(true);
    expect(followings[1]?.ids).toEqual(['light.hall']);
    setConfig(null);
    expect(await subject.configure(REQUEST)).toEqual({ state: 'off', lights: [] });
    expect(followings[1]?.isStopped).toBe(true);
  });

  it('connects again after the connection ends, with a new token when the old one was not taken', async () => {
    vi.useFakeTimers();
    const { subject, followings, refresh } = lights({
      tokens: [
        { accessToken: 'access-1', expiresInMs: 1_800_000, refreshToken: null },
        { accessToken: 'access-2', expiresInMs: 1_800_000, refreshToken: null }
      ]
    });
    await subject.configure(REQUEST);
    followings[0]?.handlers.onOpen();
    followings[0]?.handlers.onEnd('closed');
    expect(subject.status().state).toBe('connecting');
    await vi.advanceTimersByTimeAsync(1000);
    expect(followings[1]?.token).toBe('access-1');
    expect(refresh).toHaveBeenCalledTimes(1);
    followings[1]?.handlers.onEnd('auth-invalid');
    expect(subject.status().state).toBe('unreachable');
    await vi.advanceTimersByTimeAsync(2000);
    expect(followings[2]?.token).toBe('access-2');
  });

  it('tries again later while Home Assistant cannot be reached', async () => {
    vi.useFakeTimers();
    const { subject, followings } = lights({
      tokens: [{ error: 'failed' }, { accessToken: 'access-1', expiresInMs: 1_800_000, refreshToken: null }]
    });
    expect((await subject.configure(REQUEST)).state).toBe('unreachable');
    expect(followings).toEqual([]);
    await vi.advanceTimersByTimeAsync(1000);
    expect(followings).toHaveLength(1);
  });

  it('forgets a sign-in Home Assistant no longer takes', async () => {
    const { subject, followings, session } = lights({ tokens: [{ error: 'refused' }] });
    expect((await subject.configure(REQUEST)).state).toBe('signed-out');
    expect(session()).toBeNull();
    expect(followings).toEqual([]);
    expect(await subject.set({ id: 'light.kitchen', on: true, brightness: null, colour: null })).toBe('not-ready');
  });

  it('switches only the allowed lights', async () => {
    const { subject, called } = lights();
    await subject.configure(REQUEST);
    expect(await subject.set({ id: 'light.kitchen', on: true, brightness: 60, colour: null })).toBe('done');
    expect(await subject.set({ id: 'switch.kettle', on: false, brightness: null, colour: null })).toBe('done');
    expect(await subject.set({ id: 'light.bedroom', on: true, brightness: null, colour: null })).toBe('not-allowed');
    expect(
      await subject.set({ id: 'light.kitchen', on: true, brightness: null, colour: { hue: 240, saturation: 100 } })
    ).toBe('done');
    expect(await subject.set({ id: 'light.kitchen', on: true, brightness: 50, colour: { kelvin: 2700 } })).toBe('done');
    expect(called).toEqual([
      ['access-1', 'light/turn_on', { entity_id: 'light.kitchen', brightness_pct: 60 }],
      ['access-1', 'homeassistant/turn_off', { entity_id: 'switch.kettle' }],
      ['access-1', 'light/turn_on', { entity_id: 'light.kitchen', hs_color: [240, 100] }],
      ['access-1', 'light/turn_on', { entity_id: 'light.kitchen', brightness_pct: 50, color_temp_kelvin: 2700 }]
    ]);
  });

  it('replaces a token Home Assistant did not take, once', async () => {
    const tokens: TokenResult[] = [
      { accessToken: 'access-1', expiresInMs: 1_800_000, refreshToken: null },
      { accessToken: 'access-2', expiresInMs: 1_800_000, refreshToken: null }
    ];
    const retried = lights({ tokens, calls: ['unauthorized', 'done'] });
    await retried.subject.configure(REQUEST);
    expect(await retried.subject.set({ id: 'light.kitchen', on: true, brightness: null, colour: null })).toBe('done');
    expect(retried.called.map(([token]) => token)).toEqual(['access-1', 'access-2']);
    const refused = lights({ calls: ['unauthorized'] });
    await refused.subject.configure(REQUEST);
    expect(await refused.subject.set({ id: 'light.kitchen', on: true, brightness: null, colour: null })).toBe('failed');
    expect(refused.called).toHaveLength(2);
  });

  it('signs in: the login page to go to, then the code it comes back with, and follows the lights at once', async () => {
    const { subject, followings, exchange, session, refresh } = lights({ session: null });
    expect(subject.startSignIn(CLIENT)).toBeNull();
    await subject.configure(REQUEST);
    const login = new URL(subject.startSignIn(CLIENT) ?? '');
    expect(login.origin + login.pathname).toBe('https://home.example/auth/authorize');
    const state = login.searchParams.get('state') ?? '';
    expect(Object.fromEntries(login.searchParams)).toEqual({
      response_type: 'code',
      client_id: 'http://127.0.0.1:7341/',
      redirect_uri: 'http://127.0.0.1:7341/lights/callback',
      state
    });
    expect(state.length).toBeGreaterThanOrEqual(32);
    expect(await subject.finishSignIn(state, 'code-1')).toBe(true);
    expect(exchange).toHaveBeenCalledWith(HOME, 'http://127.0.0.1:7341/', 'code-1');
    expect(session()).toEqual({ url: HOME, clientId: 'http://127.0.0.1:7341/', refreshToken: 'refresh-new' });
    expect(followings[0]?.token).toBe('access-new');
    expect(refresh).not.toHaveBeenCalled();
  });

  it('takes only the state it made, once and in time', async () => {
    const { subject, exchange, setNow } = lights({ session: null });
    await subject.configure(REQUEST);
    expect(await subject.finishSignIn('made-up', 'code-1')).toBe(false);
    const stateOf = () => new URL(subject.startSignIn(CLIENT) ?? '').searchParams.get('state') ?? '';
    const used = stateOf();
    expect(await subject.finishSignIn(used, 'code-1')).toBe(true);
    expect(await subject.finishSignIn(used, 'code-1')).toBe(false);
    const late = stateOf();
    setNow(10 * 60_000 + 1);
    expect(await subject.finishSignIn(late, 'code-1')).toBe(false);
    const earlier = stateOf();
    const newer = stateOf();
    expect(earlier).not.toBe(newer);
    expect(await subject.finishSignIn(newer, 'code-1')).toBe(true);
    expect(await subject.finishSignIn(newer, 'code-1')).toBe(false);
    expect(exchange).toHaveBeenCalledTimes(2);
  });

  it('takes no code for a sign-in started with another Home Assistant', async () => {
    const { subject, exchange, setConfig } = lights({ session: null });
    await subject.configure(REQUEST);
    const state = new URL(subject.startSignIn(CLIENT) ?? '').searchParams.get('state') ?? '';
    setConfig({ ...CONFIG, url: 'https://elsewhere.example' });
    await subject.configure(REQUEST);
    expect(await subject.finishSignIn(state, 'code-1')).toBe(false);
    expect(exchange).not.toHaveBeenCalled();
  });

  it('keeps the sign-in that was started when a callback comes with another state', async () => {
    // The callback comes from Home Assistant's page and so from no origin, so anyone can send one: a wrong state must
    // not throw away the sign-in the owner is in the middle of.
    const { subject, exchange } = lights({ session: null });
    await subject.configure(REQUEST);
    const state = new URL(subject.startSignIn(CLIENT) ?? '').searchParams.get('state') ?? '';
    expect(await subject.finishSignIn('made-up', 'code-1')).toBe(false);
    expect(await subject.finishSignIn('', 'code-1')).toBe(false);
    expect(exchange).not.toHaveBeenCalled();
    expect(await subject.finishSignIn(state, 'code-1')).toBe(true);
  });

  it('times a sign-in on a clock that the wall clock setting itself does not move', async () => {
    vi.useFakeTimers();
    const { subject } = lights({ session: null, hasOwnClock: true });
    await subject.configure(REQUEST);
    const stateOf = () => new URL(subject.startSignIn(CLIENT) ?? '').searchParams.get('state') ?? '';
    const state = stateOf();
    // A Pi without a real-time clock boots with a stale time, which jumps when NTP syncs.
    vi.setSystemTime(Date.now() + 60 * 60_000);
    expect(await subject.finishSignIn(state, 'code-1')).toBe(true);
    const late = stateOf();
    vi.advanceTimersByTime(10 * 60_000 + 1);
    expect(await subject.finishSignIn(late, 'code-1')).toBe(false);
  });

  it('stays signed out when Home Assistant does not take the code', async () => {
    const { subject, exchange, session } = lights({ session: null });
    await subject.configure(REQUEST);
    exchange.mockResolvedValueOnce({ error: 'refused' });
    const state = new URL(subject.startSignIn(CLIENT) ?? '').searchParams.get('state') ?? '';
    expect(await subject.finishSignIn(state, 'code-1')).toBe(false);
    expect(session()).toBeNull();
    expect(subject.status().state).toBe('signed-out');
  });

  it('signs out', async () => {
    const { subject, followings, session } = lights();
    await subject.configure(REQUEST);
    await subject.signOut();
    expect(session()).toBeNull();
    expect(followings[0]?.isStopped).toBe(true);
    expect(subject.status().state).toBe('signed-out');
  });
});

describe("Lights with the screen's tokens", () => {
  it('reads the config with a token, and with a new one when the server answers 401 to it', async () => {
    const { bearers } = configRoute(200, 401, 200);
    const getBearerToken = accessTokens(TOKEN, TOKEN, NEW_TOKEN);
    const { subject, warnings } = tokenLights(getBearerToken);
    expect(idsOf(await subject.configure(REQUEST))).toEqual(['light.kitchen']);
    expect(idsOf(await subject.configure(REQUEST))).toEqual(['light.kitchen']);
    expect(bearers()).toEqual([`Bearer ${TOKEN}`, `Bearer ${TOKEN}`, `Bearer ${NEW_TOKEN}`]);
    expect(getBearerToken.mock.calls).toEqual([
      ['https://api.countdown.run'],
      ['https://api.countdown.run'],
      ['https://api.countdown.run', { forceRefresh: true }]
    ]);
    expect(warnings).toEqual([]);
  });

  it('reads the config with the secret when it is given no tokens, as before', async () => {
    const { bearers } = configRoute(200);
    const { subject } = tokenLights();
    expect(idsOf(await subject.configure(REQUEST))).toEqual(['light.kitchen']);
    expect(bearers()).toEqual(['Bearer device-secret']);
  });

  it('reads it with the secret when Pocket ID refuses the client, and says so once', async () => {
    const { bearers } = configRoute(200, 200);
    const { subject, warnings } = tokenLights(accessTokens(refusal(401), refusal(401)));
    expect(idsOf(await subject.configure(REQUEST))).toEqual(['light.kitchen']);
    expect(idsOf(await subject.configure(REQUEST))).toEqual(['light.kitchen']);
    expect(bearers()).toEqual(['Bearer device-secret', 'Bearer device-secret']);
    expect(warnings).toEqual([
      'lights: No token for https://api.countdown.run: Pocket ID answered 401. Asking with the device secret.'
    ]);
  });

  it('reads it with the secret when the server takes no token of the client, and says so', async () => {
    const { bearers } = configRoute(401, 401, 200);
    const { subject, warnings } = tokenLights(accessTokens(TOKEN, NEW_TOKEN));
    expect(idsOf(await subject.configure(REQUEST))).toEqual(['light.kitchen']);
    expect(bearers()).toEqual([`Bearer ${TOKEN}`, `Bearer ${NEW_TOKEN}`, 'Bearer device-secret']);
    expect(warnings).toEqual([
      'lights: https://api.countdown.run answered 401 to a token and to a new one. Asking with the device secret.'
    ]);
  });

  it('reads it with the secret, and adds no line of its own, when Pocket ID cannot be reached', async () => {
    const { bearers } = configRoute(200);
    const offline = new TokenError(
      'unreachable',
      'No token for https://api.countdown.run: Pocket ID could not be reached (ENOTFOUND).'
    );
    const { subject, warnings } = tokenLights(accessTokens(offline));
    expect(idsOf(await subject.configure(REQUEST))).toEqual(['light.kitchen']);
    expect(bearers()).toEqual(['Bearer device-secret']);
    expect(warnings).toEqual([]);
  });

  it('reads it with the secret, and says so, when asking for a token fails some other way', async () => {
    const { bearers } = configRoute(200);
    const { subject, warnings } = tokenLights(accessTokens(new Error(`boom ${TOKEN}`)));
    expect(idsOf(await subject.configure(REQUEST))).toEqual(['light.kitchen']);
    expect(bearers()).toEqual(['Bearer device-secret']);
    expect(warnings).toEqual([
      'lights: No token for https://api.countdown.run: asking for one failed. Asking with the device secret.'
    ]);
  });

  it('never logs a token or the secret', async () => {
    configRoute(401, 401, 401, 200);
    const { subject, warnings } = tokenLights(accessTokens(TOKEN, NEW_TOKEN, refusal(400)));
    expect(idsOf(await subject.configure(REQUEST))).toEqual([]);
    expect(idsOf(await subject.configure(REQUEST))).toEqual(['light.kitchen']);
    expect(warnings).toHaveLength(2);
    for (const hidden of [TOKEN, NEW_TOKEN, REQUEST.secret]) expect(warnings.join('\n')).not.toContain(hidden);
  });
});
