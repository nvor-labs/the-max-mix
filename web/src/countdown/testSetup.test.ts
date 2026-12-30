import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TouchscreenConfig } from 'countdown-api';
import fixture from '../../../vendor/countdown-api/src/countdown_api/fixtures/touchscreen.json';
import { peopleOnKiosk } from '../spotify/auth';
import { getClientId } from '../spotify/settings';
import { KIOSK_SERVICE } from '../utils/kioskService';
import { deviceCredentials, finishSetup, reopenSetup } from './registration';
import type { KeptDevice } from './registration';

const RUN = 'https://api.countdown.run';
const BUILD = 'https://api.countdown.build';
const CONFIG = fixture.config as TouchscreenConfig;
const BETA: KeptDevice = { deviceId: 'beta', secret: 'beta-secret', config: JSON.stringify(CONFIG) };
const STABLE: KeptDevice = { deviceId: 'stable', secret: 'stable-secret', config: null };

const people = (refreshToken: string, phoneAddress = '') =>
  JSON.stringify({
    clientId: getClientId(),
    activeId: 'max',
    people: [{ spotifyId: 'max', name: 'Max', imageUrl: '', refreshToken, phoneAddress }]
  });

/** The Pi's service with `state` kept, and countdown-server, which says of a secret it is asked about what `owns` does. */
function pi({ owns = {}, ...state }: { owns?: Record<string, number>; [kept: string]: unknown } = {}) {
  let kept = { on: true, restoring: false, joining: false, people: null as string | null, devices: {}, ...state };
  const posts: [string, unknown][] = [];
  const fetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const request = new Request(input, init);
    const { origin, pathname } = new URL(request.url);
    if (origin !== KIOSK_SERVICE) {
      const secret = request.headers.get('Authorization')?.replace('Bearer ', '') ?? '';
      return new Response('{}', { status: owns[secret] ?? 401, headers: { 'Content-Type': 'application/json' } });
    }
    if (request.method === 'GET') return Response.json(kept);
    const body: unknown = await request.json();
    posts.push([pathname, body]);
    if (pathname === '/test-setup') kept = { ...kept, on: (body as { on: boolean }).on };
    else if (pathname === '/test-setup/restore') kept = { ...kept, restoring: true };
    return new Response(null, { status: 204 });
  });
  vi.stubGlobal('fetch', fetch);
  const sent = (path: string) => posts.filter(([posted]) => posted === `/test-setup${path}`).map(([, body]) => body);
  return { sent, fetch };
}

/** The module as a page that has just loaded has it. */
async function page() {
  vi.resetModules();
  const { stubRuntimeConfig } = await import('../config/runtimeConfig');
  stubRuntimeConfig('countdownApi', BUILD);
  stubRuntimeConfig('countdownServer', 'https://countdown.build');
  return import('./testSetup');
}

const store = (device: KeptDevice) => {
  localStorage.setItem('maxmix.deviceSecret', device.secret);
  localStorage.setItem('maxmix.deviceId', device.deviceId);
};

beforeEach(() => {
  vi.useFakeTimers();
  localStorage.clear();
  history.replaceState(null, '', '/?kiosk=1');
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  localStorage.clear();
  sessionStorage.clear();
  history.replaceState(null, '', '/');
});

describe('keeping the setup', () => {
  it('sends the people and the devices when they change, and the config only of a finished setup', async () => {
    const { sent } = pi();
    const { startTestSetup, SAVE_EVERY_MS } = await page();
    await startTestSetup(KIOSK_SERVICE);
    store(BETA);
    localStorage.setItem('maxmix.deviceConfig', BETA.config ?? '');
    localStorage.setItem(
      `maxmix.identityFor:${RUN}`,
      JSON.stringify({ 'maxmix.deviceSecret': STABLE.secret, 'maxmix.deviceId': STABLE.deviceId })
    );
    await vi.advanceTimersByTimeAsync(SAVE_EVERY_MS);
    expect(sent('/save')).toEqual([{ people: null, devices: { [BUILD]: { ...BETA, config: null }, [RUN]: STABLE } }]);
    await vi.advanceTimersByTimeAsync(SAVE_EVERY_MS * 3);
    expect(sent('/save')).toHaveLength(1);
    localStorage.setItem('maxmix.people', people('a-login'));
    finishSetup();
    await vi.advanceTimersByTimeAsync(SAVE_EVERY_MS);
    expect(sent('/save').at(-1)).toEqual({ people: people('a-login'), devices: { [BUILD]: BETA, [RUN]: STABLE } });
  });

  it('keeps the phone someone had while they have none in a setup that isn’t finished, and puts it back', async () => {
    const PHONE = '1C:3C:78:F2:61:1D';
    const { sent } = pi({ people: people('a-login', PHONE) });
    const { startTestSetup, restoreSetup, SAVE_EVERY_MS } = await page();
    await startTestSetup(KIOSK_SERVICE);
    store(BETA);
    // Their sign-in was renewed since, and the phone is to be paired again.
    localStorage.setItem('maxmix.people', people('a-newer-login'));
    reopenSetup();
    await vi.advanceTimersByTimeAsync(SAVE_EVERY_MS);
    expect(sent('/save').at(-1)).toMatchObject({ people: people('a-newer-login', PHONE) });
    await restoreSetup();
    expect(peopleOnKiosk()).toMatchObject([{ name: 'Max', phoneAddress: PHONE }]);
    // Unlinked in Settings, in a finished setup, it is not kept.
    localStorage.setItem('maxmix.people', people('a-newer-login'));
    finishSetup();
    await vi.advanceTimersByTimeAsync(SAVE_EVERY_MS);
    expect(sent('/save').at(-1)).toMatchObject({ people: people('a-newer-login') });
  });

  it('sends nothing while it is off, nor from another copy of the app than the Pi’s', async () => {
    const { sent, fetch } = pi({ on: false });
    const { startTestSetup, isSetupKept, setSetupKept, SAVE_EVERY_MS } = await page();
    store(BETA);
    await startTestSetup('https://the-max-mix.vorkinn.org');
    expect(fetch).not.toHaveBeenCalled();
    await startTestSetup(KIOSK_SERVICE);
    await vi.advanceTimersByTimeAsync(SAVE_EVERY_MS);
    expect(sent('/save')).toEqual([]);
    // Switched on, it is kept at once.
    expect(await setSetupKept(true)).toBe(true);
    expect(isSetupKept()).toBe(true);
    expect(sent('/save')).toHaveLength(1);
    expect(await setSetupKept(false)).toBe(true);
    expect(isSetupKept()).toBe(false);
  });
});

describe('restoring it', () => {
  const KEPT = { people: people('a-login'), devices: { [BUILD]: BETA, [RUN]: STABLE } };

  it('takes the kept people and device, and puts the other server’s away', async () => {
    const { sent } = pi(KEPT);
    const { startTestSetup, restoreSetup } = await page();
    await startTestSetup(KIOSK_SERVICE);
    // Nothing is taken before it is asked for.
    expect(localStorage.getItem('maxmix.people')).toBeNull();
    localStorage.setItem('maxmix.deviceSecret', 'this-run');
    expect(await restoreSetup()).toBe(true);
    expect(sent('/restore')).toHaveLength(1);
    expect(peopleOnKiosk().map(({ name }) => name)).toEqual(['Max']);
    // It registers with the kept secret, for the server to say whether the device still has an owner.
    expect(localStorage.getItem('maxmix.deviceSecret')).toBe(BETA.secret);
    expect(deviceCredentials()).toBeNull();
    expect(JSON.parse(localStorage.getItem(`maxmix.identityFor:${RUN}`) ?? '')).toEqual({
      'maxmix.deviceSecret': STABLE.secret,
      'maxmix.deviceId': STABLE.deviceId
    });
  });

  it('leaves the people and the device of this run', async () => {
    pi(KEPT);
    const { startTestSetup, restoreSetup } = await page();
    await startTestSetup(KIOSK_SERVICE);
    store({ ...BETA, deviceId: 'this-run', secret: 'this-run-secret' });
    const mine = people('this-runs-login');
    localStorage.setItem('maxmix.people', mine);
    expect(await restoreSetup()).toBe(true);
    expect(localStorage.getItem('maxmix.people')).toBe(mine);
    expect(deviceCredentials()?.deviceId).toBe('this-run');
  });

  it('puts back the person Set up again from Account signed out, beside those who stayed', async () => {
    const { sent } = pi(KEPT);
    const { startTestSetup, restoreSetup, SAVE_EVERY_MS } = await page();
    await startTestSetup(KIOSK_SERVICE);
    const ola = { spotifyId: 'ola', name: 'Ola', imageUrl: '', refreshToken: 'another-login', phoneAddress: '' };
    localStorage.setItem('maxmix.people', JSON.stringify({ clientId: getClientId(), activeId: null, people: [ola] }));
    // A list with nobody active is not kept over the one with its owner.
    store(BETA);
    await vi.advanceTimersByTimeAsync(SAVE_EVERY_MS);
    expect(sent('/save').at(-1)).toMatchObject({ people: null });
    await restoreSetup();
    expect(peopleOnKiosk().map(({ name, active }) => [name, active])).toEqual([
      ['Max', true],
      ['Ola', false]
    ]);
  });

  it('leaves a device its owner has just linked, before the wizard has heard of it', async () => {
    pi({ ...KEPT, owns: { 'this-run': 200 } });
    const { startTestSetup, restoreSetup } = await page();
    await startTestSetup(KIOSK_SERVICE);
    localStorage.setItem('maxmix.deviceSecret', 'this-run');
    await restoreSetup();
    expect(localStorage.getItem('maxmix.deviceSecret')).toBe('this-run');
  });

  it('does nothing with nothing kept', async () => {
    const { sent } = pi({ on: false });
    const { startTestSetup, restoreSetup } = await page();
    await startTestSetup(KIOSK_SERVICE);
    expect(await restoreSetup()).toBe(false);
    expect(sent('/restore')).toEqual([]);
  });

  it('puts back at the next start what the browser lost, and is over once the app has been up for a while', async () => {
    const { sent } = pi({ ...KEPT, restoring: true });
    const { startTestSetup, isRestoringSetup, CONFIRM_AFTER_MS } = await page();
    await startTestSetup(KIOSK_SERVICE);
    expect(isRestoringSetup()).toBe(true);
    expect(peopleOnKiosk()).toHaveLength(1);
    // Still in the wizard: not over, however long it takes.
    await vi.advanceTimersByTimeAsync(CONFIRM_AFTER_MS * 2);
    expect(sent('/done')).toEqual([]);
    finishSetup();
    await vi.advanceTimersByTimeAsync(CONFIRM_AFTER_MS);
    expect(sent('/done')).toHaveLength(1);
    expect(isRestoringSetup()).toBe(false);
  });

  it('says whether the config could be saved to the server, and has nothing to save without one', async () => {
    pi({ ...KEPT, restoring: true });
    const { startTestSetup, restoreConfig } = await page();
    await startTestSetup(KIOSK_SERVICE);
    localStorage.setItem('maxmix.deviceId', 'beta');
    // The server answers no config here, so it is to be tried again.
    expect(await restoreConfig(false)).toBe(false);

    pi({ devices: { [RUN]: STABLE } });
    const without = await page();
    await without.startTestSetup(KIOSK_SERVICE);
    expect(await without.restoreConfig(false)).toBe(true);
  });
});
