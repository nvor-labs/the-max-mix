import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SetupStatus } from 'countdown-api';
import oauthClient from '../../../vendor/countdown-api/src/countdown_api/fixtures/device_oauth_client.json';
import touchscreen from '../../../vendor/countdown-api/src/countdown_api/fixtures/touchscreen.json';
import { SCOPES } from '../spotify/auth';
import { stubRuntimeConfig } from '../config/runtimeConfig';
import {
  askForOAuthClient,
  CLIENT_RENEWAL_INTERVAL_MS,
  deviceCredentials,
  deviceSecret,
  clearSeedFromProdPending,
  finishSetup,
  forgetRegistration,
  forgetSetupVerifier,
  giveOAuthClient,
  hasProductionIdentity,
  isSeedFromProdPending,
  keepDeviceId,
  kioskAccessToken,
  kioskScreen,
  matchIdentityToApi,
  isSetupAgain,
  needsSetup,
  pairingPageUrl,
  pairingState,
  pairingToken,
  productionConfigSnapshot,
  registerScreen,
  resetOAuthClient,
  reopenSetup,
  restoreSetupDone,
  secretHash,
  sendSetupReport,
  setupStart,
  setupStatus,
  setupVerifier,
  shareIdentity,
  shareOAuthClients
} from './registration';
import { countdownServer } from './server';

// countdown-api's touchscreen.json: the hash of its example secret, and the pairing token countdown-server derives
// from it (services/pairing.token_for).
const EXAMPLE_SECRET = 'example-not-a-real-secret-0001';
const EXAMPLE_HASH = 'e29484a427fb8d21c05a08648d91396508cb9179c4aff263ca74f0f3e3b97f3d';
const RFC_VERIFIER = 'dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk';
const EXAMPLE_TOKEN = '20566a32ebc64dd5e6d4d4bdf85263aaa586cb01ddd8c6ccd7056f16b430fe40';
// What the-max-mix's kiosk service answers GET /screen with: an HDMI 1280x800 panel, which has no backlight.
const PI_SCREEN = { width: 1280, height: 800, brightness_control: false };

function answers(answer: Response | Error) {
  return vi
    .spyOn(globalThis, 'fetch')
    .mockImplementation(() => (answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer.clone())));
}

/** What a test's server and Pi answer one request with, by its address and method. */
type Serve = (url: URL, method: string) => Response | Error;

/** Where a request goes. */
const addressOf = (input: RequestInfo | URL) => (input instanceof Request ? input.url : String(input));

/** A fetch that answers each request as `serve` says, and keeps what it was asked as "METHOD address". */
function serves(serve: Serve) {
  const asked: string[] = [];
  const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
    const url = new URL(addressOf(input));
    const method = init?.method ?? 'GET';
    asked.push(`${method} ${url.href}`);
    const answer = serve(url, method);
    return answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer);
  });
  return { asked, fetch };
}

function visit(search: string) {
  history.replaceState(null, '', `/${search}`);
}

beforeEach(() => {
  // As a page just loaded: nothing kept, and no client asked for yet.
  forgetRegistration();
  localStorage.clear();
  visit('');
  stubRuntimeConfig('countdownServer', 'https://countdown.build');
  stubRuntimeConfig('countdownApi', 'https://api.countdown.build');
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('the server setting', () => {
  it('reads the origin from the config', () => {
    stubRuntimeConfig('countdownServer', 'https://countdown.run/');
    expect(countdownServer()).toBe('https://countdown.run');
  });

  it('is unset without an https origin', () => {
    for (const value of ['', 'https://', 'countdown.build', 'ftp://countdown.build']) {
      stubRuntimeConfig('countdownServer', value);
      expect(countdownServer()).toBeNull();
    }
  });
});

describe('needsSetup', () => {
  it('is true on a kiosk that has not finished its setup, even once registered', () => {
    visit('?kiosk=1');
    expect(needsSetup()).toBe(true);
    localStorage.setItem('maxmix.deviceSecret', EXAMPLE_SECRET);
    localStorage.setItem('maxmix.deviceId', '0a1b2c3d4e5f');
    expect(needsSetup()).toBe(true);
  });

  it('is false away from the kiosk, without the server or its API, or once the setup is finished', () => {
    expect(needsSetup()).toBe(false);
    visit('?kiosk=1');
    stubRuntimeConfig('countdownServer', '');
    expect(needsSetup()).toBe(false);
    stubRuntimeConfig('countdownServer', 'https://countdown.build');
    stubRuntimeConfig('countdownApi', '');
    expect(needsSetup()).toBe(false);
    stubRuntimeConfig('countdownApi', 'https://api.countdown.build');
    finishSetup();
    expect(needsSetup()).toBe(false);
  });
});

describe('restoreSetupDone', () => {
  beforeEach(() => {
    visit('?kiosk=1');
    localStorage.setItem('maxmix.deviceSecret', EXAMPLE_SECRET);
    localStorage.setItem('maxmix.deviceId', '0a1b2c3d4e5f');
  });

  it('finishes the setup the kiosk has as finished by this device', async () => {
    const fetchMock = answers(Response.json({ deviceId: '0a1b2c3d4e5f' }));
    await restoreSetupDone();
    expect(fetchMock).toHaveBeenCalledWith('http://127.0.0.1:7341/setup', expect.anything());
    expect(needsSetup()).toBe(false);
  });

  it.each([
    ['another device', Response.json({ deviceId: 'another' })],
    ['none', Response.json({ deviceId: null })],
    ['no answer', new Error('down')]
  ])('leaves the setup to go through when the kiosk names %s', async (_, answer) => {
    answers(answer);
    await restoreSetupDone();
    expect(needsSetup()).toBe(true);
  });

  it('leaves a finished setup that is gone through again, until it is finished once more', async () => {
    const fetchMock = answers(Response.json({ deviceId: '0a1b2c3d4e5f' }));
    finishSetup();
    reopenSetup();
    await restoreSetupDone();
    expect(fetchMock).not.toHaveBeenCalled();
    expect([needsSetup(), isSetupAgain()]).toEqual([true, true]);
    finishSetup();
    expect([needsSetup(), isSetupAgain()]).toEqual([false, false]);
  });

  it('asks nothing before the kiosk is registered, or once its setup is finished', async () => {
    const fetchMock = answers(Response.json({ deviceId: '0a1b2c3d4e5f' }));
    finishSetup();
    await restoreSetupDone();
    localStorage.clear();
    visit('?kiosk=1');
    await restoreSetupDone();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('the secret and the pairing token', () => {
  it('makes up a secret once and keeps it', () => {
    const secret = deviceSecret();
    expect(secret).toMatch(/^[0-9a-f]{64}$/);
    expect(deviceSecret()).toBe(secret);
  });

  it('hashes as lowercase hex SHA-256', async () => {
    expect(await secretHash(EXAMPLE_SECRET)).toBe(EXAMPLE_HASH);
  });

  it('derives the pairing token as countdown-server does', async () => {
    expect(await pairingToken(EXAMPLE_SECRET)).toBe(EXAMPLE_TOKEN);
  });

  it('puts only the token in the pairing page address of a build that is no release', () => {
    expect(pairingPageUrl('https://countdown.build', EXAMPLE_TOKEN)).toBe(
      `https://countdown.build/pair/add?t=${EXAMPLE_TOKEN}`
    );
    expect(pairingPageUrl('https://countdown.build', EXAMPLE_TOKEN, 'dev')).toBe(
      `https://countdown.build/pair/add?t=${EXAMPLE_TOKEN}`
    );
    expect(pairingPageUrl('https://countdown.build', EXAMPLE_TOKEN, 'check+5e8c0aa')).toBe(
      `https://countdown.build/pair/add?t=${EXAMPLE_TOKEN}`
    );
  });

  it("names the release in the pairing page address, for the phone's half of the setup", () => {
    expect(pairingPageUrl('https://countdown.build', EXAMPLE_TOKEN, 'v2.54.0-beta+5e8c0aa1')).toBe(
      `https://countdown.build/pair/add?v=v2.54.0-beta%2B5e8c0aa1&t=${EXAMPLE_TOKEN}`
    );
    expect(pairingPageUrl('https://countdown.build', EXAMPLE_TOKEN, 'v2.53.0')).toBe(
      `https://countdown.build/pair/add?v=v2.53.0&t=${EXAMPLE_TOKEN}`
    );
    stubRuntimeConfig('version', 'v2.54.0-beta.2+1ada1d2');
    expect(pairingPageUrl('https://countdown.build', EXAMPLE_TOKEN)).toBe(
      `https://countdown.build/pair/add?v=v2.54.0-beta.2%2B1ada1d2&t=${EXAMPLE_TOKEN}`
    );
  });
});

describe('registerScreen', () => {
  it('registers as a touchscreen with the screen as the Pi reports it', async () => {
    const fetch = answers(Response.json({ device_id: '0a1b2c3d4e5f' }, { status: 201 }));
    expect(await registerScreen(EXAMPLE_SECRET, PI_SCREEN)).toBe('0a1b2c3d4e5f');
    const [url, init] = fetch.mock.calls[0] ?? [];
    expect((url as URL).href).toBe('https://api.countdown.build/api/devices/register');
    expect(init?.method).toBe('POST');
    expect(JSON.parse(init?.body as string)).toEqual({ secret: EXAMPLE_SECRET, type: 'touchscreen', ...PI_SCREEN });
  });

  it('says which Pi it is, so that it can replace its earlier registration', async () => {
    const fetch = answers(Response.json({ device_id: '0a1b2c3d4e5f' }, { status: 201 }));
    await registerScreen(EXAMPLE_SECRET, { ...PI_SCREEN, serial: '10000000a1b2c3d4' });
    const [, init] = fetch.mock.calls[0] ?? [];
    expect(JSON.parse(init?.body as string)).toMatchObject({ serial: '10000000a1b2c3d4' });
  });

  it("says a friend's kiosk's own name", async () => {
    const fetch = answers(Response.json({ device_id: '0a1b2c3d4e5f' }, { status: 201 }));
    expect(await registerScreen(EXAMPLE_SECRET, PI_SCREEN, 'Lucas Loops')).toBe('0a1b2c3d4e5f');
    const [, init] = fetch.mock.calls[0] ?? [];
    expect(JSON.parse(init?.body as string)).toEqual({
      secret: EXAMPLE_SECRET,
      type: 'touchscreen',
      ...PI_SCREEN,
      name: 'Lucas Loops'
    });
  });

  it('answers null when the server refuses or cannot be reached', async () => {
    for (const answer of [
      Response.json({ error: 'too many devices waiting' }, { status: 503 }),
      new Error('Failed to fetch'),
      Response.json({ device_id: 'not an id' })
    ]) {
      answers(answer);
      // eslint-disable-next-line no-await-in-loop
      expect(await registerScreen(EXAMPLE_SECRET, PI_SCREEN)).toBeNull();
    }
  });
});

describe('pairingState', () => {
  it('asks for the account with the secret', async () => {
    const fetch = answers(Response.json({ parcel: { linked: false }, spotify: { linked: true } }));
    expect(await pairingState(EXAMPLE_SECRET)).toBe('paired');
    const [url, init] = fetch.mock.calls[0] ?? [];
    expect((url as URL).href).toBe('https://api.countdown.build/api/devices/account');
    expect(new Headers(init?.headers).get('Authorization')).toBe(`Bearer ${EXAMPLE_SECRET}`);
  });

  it('waits while nobody owns it, and says when the server has forgotten it', async () => {
    answers(Response.json({ error: "the device isn't paired yet" }, { status: 409 }));
    expect(await pairingState(EXAMPLE_SECRET)).toBe('waiting');
    answers(Response.json({ error: 'unknown device' }, { status: 401 }));
    expect(await pairingState(EXAMPLE_SECRET)).toBe('unregistered');
    answers(new Error('Failed to fetch'));
    expect(await pairingState(EXAMPLE_SECRET)).toBe('unknown');
  });
});

describe('kioskScreen', () => {
  it('reads a DSI panel that can set its brightness', async () => {
    answers(Response.json({ width: 1024, height: 600, brightness_control: true }));
    expect(await kioskScreen()).toEqual({ width: 1024, height: 600, brightness_control: true });
  });

  it('reads which Pi it is, when the Pi says', async () => {
    answers(Response.json({ ...PI_SCREEN, serial: '10000000a1b2c3d4' }));
    expect(await kioskScreen()).toEqual({ ...PI_SCREEN, serial: '10000000a1b2c3d4' });
  });

  it('answers null when the Pi cannot say', async () => {
    for (const answer of [
      new Error('Failed to fetch'),
      new Response(null, { status: 503 }),
      Response.json({ width: 1280, height: 800 }),
      Response.json({ width: 0, height: 800, brightness_control: true })
    ]) {
      answers(answer);
      // eslint-disable-next-line no-await-in-loop
      expect(await kioskScreen()).toBeNull();
    }
  });
});

describe('matchIdentityToApi', () => {
  const RUN = 'https://api.countdown.run';
  const BUILD = 'https://api.countdown.build';
  const identity = () => ({
    secret: localStorage.getItem('maxmix.deviceSecret'),
    deviceId: localStorage.getItem('maxmix.deviceId'),
    setupDone: localStorage.getItem('maxmix.setupDone'),
    config: localStorage.getItem('maxmix.deviceConfig')
  });

  it('keeps an identity that names no server yet for this one', () => {
    localStorage.setItem('maxmix.deviceSecret', 'kept-secret');
    matchIdentityToApi();
    expect(localStorage.getItem('maxmix.deviceSecret')).toBe('kept-secret');
    expect(localStorage.getItem('maxmix.deviceApi')).toBe(BUILD);
  });

  it("puts another server's identity away, and brings it back when the kiosk returns to that server", () => {
    stubRuntimeConfig('countdownApi', RUN);
    matchIdentityToApi();
    localStorage.setItem('maxmix.deviceSecret', 'stable-secret');
    localStorage.setItem('maxmix.deviceId', 'stable-device');
    localStorage.setItem('maxmix.setupDone', '1');
    localStorage.setItem('maxmix.deviceConfig', '{"type":"touchscreen"}');
    localStorage.setItem('maxmix.people', 'stays');

    // Moved to beta: a new kiosk on the dev server, which goes through its setup there.
    stubRuntimeConfig('countdownApi', BUILD);
    matchIdentityToApi();
    expect(identity()).toEqual({ secret: null, deviceId: null, setupDone: null, config: null });
    expect(localStorage.getItem('maxmix.people')).toBe('stays');
    localStorage.setItem('maxmix.deviceSecret', 'beta-secret');
    localStorage.setItem('maxmix.deviceId', 'beta-device');

    // Back on stable: its old device there again.
    stubRuntimeConfig('countdownApi', RUN);
    matchIdentityToApi();
    expect(identity()).toEqual({
      secret: 'stable-secret',
      deviceId: 'stable-device',
      setupDone: '1',
      config: '{"type":"touchscreen"}'
    });
    expect(localStorage.getItem(`maxmix.identityFor:${RUN}`)).toBeNull();
    expect(JSON.parse(localStorage.getItem(`maxmix.identityFor:${BUILD}`) ?? '{}')).toEqual({
      'maxmix.deviceSecret': 'beta-secret',
      'maxmix.deviceId': 'beta-device'
    });
  });

  it("marks production's config to be copied once the kiosk moves from stable to beta, and only then", () => {
    const config = touchscreen.config;
    stubRuntimeConfig('countdownApi', RUN);
    matchIdentityToApi();
    localStorage.setItem('maxmix.deviceSecret', 'stable-secret');
    localStorage.setItem('maxmix.deviceId', 'stable-device');
    localStorage.setItem('maxmix.deviceConfig', JSON.stringify(config));
    expect(isSeedFromProdPending()).toBe(false);
    expect(hasProductionIdentity()).toBe(false);

    stubRuntimeConfig('countdownApi', BUILD);
    matchIdentityToApi();
    expect(localStorage.getItem('maxmix.seedFromProdPending')).toBe('1');
    expect(isSeedFromProdPending()).toBe(true);
    expect(hasProductionIdentity()).toBe(true);
    expect(productionConfigSnapshot()).toEqual(config);
    // The mark is the kiosk's, not production's: what is put away stays the identity alone.
    const putAway = JSON.parse(localStorage.getItem(`maxmix.identityFor:${RUN}`) ?? '{}') as Record<string, string>;
    expect(putAway).not.toHaveProperty(['maxmix.seedFromProdPending']);

    // A start on beta again, once the copy is made, marks nothing.
    clearSeedFromProdPending();
    matchIdentityToApi();
    expect(isSeedFromProdPending()).toBe(false);

    // Back on stable before the copy was made: nothing is copied, and nothing goes from beta to production.
    localStorage.setItem('maxmix.seedFromProdPending', '1');
    stubRuntimeConfig('countdownApi', RUN);
    matchIdentityToApi();
    expect(localStorage.getItem('maxmix.seedFromProdPending')).toBeNull();
    expect(isSeedFromProdPending()).toBe(false);
    expect(hasProductionIdentity()).toBe(false);
    expect(productionConfigSnapshot()).toBeNull();
  });

  it('has no production identity or config on beta when the kiosk never was on production', () => {
    expect(hasProductionIdentity()).toBe(false);
    expect(productionConfigSnapshot()).toBeNull();
    localStorage.setItem(`maxmix.identityFor:${RUN}`, 'not json');
    expect(hasProductionIdentity()).toBe(false);
    expect(productionConfigSnapshot()).toBeNull();
    localStorage.setItem(
      `maxmix.identityFor:${RUN}`,
      JSON.stringify({ 'maxmix.deviceId': '', 'maxmix.deviceConfig': '{"type":"epaper"}' })
    );
    expect(hasProductionIdentity()).toBe(false);
    expect(productionConfigSnapshot()).toBeNull();
    // Off production, a mark left from before means nothing on production itself.
    localStorage.setItem('maxmix.seedFromProdPending', '1');
    stubRuntimeConfig('countdownApi', RUN);
    expect(isSeedFromProdPending()).toBe(false);
  });

  it('does nothing without an API', () => {
    stubRuntimeConfig('countdownApi', '');
    localStorage.setItem('maxmix.deviceSecret', 'kept-secret');
    matchIdentityToApi();
    expect(localStorage.getItem('maxmix.deviceApi')).toBeNull();
  });
});

describe('shareIdentity', () => {
  const LOCAL = 'http://127.0.0.1:7341';

  it('hands the kiosk service the API and the identity there, from the copy the Pi serves', async () => {
    visit('?kiosk=1');
    const secret = deviceSecret();
    localStorage.setItem('maxmix.deviceId', '0a1b2c3d4e5f');
    const fetchMock = answers(new Response(null, { status: 204 }));
    await shareIdentity(LOCAL);
    expect(fetchMock).toHaveBeenCalledWith(`${LOCAL}/registry`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ api: 'https://api.countdown.build', deviceId: '0a1b2c3d4e5f', secret })
    });
  });

  it('hands nothing over from a hosted app, or before the kiosk is paired', async () => {
    const fetchMock = answers(new Response(null, { status: 204 }));
    visit('?kiosk=1');
    deviceSecret();
    await shareIdentity(LOCAL);
    localStorage.setItem('maxmix.deviceId', '0a1b2c3d4e5f');
    await shareIdentity('https://the-max-mix.countdown.build');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('gives up quietly when the kiosk service is down', async () => {
    visit('?kiosk=1');
    deviceSecret();
    localStorage.setItem('maxmix.deviceId', '0a1b2c3d4e5f');
    answers(new TypeError('Failed to fetch'));
    await expect(shareIdentity(LOCAL)).resolves.toBeUndefined();
  });
});

describe('keeping the device', () => {
  it('keeps the device ID beside the secret', () => {
    const secret = deviceSecret();
    expect(keepDeviceId('0a1b2c3d4e5f')).toBe(true);
    expect(deviceCredentials()).toEqual({ deviceId: '0a1b2c3d4e5f', secret });
  });

  it('forgets the device ID, the secret and the finished setup', () => {
    localStorage.setItem('maxmix.deviceSecret', '0123abcd');
    localStorage.setItem('maxmix.deviceId', '0a1b2c3d4e5f');
    localStorage.setItem('maxmix.setupVerifier', RFC_VERIFIER);
    localStorage.setItem('maxmix.seedFromProdPending', '1');
    finishSetup();
    forgetRegistration();
    expect(deviceCredentials()).toBeNull();
    expect(isSeedFromProdPending()).toBe(false);
    expect(localStorage.getItem('maxmix.deviceSecret')).toBeNull();
    expect(localStorage.getItem('maxmix.setupDone')).toBeNull();
    expect(setupVerifier()).toBeNull();
  });
});

describe('the first setup report', () => {
  it("is the first person's Spotify sign-in, with the challenge of a verifier the kiosk keeps", async () => {
    // RFC 7636's example verifier, whose challenge is countdown-api's example report's.
    localStorage.setItem('maxmix.setupVerifier', RFC_VERIFIER);
    expect(await setupStart()).toEqual({
      soloist_device: 'The Max Mix',
      spotify: { ...touchscreen.setup_start.spotify, scope: SCOPES }
    });
    expect(setupVerifier()).toBe(RFC_VERIFIER);
  });

  it('makes the verifier the first time, and sends the same challenge from then on', async () => {
    expect(setupVerifier()).toBeNull();
    const first = await setupStart();
    const verifier = setupVerifier();
    expect(verifier).toMatch(/^[\w-]{43,128}$/);
    expect(first.spotify).toMatchObject({ client_id: touchscreen.setup_start.spotify.client_id, scope: SCOPES });
    expect(first.spotify?.code_challenge).toMatch(/^[\w-]{43}$/);
    expect(await setupStart()).toEqual(first);
    expect(setupVerifier()).toBe(verifier);
  });

  it('forgets the verifier once the sign-in is done', async () => {
    await setupStart();
    forgetSetupVerifier();
    expect(setupVerifier()).toBeNull();
  });

  const signIn = (phoneAddress: string, activeId: string | null = 'max') =>
    localStorage.setItem(
      'maxmix.people',
      JSON.stringify({
        clientId: touchscreen.setup_start.spotify.client_id,
        activeId,
        people: [{ spotifyId: 'max', name: 'Max', imageUrl: '', refreshToken: 'r', phoneAddress }]
      })
    );

  it("names Soloist as the kiosk's own name, and says Spotify is signed in once someone is", async () => {
    signIn('');
    expect(await setupStart()).toEqual({ soloist_device: 'The Max Mix', spotify_signed_in: true });
    expect(setupVerifier()).toBeNull();
  });

  it("says the phone is paired when the active person's is, as on a Pi moved from stable", async () => {
    signIn('1C:3C:78:F2:61:1D');
    expect(await setupStart()).toEqual({
      soloist_device: 'The Max Mix',
      spotify_signed_in: true,
      phone_paired: true
    });
  });

  it('asks for a Spotify sign-in when the people on the kiosk are signed in but none is active', async () => {
    signIn('1C:3C:78:F2:61:1D', null);
    const start = await setupStart();
    expect(start.spotify?.code_challenge).toMatch(/^[\w-]{43}$/);
    expect(start).not.toHaveProperty('spotify_signed_in');
    expect(start).not.toHaveProperty('phone_paired');
  });

  it('still answers the report when the verifier cannot be kept', async () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    const start = await setupStart();
    expect(start.spotify?.code_challenge).toMatch(/^[\w-]{43}$/);
    expect(() => forgetSetupVerifier()).not.toThrow();
  });
});

describe('the setup on the server', () => {
  const STATUS = touchscreen.setup_spotify as SetupStatus;

  it('reports with the secret alone, before anyone owns the kiosk, and answers where the setup stands', async () => {
    const secret = deviceSecret();
    const fetch = answers(Response.json(touchscreen.setup_account));
    expect(await sendSetupReport(touchscreen.setup_start)).toEqual(touchscreen.setup_account);
    const [url, init] = fetch.mock.calls[0] ?? [];
    expect((url as URL).href).toBe('https://api.countdown.build/api/devices/setup');
    expect(init?.method).toBe('PUT');
    expect(new Headers(init?.headers).get('Authorization')).toBe(`Bearer ${secret}`);
    expect(JSON.parse(init?.body as string)).toEqual(touchscreen.setup_start);
  });

  it('reports with the secret alone on the kiosk too while nobody owns it, whatever client the Pi keeps', async () => {
    visit('?kiosk=1');
    const secret = deviceSecret();
    const { asked, fetch } = serves(url =>
      Response.json(url.origin === 'http://127.0.0.1:7341' ? { accessToken: 'a-token' } : STATUS)
    );
    await sendSetupReport(touchscreen.setup_start);
    await setupStatus();
    expect(asked).toEqual([
      'PUT https://api.countdown.build/api/devices/setup',
      'GET https://api.countdown.build/api/devices/setup'
    ]);
    expect(new Headers(fetch.mock.calls[0]?.[1]?.headers).get('Authorization')).toBe(`Bearer ${secret}`);
    expect(new Headers(fetch.mock.calls[1]?.[1]?.headers).get('Authorization')).toBe(`Bearer ${secret}`);
  });

  it("reports and asks with the kiosk's token once someone owns it, and with the secret while the Pi has none", async () => {
    visit('?kiosk=1');
    const secret = deviceSecret();
    localStorage.setItem('maxmix.deviceId', '0a1b2c3d4e5f');
    let hasClient = true;
    const { fetch } = serves(url => {
      if (url.origin !== 'http://127.0.0.1:7341') return Response.json(STATUS);
      return hasClient ? Response.json({ accessToken: 'a-token' }) : new Response(null, { status: 404 });
    });
    const sentAs = () => new Headers(fetch.mock.calls.at(-1)?.[1]?.headers).get('Authorization');
    expect(await sendSetupReport({ phone_paired: true })).toEqual(STATUS);
    expect(sentAs()).toBe('Bearer a-token');
    expect(await setupStatus()).toEqual(STATUS);
    expect(sentAs()).toBe('Bearer a-token');
    hasClient = false;
    expect(await setupStatus()).toEqual(STATUS);
    expect(sentAs()).toBe(`Bearer ${secret}`);
  });

  it('answers null when the server cannot be told now', async () => {
    deviceSecret();
    answers(Response.json({ error: 'unknown device' }, { status: 401 }));
    expect(await sendSetupReport({ phone_paired: true })).toBeNull();
    answers(new Error('Failed to fetch'));
    expect(await sendSetupReport({ phone_paired: true })).toBeNull();
  });

  it('asks where the setup stands', async () => {
    const secret = deviceSecret();
    const fetch = answers(Response.json(STATUS));
    const controller = new AbortController();
    expect(await setupStatus(controller.signal)).toEqual(STATUS);
    const [url, init] = fetch.mock.calls[0] ?? [];
    expect((url as URL).href).toBe('https://api.countdown.build/api/devices/setup');
    expect(init?.method).toBe('GET');
    expect(init?.signal).toBe(controller.signal);
    expect(new Headers(init?.headers).get('Authorization')).toBe(`Bearer ${secret}`);
  });

  it('says when the server has no setup for the kiosk, and when it cannot be asked', async () => {
    deviceSecret();
    answers(new Response(null, { status: 404 }));
    expect(await setupStatus()).toBe('unreported');
    answers(Response.json({ error: 'unknown device' }, { status: 401 }));
    expect(await setupStatus()).toBeNull();
    answers(new Error('Failed to fetch'));
    expect(await setupStatus()).toBeNull();
  });

  it('asks nothing without a secret, or a server named in the build', async () => {
    const fetch = answers(Response.json(STATUS));
    expect(await setupStatus()).toBeNull();
    expect(await sendSetupReport({})).toBeNull();
    deviceSecret();
    stubRuntimeConfig('countdownApi', '');
    expect(await setupStatus()).toBeNull();
    expect(await sendSetupReport({}, new AbortController().signal)).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
  });
});

// The Pi's service, and what it answers with no client for an API.
const PI = 'http://127.0.0.1:7341';
const BUILD = 'https://api.countdown.build';
const RUN = 'https://api.countdown.run';
const tokenUrl = (api: string, refresh = false) =>
  `${PI}/oauth/token?api=${encodeURIComponent(api)}${refresh ? '&refresh=1' : ''}`;
const token = (accessToken: string) => Response.json({ accessToken, expiresAt: 1_800_000_000_000 });
const noClient = () => new Response(null, { status: 404 });
// Pocket ID won't have the client the Pi keeps, and Pocket ID gave the Pi no answer to go by.
const refused = () => Response.json({ error: 'refused' }, { status: 502 });
const unreachable = () => Response.json({ error: 'unreachable' }, { status: 503 });

describe('askForOAuthClient', () => {
  // countdown-api's example of every answer the route gives (device_oauth_client.json).
  const { answers: ANSWERS, secret: SECRET } = oauthClient;
  const CLIENT_ID = ANSWERS.created.answer.client_id;
  const answered = (answer: { status: number; headers: Record<string, string>; answer?: object }) =>
    answer.answer
      ? Response.json(answer.answer, { status: answer.status, headers: answer.headers })
      : new Response(null, { status: answer.status, headers: answer.headers });

  it('asks with the secret and no body, and answers the client the server made', async () => {
    const fetch = answers(answered(ANSWERS.created));
    expect(await askForOAuthClient(SECRET)).toEqual({ state: 'created', api: BUILD, clientId: CLIENT_ID });
    const [url, init] = fetch.mock.calls[0] ?? [];
    expect((url as URL).href).toBe(`${BUILD}/api/devices/oauth-client`);
    expect(init?.method).toBe('POST');
    expect(init?.body).toBeUndefined();
    expect(new Headers(init?.headers).get('Authorization')).toBe(`Bearer ${SECRET}`);
  });

  it('always asks with the secret, never a token, even once the Pi has one', async () => {
    visit('?kiosk=1');
    localStorage.setItem('maxmix.deviceId', oauthClient.device_id);
    const { asked, fetch } = serves(url => (url.origin === PI ? token('a-token') : answered(ANSWERS.created)));
    await askForOAuthClient(SECRET);
    expect(asked).toEqual([`POST ${BUILD}/api/devices/oauth-client`]);
    expect(new Headers(fetch.mock.calls[0]?.[1]?.headers).get('Authorization')).toBe(`Bearer ${SECRET}`);
  });

  it('reads each of the refusals', async () => {
    answers(answered(ANSWERS.not_paired));
    expect(await askForOAuthClient(SECRET)).toEqual({ state: 'waiting' });
    answers(answered(ANSWERS.unknown_secret));
    expect(await askForOAuthClient(SECRET)).toEqual({ state: 'unregistered' });
    answers(answered(ANSWERS.no_oauth));
    expect(await askForOAuthClient(SECRET)).toEqual({ state: 'no-oauth' });
    answers(answered(ANSWERS.unavailable));
    expect(await askForOAuthClient(SECRET)).toEqual({ state: 'unavailable', retryAfterMs: 5000 });
  });

  it('has no wait to go by when the page cannot read Retry-After', async () => {
    answers(new Response(null, { status: 503 }));
    expect(await askForOAuthClient(SECRET)).toEqual({ state: 'unavailable', retryAfterMs: null });
    answers(new Response(null, { status: 503, headers: { 'Retry-After': 'Wed, 30 Dec 2026 10:00:00 GMT' } }));
    expect(await askForOAuthClient(SECRET)).toEqual({ state: 'unavailable', retryAfterMs: null });
  });

  it('cannot tell when the server cannot be reached, answers anything else, or names no client', async () => {
    // A server from before this route fails the browser's preflight, which the page sees as this.
    answers(new TypeError('Failed to fetch'));
    expect(await askForOAuthClient(SECRET)).toEqual({ state: 'unknown' });
    answers(new Response(null, { status: 500 }));
    expect(await askForOAuthClient(SECRET)).toEqual({ state: 'unknown' });
    answers(Response.json({ client_id: '' }));
    expect(await askForOAuthClient(SECRET)).toEqual({ state: 'unknown' });
    stubRuntimeConfig('countdownApi', '');
    expect(await askForOAuthClient(SECRET)).toEqual({ state: 'unknown' });
  });

  it('asks another server, for the device the kiosk is there, when it is named', async () => {
    const fetch = answers(answered(ANSWERS.created));
    expect(await askForOAuthClient(SECRET, RUN)).toEqual({ state: 'created', api: RUN, clientId: CLIENT_ID });
    expect((fetch.mock.calls[0]?.[0] as URL).href).toBe(`${RUN}/api/devices/oauth-client`);
  });
});

describe('kioskAccessToken', () => {
  it("reads the token the Pi keeps for the kiosk's API", async () => {
    visit('?kiosk=1');
    const { asked } = serves(() => token('a-token'));
    expect(await kioskAccessToken()).toBe('a-token');
    expect(asked).toEqual([`GET ${tokenUrl(BUILD)}`]);
  });

  it('asks for a new one with refresh, and for another API by its origin', async () => {
    visit('?kiosk=1');
    const { asked } = serves(url => token(url.searchParams.has('refresh') ? 'a-new-token' : 'a-token'));
    expect(await kioskAccessToken({ refresh: true })).toBe('a-new-token');
    expect(await kioskAccessToken({ api: RUN })).toBe('a-token');
    expect(asked).toEqual([`GET ${tokenUrl(BUILD, true)}`, `GET ${tokenUrl(RUN)}`]);
  });

  it('has none off the kiosk or without an API, and asks nobody', async () => {
    const { fetch } = serves(() => token('a-token'));
    expect(await kioskAccessToken()).toBe('');
    visit('?kiosk=1');
    stubRuntimeConfig('countdownApi', '');
    expect(await kioskAccessToken({ refresh: true })).toBe('');
    expect(fetch).not.toHaveBeenCalled();
  });

  it('has none when the Pi has no client, cannot reach Pocket ID, is down, or answers anything but a token', async () => {
    visit('?kiosk=1');
    const answersOfNone = [
      noClient(),
      refused(),
      unreachable(),
      new Response(null, { status: 400 }),
      new Response(null, { status: 403 }),
      new Response(null, { status: 204 }),
      Response.json({ accessToken: '' }),
      Response.json({}),
      new Response('not json'),
      new TypeError('Failed to fetch')
    ];
    for (const answer of answersOfNone) {
      answers(answer);
      // eslint-disable-next-line no-await-in-loop
      expect(await kioskAccessToken()).toBe('');
    }
  });

  it('asks the Pi once for calls made together, and again for the next', async () => {
    visit('?kiosk=1');
    const { fetch } = serves(() => token('a-token'));
    expect(await Promise.all([kioskAccessToken(), kioskAccessToken(), kioskAccessToken()])).toEqual([
      'a-token',
      'a-token',
      'a-token'
    ]);
    expect(fetch).toHaveBeenCalledTimes(1);
    // A refused token's new one is not the read under way for the one the Pi keeps.
    await Promise.all([kioskAccessToken(), kioskAccessToken({ refresh: true }), kioskAccessToken({ refresh: true })]);
    expect(fetch).toHaveBeenCalledTimes(3);
  });
});

describe('kioskAccessToken, when Pocket ID refuses the client the Pi keeps', () => {
  const ASK = `POST ${BUILD}/api/devices/oauth-client`;
  const HAND_OVER = `POST ${PI}/oauth/client`;

  /** A kiosk someone owns, with a clock the test moves. */
  function paired() {
    vi.useFakeTimers({ toFake: ['Date'] });
    visit('?kiosk=1');
    localStorage.setItem('maxmix.deviceSecret', 'a-secret');
    localStorage.setItem('maxmix.deviceId', '0a1b2c3d4e5f');
  }

  /**
   * A Pi whose client Pocket ID refuses until it is handed one again, and a server that answers a kiosk asking for
   * its client with `client()`.
   */
  function refusing(client: () => Response) {
    let isReplaced = false;
    return serves((url, method) => {
      if (url.origin !== PI) return client();
      if (method === 'POST') {
        isReplaced = true;
        return new Response(null, { status: 204 });
      }
      return isReplaced ? token('a-new-token') : refused();
    });
  }
  const created = () => Response.json({ client_id: 'screen-0a1b2c3d4e5f' });

  it('goes on with the secret, asks the server for the client again and hands it to the Pi, for a token the next time', async () => {
    paired();
    const { asked, fetch } = refusing(created);
    expect(await kioskAccessToken()).toBe('');
    await vi.waitFor(() => {
      expect(asked).toEqual([`GET ${tokenUrl(BUILD)}`, ASK, HAND_OVER]);
    });
    expect(new Headers(fetch.mock.calls[1]?.[1]?.headers).get('Authorization')).toBe('Bearer a-secret');
    expect(JSON.parse(fetch.mock.calls[2]?.[1]?.body as string)).toEqual({
      api: BUILD,
      deviceId: '0a1b2c3d4e5f',
      clientId: 'screen-0a1b2c3d4e5f',
      secret: 'a-secret'
    });
    expect(await kioskAccessToken()).toBe('a-new-token');
  });

  it('does the same for a new token that is refused, as for one a call was refused with', async () => {
    paired();
    const { asked } = refusing(created);
    expect(await kioskAccessToken({ refresh: true })).toBe('');
    await vi.waitFor(() => {
      expect(asked).toEqual([`GET ${tokenUrl(BUILD, true)}`, ASK, HAND_OVER]);
    });
  });

  it('asks the server no more than once a minute, however many calls find the client refused', async () => {
    paired();
    // Nobody owns the screen now: the server makes no client, and the Pi's stays refused.
    const { asked } = refusing(() => new Response(null, { status: 409 }));
    const asks = () => asked.filter(request => request === ASK).length;
    await Promise.all([kioskAccessToken(), kioskAccessToken({ refresh: true })]);
    await vi.waitFor(() => {
      expect(asks()).toBe(1);
    });
    vi.setSystemTime(Date.now() + CLIENT_RENEWAL_INTERVAL_MS - 1000);
    expect(await kioskAccessToken()).toBe('');
    expect(await kioskAccessToken()).toBe('');
    expect(asks()).toBe(1);

    vi.setSystemTime(Date.now() + 1000);
    expect(await kioskAccessToken()).toBe('');
    await vi.waitFor(() => {
      expect(asks()).toBe(2);
    });
    expect(asked).not.toContain(HAND_OVER);
  });

  it('does not keep the call waiting for the server', async () => {
    paired();
    // A server that never answers.
    vi.spyOn(globalThis, 'fetch').mockImplementation(input =>
      addressOf(input).startsWith(PI) ? Promise.resolve(refused()) : new Promise<Response>(() => {})
    );
    expect(await kioskAccessToken()).toBe('');
  });

  it('asks the server for nothing when Pocket ID only cannot be reached, or before anyone owns the kiosk', async () => {
    paired();
    const { asked } = serves(url => (url.origin === PI ? unreachable() : created()));
    expect(await kioskAccessToken()).toBe('');
    expect(await kioskAccessToken({ refresh: true })).toBe('');
    expect(asked).toEqual([`GET ${tokenUrl(BUILD)}`, `GET ${tokenUrl(BUILD, true)}`]);

    localStorage.removeItem('maxmix.deviceId');
    const unowned = refusing(created);
    expect(await kioskAccessToken()).toBe('');
    expect(unowned.asked).toEqual([`GET ${tokenUrl(BUILD)}`]);
  });
});

describe('giveOAuthClient', () => {
  const CLIENT = { api: BUILD, deviceId: '0a1b2c3d4e5f', clientId: 'screen-0a1b2c3d4e5f', secret: 'a-secret' };

  it('hands the client to the Pi, then checks that the Pi gets a new token with it', async () => {
    visit('?kiosk=1');
    const { asked, fetch } = serves((_url, method) =>
      method === 'POST' ? new Response(null, { status: 204 }) : token('a-token')
    );
    expect(await giveOAuthClient(CLIENT)).toBe('ready');
    expect(asked).toEqual([`POST ${PI}/oauth/client`, `GET ${tokenUrl(BUILD, true)}`]);
    const init = fetch.mock.calls[0]?.[1];
    expect(new Headers(init?.headers).get('Content-Type')).toBe('application/json');
    expect(JSON.parse(init?.body as string)).toEqual(CLIENT);
  });

  it('is unwanted by a Pi that keeps no client for the API, or has no such route, and off the kiosk', async () => {
    let status = 400;
    const { asked } = serves(() => new Response(null, { status }));
    expect(await giveOAuthClient(CLIENT)).toBe('unwanted');
    expect(asked).toEqual([]);
    visit('?kiosk=1');
    expect(await giveOAuthClient(CLIENT)).toBe('unwanted');
    status = 404;
    expect(await giveOAuthClient(CLIENT)).toBe('unwanted');
    status = 403;
    expect(await giveOAuthClient(CLIENT)).toBe('unwanted');
    // The token isn't asked for when the client wasn't kept.
    expect(asked).toEqual(Array.from({ length: 3 }, () => `POST ${PI}/oauth/client`));
  });

  it('fails when the Pi cannot take the client now, or gets no token with it', async () => {
    visit('?kiosk=1');
    serves(() => new Response(null, { status: 503 }));
    expect(await giveOAuthClient(CLIENT)).toBe('failed');
    serves(() => new TypeError('Failed to fetch'));
    expect(await giveOAuthClient(CLIENT)).toBe('failed');
    // Kept, but Pocket ID can't be reached for its token, or refuses the client the server just made.
    serves((_url, method) => new Response(null, { status: method === 'POST' ? 204 : 503 }));
    expect(await giveOAuthClient(CLIENT)).toBe('failed');
    const { asked } = serves((_url, method) => new Response(null, { status: method === 'POST' ? 204 : 502 }));
    expect(await giveOAuthClient(CLIENT)).toBe('failed');
    // Nobody owns the kiosk here yet, so it is the wizard that asks the server again, not this.
    expect(asked).toEqual([`POST ${PI}/oauth/client`, `GET ${tokenUrl(BUILD, true)}`]);
  });
});

describe('shareOAuthClients', () => {
  const CREATED = () => Response.json(oauthClient.answers.created.answer);
  /** A kiosk someone owns on the dev server. */
  function paired() {
    visit('?kiosk=1');
    localStorage.setItem('maxmix.deviceSecret', 'beta-secret');
    localStorage.setItem('maxmix.deviceId', 'beta-device');
  }
  /** The body of the request to `address`, as JSON. */
  const sentTo = (fetch: ReturnType<typeof serves>['fetch'], address: string) =>
    JSON.parse(fetch.mock.calls.find(([input]) => addressOf(input) === address)?.[1]?.body as string) as unknown;

  it('asks the server for the client of a kiosk whose Pi has none, and hands it over', async () => {
    paired();
    const { asked, fetch } = serves((url, method) => {
      if (url.origin === BUILD) return CREATED();
      return method === 'POST' ? new Response(null, { status: 204 }) : noClient();
    });
    await shareOAuthClients();
    expect(asked).toEqual([
      `GET ${tokenUrl(BUILD)}`,
      `POST ${BUILD}/api/devices/oauth-client`,
      `POST ${PI}/oauth/client`
    ]);
    expect(new Headers(fetch.mock.calls[1]?.[1]?.headers).get('Authorization')).toBe('Bearer beta-secret');
    expect(sentTo(fetch, `${PI}/oauth/client`)).toEqual({
      api: BUILD,
      deviceId: 'beta-device',
      clientId: 'screen-0a1b2c3d4e5f',
      secret: 'beta-secret'
    });
  });

  it('asks the server for nothing once the Pi has a client, whether or not it can reach Pocket ID now', async () => {
    paired();
    let canReachPocketId = true;
    const { asked } = serves(() => (canReachPocketId ? token('a-token') : unreachable()));
    await shareOAuthClients();
    canReachPocketId = false;
    await shareOAuthClients();
    expect(asked).toEqual([`GET ${tokenUrl(BUILD)}`, `GET ${tokenUrl(BUILD)}`]);
  });

  it('asks the server again for a client Pocket ID refuses, and hands it over in place of the one the Pi has', async () => {
    paired();
    const { asked, fetch } = serves((url, method) => {
      if (url.origin === BUILD) return CREATED();
      return method === 'POST' ? new Response(null, { status: 204 }) : refused();
    });
    // The app's first calls read the token as the start does: the server is asked once for them all.
    await Promise.all([shareOAuthClients(), kioskAccessToken(), kioskAccessToken()]);
    expect(asked).toEqual([
      `GET ${tokenUrl(BUILD)}`,
      `POST ${BUILD}/api/devices/oauth-client`,
      `POST ${PI}/oauth/client`
    ]);
    expect(sentTo(fetch, `${PI}/oauth/client`)).toEqual({
      api: BUILD,
      deviceId: 'beta-device',
      clientId: 'screen-0a1b2c3d4e5f',
      secret: 'beta-secret'
    });
  });

  it('hands nothing over while the server has no client for it, and asks again a minute on', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    paired();
    const refusals = [404, 409, 503, 401];
    const { asked } = serves(url =>
      url.origin === BUILD ? new Response(null, { status: refusals.shift() ?? 500 }) : noClient()
    );
    const posts = () => asked.filter(request => request.startsWith('POST'));
    await shareOAuthClients();
    // The same page asks no sooner (a start is a page loaded anew, which asks at once: the tests' beforeEach).
    await shareOAuthClients();
    expect(posts()).toHaveLength(1);
    for (let again = 0; again < 3; again += 1) {
      vi.setSystemTime(Date.now() + CLIENT_RENEWAL_INTERVAL_MS);
      // eslint-disable-next-line no-await-in-loop
      await shareOAuthClients();
    }
    expect(posts()).toEqual(Array.from({ length: 4 }, () => `POST ${BUILD}/api/devices/oauth-client`));
  });

  it('does nothing off the kiosk, before the kiosk is paired, or when the Pi is down', async () => {
    const { fetch } = serves(() => noClient());
    localStorage.setItem('maxmix.deviceSecret', 'beta-secret');
    localStorage.setItem('maxmix.deviceId', 'beta-device');
    await shareOAuthClients();
    visit('?kiosk=1');
    localStorage.removeItem('maxmix.deviceId');
    await shareOAuthClients();
    expect(fetch).not.toHaveBeenCalled();

    localStorage.setItem('maxmix.deviceId', 'beta-device');
    const { asked } = serves(() => new TypeError('Failed to fetch'));
    await expect(shareOAuthClients()).resolves.toBeUndefined();
    expect(asked).toEqual([`GET ${tokenUrl(BUILD)}`]);
  });

  it("gets a beta app's Pi the client of the production identity it put away too, for the updater", async () => {
    paired();
    localStorage.setItem(
      `maxmix.identityFor:${RUN}`,
      JSON.stringify({ 'maxmix.deviceSecret': 'stable-secret', 'maxmix.deviceId': 'stable-device' })
    );
    const { asked, fetch } = serves((url, method) => {
      // The Pi has the dev server's client, and none for production yet.
      if (method === 'GET' && url.origin === PI) return url.searchParams.get('api') === RUN ? noClient() : token('t');
      if (url.origin === PI) return new Response(null, { status: 204 });
      return Response.json({ client_id: 'screen-stable-device' });
    });
    await shareOAuthClients();
    expect(asked).toContain(`GET ${tokenUrl(BUILD)}`);
    expect(asked.filter(request => request.startsWith('POST'))).toEqual([
      `POST ${RUN}/api/devices/oauth-client`,
      `POST ${PI}/oauth/client`
    ]);
    const asking = fetch.mock.calls.find(([input]) => addressOf(input).startsWith(RUN));
    expect(new Headers(asking?.[1]?.headers).get('Authorization')).toBe('Bearer stable-secret');
    expect(sentTo(fetch, `${PI}/oauth/client`)).toEqual({
      api: RUN,
      deviceId: 'stable-device',
      clientId: 'screen-stable-device',
      secret: 'stable-secret'
    });
  });

  it("asks production again for a beta app's production client that Pocket ID refuses", async () => {
    paired();
    localStorage.setItem(
      `maxmix.identityFor:${RUN}`,
      JSON.stringify({ 'maxmix.deviceSecret': 'stable-secret', 'maxmix.deviceId': 'stable-device' })
    );
    const { asked, fetch } = serves((url, method) => {
      if (method === 'GET' && url.origin === PI) return url.searchParams.get('api') === RUN ? refused() : token('t');
      if (url.origin === PI) return new Response(null, { status: 204 });
      return Response.json({ client_id: 'screen-stable-device' });
    });
    await shareOAuthClients();
    expect(asked.filter(request => request.startsWith('POST'))).toEqual([
      `POST ${RUN}/api/devices/oauth-client`,
      `POST ${PI}/oauth/client`
    ]);
    expect(sentTo(fetch, `${PI}/oauth/client`)).toMatchObject({ api: RUN, deviceId: 'stable-device' });
  });

  it('asks production for nothing as the stable app, whose own identity is the production one', async () => {
    stubRuntimeConfig('countdownApi', RUN);
    paired();
    localStorage.setItem(
      `maxmix.identityFor:${BUILD}`,
      JSON.stringify({ 'maxmix.deviceSecret': 'beta-secret', 'maxmix.deviceId': 'beta-device' })
    );
    const { asked } = serves(() => token('a-token'));
    await shareOAuthClients();
    expect(asked).toEqual([`GET ${tokenUrl(RUN)}`]);
  });
});

describe('resetOAuthClient', () => {
  it("has the Pi forget the client it keeps for the kiosk's API", async () => {
    visit('?kiosk=1');
    const fetch = answers(new Response(null, { status: 204 }));
    await resetOAuthClient();
    const [url, init] = fetch.mock.calls[0] ?? [];
    expect(url).toBe(`${PI}/oauth/reset`);
    expect(init?.method).toBe('POST');
    expect(new Headers(init?.headers).get('Content-Type')).toBe('application/json');
    expect(JSON.parse(init?.body as string)).toEqual({ api: BUILD });
  });

  it('gives up quietly when the Pi is down or has no such route, and asks nothing off the kiosk', async () => {
    const fetch = answers(new TypeError('Failed to fetch'));
    await expect(resetOAuthClient()).resolves.toBeUndefined();
    expect(fetch).not.toHaveBeenCalled();
    visit('?kiosk=1');
    await expect(resetOAuthClient()).resolves.toBeUndefined();
    answers(new Response(null, { status: 404 }));
    await expect(resetOAuthClient()).resolves.toBeUndefined();
  });
});

describe('without storage', () => {
  it('neither registers nor reads credentials', () => {
    visit('?kiosk=1');
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    expect(deviceCredentials()).toBeNull();
    expect(needsSetup()).toBe(false);
    expect(keepDeviceId('0a1b2c3d4e5f')).toBe(false);
  });

  it('forgets nothing when storage is unavailable', () => {
    vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    expect(() => forgetRegistration()).not.toThrow();
  });
});
