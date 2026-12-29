// @vitest-environment node
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import touchscreen from '../../vendor/countdown-api/src/countdown_api/fixtures/touchscreen.json' with { type: 'json' };
import { registryChannel } from './image-update-io.ts';
import {
  parseHandedIdentity,
  parseIdentity,
  parseRegistryChannel,
  REGISTRY_API,
  registryFile,
  registryId
} from './registry.ts';

const IDENTITY = { deviceId: 'a1b2-c3', secret: 'ab'.repeat(32) };
const folders: string[] = [];

async function folder(): Promise<string> {
  const made = await mkdtemp(path.join(tmpdir(), 'registry-'));
  folders.push(made);
  return made;
}

afterEach(async () => {
  vi.unstubAllGlobals();
  await Promise.all(folders.splice(0).map(made => rm(made, { recursive: true, force: true })));
});

describe('parseIdentity', () => {
  it('takes a device ID and a 32-byte hex secret, and nothing else', () => {
    expect(parseIdentity({ ...IDENTITY, extra: 1 })).toEqual(IDENTITY);
    expect(parseIdentity({ ...IDENTITY, secret: 'AB'.repeat(32) })).toBeNull();
    expect(parseIdentity({ ...IDENTITY, deviceId: 'has space' })).toBeNull();
    expect(parseIdentity({ deviceId: IDENTITY.deviceId })).toBeNull();
    expect(parseIdentity(null)).toBeNull();
  });

  it('takes the API it was handed for beside it', () => {
    expect(parseHandedIdentity({ api: REGISTRY_API, ...IDENTITY })).toEqual({ api: REGISTRY_API, identity: IDENTITY });
    expect(parseHandedIdentity(IDENTITY)).toBeNull();
  });
});

describe('parseRegistryChannel', () => {
  it("reads the channel in countdown-api's example touchscreen config", () => {
    expect(parseRegistryChannel(touchscreen.config)).toBe('stable');
  });

  it("reads a touchscreen's update channel", () => {
    expect(parseRegistryChannel({ type: 'touchscreen', update_channel: 'beta' })).toBe('beta');
    expect(parseRegistryChannel({ type: 'touchscreen', update_channel: 'stable' })).toBe('stable');
    expect(parseRegistryChannel({ type: 'touchscreen', update_channel: 'nightly' })).toBeNull();
    expect(parseRegistryChannel({ type: 'touchscreen' })).toBeNull();
    expect(parseRegistryChannel({ type: 'epaper', update_channel: 'beta' })).toBeNull();
  });
});

describe('registryFile', () => {
  it('keeps the identity for its owner alone, and reads nothing from a missing or broken file', async () => {
    const file = path.join(await folder(), 'state', 'registry.json');
    const store = registryFile(file);
    await expect(store.read()).resolves.toBeNull();
    await store.write(IDENTITY);
    await expect(store.read()).resolves.toEqual(IDENTITY);
    expect((await stat(file)).mode & 0o777).toBe(0o600);
    expect(JSON.parse(await readFile(file, 'utf8'))).toEqual(IDENTITY);
  });
});

describe('registryId', () => {
  it('is the ID alone, and null for one the contract would refuse or none', async () => {
    const file = path.join(await folder(), 'registry.json');
    await expect(registryId(file)).resolves.toBeNull();
    await registryFile(file).write({ ...IDENTITY, deviceId: 'a1b2c3d4e5f6' });
    await expect(registryId(file)).resolves.toBe('a1b2c3d4e5f6');
    await registryFile(file).write(IDENTITY);
    await expect(registryId(file)).resolves.toBeNull();
  });
});

function serve(response: Response | Error) {
  const fetchMock = vi.fn<typeof fetch>(() =>
    response instanceof Error ? Promise.reject(response) : Promise.resolve(response)
  );
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

describe('registryChannel', () => {
  it('asks the registry for the config with the kept secret', async () => {
    const file = path.join(await folder(), 'registry.json');
    await registryFile(file).write(IDENTITY);
    const fetchMock = serve(Response.json({ type: 'touchscreen', update_channel: 'beta' }));
    await expect(registryChannel(file)).resolves.toBe('beta');
    expect(fetchMock.mock.calls[0]?.[0]).toBe(`${REGISTRY_API}/api/devices/config`);
    expect(fetchMock.mock.calls[0]?.[1]?.headers).toEqual({ Authorization: `Bearer ${IDENTITY.secret}` });
  });

  it('is null with no identity, or one the registry does not know', async () => {
    const file = path.join(await folder(), 'registry.json');
    const fetchMock = serve(new Response(null, { status: 401 }));
    await expect(registryChannel(file)).resolves.toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
    await registryFile(file).write(IDENTITY);
    await expect(registryChannel(file)).resolves.toBeNull();
  });

  it('fails offline or on a server error, so the last answer stands', async () => {
    const file = path.join(await folder(), 'registry.json');
    await registryFile(file).write(IDENTITY);
    serve(new Response(null, { status: 503 }));
    await expect(registryChannel(file)).rejects.toThrow('503');
    serve(new TypeError('fetch failed'));
    await expect(registryChannel(file)).rejects.toThrow('fetch failed');
  });
});
