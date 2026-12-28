import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SetupStatus } from 'countdown-api';
import touchscreen from '../../../vendor/countdown-api/src/countdown_api/fixtures/touchscreen.json';
import { SCOPES } from '../spotify/auth';
import { stubRuntimeConfig } from '../config/runtimeConfig';
import {
  deviceCredentials,
  deviceSecret,
  clearSeedFromProdPending,
  finishSetup,
  forgetRegistration,
  forgetSetupVerifier,
  hasProductionIdentity,
  isSeedFromProdPending,
  keepDeviceId,
  kioskScreen,
  matchIdentityToApi,
  needsSetup,
  pairingPageUrl,
  pairingState,
  pairingToken,
  productionConfigSnapshot,
  registerScreen,
  restoreSetupDone,
  secretHash,
  sendSetupReport,
  setupStart,
  setupStatus,
  setupVerifier,
  shareIdentity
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

function visit(search: string) {
  history.replaceState(null, '', `/${search}`);
}

beforeEach(() => {
  localStorage.clear();
  visit('');
  stubRuntimeConfig('countdownServer', 'https://countdown.build');
  stubRuntimeConfig('countdownApi', 'https://api.countdown.build');
});

afterEach(() => {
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

  const signIn = (phoneAddress: string) =>
    localStorage.setItem(
      'maxmix.people',
      JSON.stringify({
        clientId: touchscreen.setup_start.spotify.client_id,
        active: 'max',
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
