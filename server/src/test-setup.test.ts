// @vitest-environment node
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import type { Action } from './actions.ts';
import type { ConnectRequest, ConnectResult } from './nmcli.ts';
import { readPhones } from './phone-pairing.ts';
import { registryFile } from './registry.ts';
import { mergeSaved, NOTHING_SAVED, parseSaveRequest, testSetup } from './test-setup.ts';

const DEV = 'https://api.countdown.build';
const PRODUCTION = 'https://api.countdown.run';
const SECRET = 'a'.repeat(64);
const OTHER_SECRET = 'b'.repeat(64);
const HOME: ConnectRequest = { ssid: 'Home', password: 'battery staple', hidden: false, security: 'psk' };
const PHONE = { address: '1C:3C:78:F2:61:1D', name: 'Max’s iPhone', pairedAt: 1 };
const PEOPLE = '{"clientId":"c","activeId":"max","people":[{"spotifyId":"max","refreshToken":"r"}]}';

const config = (postcode: string | null, stops: string[], key: string | null = 'oslo') =>
  JSON.stringify({
    type: 'touchscreen',
    language: 'nb',
    arrivals: { stops: stops.map(id => ({ source: 'entur', id })) },
    weather: { key },
    notice_board: { postcode }
  });

/** A Pi on the HOME network, whose kept setup is in a folder of the test's own. */
async function pi() {
  const root = await mkdtemp(path.join(tmpdir(), 'test-setup-'));
  // A save after a sign-in may still be writing.
  onTestFinished(() => rm(root, { recursive: true, force: true, maxRetries: 5 }));
  const performed: Action[] = [];
  const wifi = {
    joined: vi.fn(() => Promise.resolve(HOME)),
    isOffline: vi.fn(() => false),
    connect: vi.fn<(request: ConnectRequest) => Promise<ConnectResult>>(() => Promise.resolve({ ok: true }))
  };
  const stopSoloist = vi.fn(() => Promise.resolve());
  const files = {
    file: path.join(root, 'kept', 'saved.json'),
    markerFile: path.join(root, 'state', 'restoring'),
    registryFile: path.join(root, 'state', 'registry.json'),
    phonesFile: path.join(root, 'state', 'phones.json'),
    soloistStateDir: path.join(root, 'soloist')
  };
  await mkdir(path.dirname(files.file));
  /** The service as it starts on this Pi: another call is another start. */
  const start = () =>
    testSetup({
      ...files,
      wifi,
      stopSoloist,
      perform: action => {
        performed.push(action);
        return Promise.resolve();
      },
      settleMs: 0,
      log: () => {
        // Quiet in tests.
      }
    });
  /** What a factory reset does: only the kept file is left. */
  const wipe = async () => {
    await rm(path.join(root, 'state'), { recursive: true, force: true });
    await rm(path.join(root, 'soloist'), { recursive: true, force: true });
    performed.length = 0;
  };
  const session = (person: string, name: string) => path.join(files.soloistStateDir, 'people', person, name);
  const writeSession = async (person: string, name: string, content: string | Buffer) => {
    await mkdir(path.dirname(session(person, name)), { recursive: true });
    await writeFile(session(person, name), content);
  };
  return { files, start, wipe, wifi, stopSoloist, performed, session, writeSession };
}

describe('mergeSaved', () => {
  const kept = mergeSaved(NOTHING_SAVED, {
    wifi: HOME,
    people: PEOPLE,
    devices: { [DEV]: { deviceId: 'old', secret: SECRET, config: config('0150', ['58381']) } }
  });

  it('keeps what an update says nothing of', () => {
    expect(mergeSaved(kept, {})).toEqual(kept);
    expect(mergeSaved(kept, { wifi: null }).wifi).toEqual(HOME);
  });

  it('takes a new device at once, and leaves it the config kept so far', () => {
    const { devices } = mergeSaved(kept, {
      devices: { [DEV]: { deviceId: 'new', secret: OTHER_SECRET, config: null } }
    });
    expect(devices[DEV]).toEqual({ deviceId: 'new', secret: OTHER_SECRET, config: config('0150', ['58381']) });
  });

  it('keeps the place, the postcode and the stops when a config has none, and takes the rest of it', () => {
    const blank = JSON.stringify({ ...(JSON.parse(config(null, [], null)) as object), language: 'en' });
    const { devices } = mergeSaved(kept, { devices: { [DEV]: { deviceId: 'old', secret: SECRET, config: blank } } });
    expect(JSON.parse(devices[DEV]?.config ?? '')).toEqual({
      ...(JSON.parse(config('0150', ['58381'])) as object),
      language: 'en'
    });
  });

  it('keeps each server’s device apart', () => {
    const { devices } = mergeSaved(kept, {
      devices: { [PRODUCTION]: { deviceId: 'prod', secret: OTHER_SECRET, config: null } }
    });
    expect(Object.keys(devices)).toEqual([DEV, PRODUCTION]);
  });
});

describe('parseSaveRequest', () => {
  it('takes the people and the devices of the servers it knows, and nothing else', () => {
    const device = { deviceId: 'd', secret: SECRET, config: null };
    expect(parseSaveRequest({ people: PEOPLE, devices: { [DEV]: device, 'https://evil.example': device } })).toEqual({
      people: PEOPLE,
      devices: { [DEV]: device }
    });
    expect(parseSaveRequest({ people: '{"people":[]}' })).toEqual({});
    expect(parseSaveRequest({ devices: { [DEV]: { ...device, secret: 'short' } } })).toEqual({ devices: {} });
    expect(parseSaveRequest(null)).toBeNull();
  });
});

describe('testSetup', () => {
  const DEVICES = {
    [DEV]: { deviceId: 'dev', secret: SECRET, config: config('0150', ['58381']) },
    [PRODUCTION]: { deviceId: 'prod', secret: OTHER_SECRET, config: null }
  };

  it('is off, and keeps and restores nothing, until it is switched on', async () => {
    const { files, start } = await pi();
    const setup = start();
    await setup.save({ people: PEOPLE });
    await setup.keys.remember('a-key');
    expect(await setup.state()).toEqual({ on: false, restoring: false, joining: false, people: null, devices: {} });
    expect(await setup.restore()).toBe(false);
    expect(await setup.keys.recall()).toBeNull();
    await expect(stat(files.file)).rejects.toThrow('ENOENT');
  });

  it('keeps the setup for the kiosk user alone, and deletes it all when switched off', async () => {
    const { files, start, performed } = await pi();
    const setup = start();
    await setup.setOn(true);
    await setup.save({ people: PEOPLE, devices: DEVICES });
    expect((await stat(files.file)).mode & 0o777).toBe(0o600);
    expect(await start().state()).toMatchObject({ on: true, people: PEOPLE, devices: DEVICES });
    await setup.setOn(false);
    await expect(stat(files.file)).rejects.toThrow('ENOENT');
    expect(performed).toEqual(['bonds-forget']);
  });

  it('puts everything back after a reset, and says it is restoring until the app is done', async () => {
    const { files, start, wipe, wifi, performed, session, writeSession, stopSoloist } = await pi();
    const before = start();
    await before.setOn(true);
    await mkdir(path.dirname(files.phonesFile), { recursive: true });
    await writeFile(files.phonesFile, JSON.stringify([PHONE]));
    await writeSession('max', 'credentials.json', 'a session');
    before.signedIn('max');
    await before.keys.remember('a-key');
    await before.save({ people: PEOPLE, devices: DEVICES });
    expect(performed).toContain('bonds-save');

    await wipe();
    wifi.isOffline.mockReturnValue(true);
    const after = start();
    expect((await after.state()).restoring).toBe(false);
    expect(await after.restore()).toBe(true);
    expect(stopSoloist).toHaveBeenCalledTimes(1);
    expect(await readFile(session('max', 'credentials.json'), 'utf8')).toBe('a session');
    expect(await readPhones(files.phonesFile)).toEqual([PHONE]);
    expect(await registryFile(files.registryFile).read()).toEqual({ deviceId: 'prod', secret: OTHER_SECRET });
    expect(await after.keys.recall()).toBe('a-key');
    expect(wifi.connect).toHaveBeenCalledExactlyOnceWith(HOME);
    expect(performed).toEqual(['tailscale-join', 'bonds-restore']);
    // The restarted service still says so, until the app has everything.
    expect((await start().state()).restoring).toBe(true);
    await after.done();
    expect((await start().state()).restoring).toBe(false);
  });

  it('leaves what this run did: its network, its production device, its phones and its Soloist sign-in', async () => {
    const { files, start, wipe, wifi, session, writeSession, stopSoloist } = await pi();
    const before = start();
    await before.setOn(true);
    await writeSession('max', 'credentials.json', 'a session');
    before.signedIn('max');
    await before.save({ people: PEOPLE, devices: DEVICES });

    await wipe();
    const after = start();
    await registryFile(files.registryFile).write({ deviceId: 'this-run', secret: SECRET });
    await writeSession('max', 'credentials.json', 'a newer session');
    after.signedIn('max');
    expect(await after.restore()).toBe(true);
    expect(wifi.connect).not.toHaveBeenCalled();
    expect(stopSoloist).not.toHaveBeenCalled();
    expect(await readFile(session('max', 'credentials.json'), 'utf8')).toBe('a newer session');
    expect((await registryFile(files.registryFile).read())?.deviceId).toBe('this-run');
  });

  it('keeps the Soloist key fetched before it was switched on, as Soloist asks for it only when it starts', async () => {
    const { start, wipe } = await pi();
    const before = start();
    await before.keys.remember('a-key');
    await before.setOn(true);
    await before.save({ people: PEOPLE });
    await wipe();
    expect(await start().keys.recall()).toBe('a-key');
  });

  it('puts back the session of someone signed out since, as by Set up again from Account', async () => {
    const { files, start, session, writeSession } = await pi();
    const setup = start();
    await setup.setOn(true);
    await writeSession('max', 'credentials.json', 'a session');
    setup.signedIn('max');
    await setup.save({ people: PEOPLE });
    setup.signedOut('max');
    await rm(files.soloistStateDir, { recursive: true });
    await setup.restore();
    expect(await readFile(session('max', 'credentials.json'), 'utf8')).toBe('a session');
  });

  it('keeps no Soloist folder nobody signed in to, and none of its cache', async () => {
    const { start, wipe, session, writeSession } = await pi();
    const before = start();
    await before.setOn(true);
    await writeSession('ola', 'credentials.json', 'signed out');
    await writeSession('max', 'credentials.json', 'a session');
    await writeSession('max', 'cache/song', 'some sound');
    await writeSession('max', 'big', Buffer.alloc(100_000));
    before.signedIn('max');
    await before.save({ people: PEOPLE });
    await wipe();
    await start().restore();
    expect(await readFile(session('max', 'credentials.json'), 'utf8')).toBe('a session');
    await expect(stat(session('max', 'cache/song'))).rejects.toThrow('ENOENT');
    await expect(stat(session('max', 'big'))).rejects.toThrow('ENOENT');
    await expect(stat(session('ola', 'credentials.json'))).rejects.toThrow('ENOENT');
  });

  it('says while it joins the kept network, and goes on when it could not', async () => {
    const { start, wifi } = await pi();
    const setup = start();
    await setup.setOn(true);
    await setup.save({ people: PEOPLE });
    const joining = Promise.withResolvers<ConnectResult>();
    wifi.isOffline.mockReturnValue(true);
    wifi.connect.mockReturnValue(joining.promise);
    await setup.restore();
    expect((await setup.state()).joining).toBe(true);
    joining.resolve({ ok: false, error: 'Out of range.' });
    await vi.waitFor(async () => {
      expect((await setup.state()).joining).toBe(false);
    });
    expect((await setup.state()).restoring).toBe(true);
  });
});
