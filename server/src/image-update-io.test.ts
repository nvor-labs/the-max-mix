// @vitest-environment node
import { mkdtemp, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { deviceAuthFromFile } from './device-auth.ts';
import { registryChannel, updateIO, withMounted } from './image-update-io.ts';
import type { Rauc } from './rauc.ts';

const io = updateIO({} as Rauc);

/** An answer that never ends, and how far it was read. */
function endless() {
  const read = { pulls: 0, isCancelled: false };
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      read.pulls += 1;
      controller.enqueue(new Uint8Array(64 * 1024).fill(32));
    },
    cancel() {
      read.isCancelled = true;
    }
  });
  return { body, read };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('fetching the small files of a release', () => {
  it('reads text and bytes, and null for 404', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string) =>
        Promise.resolve(url.endsWith('gone') ? new Response('', { status: 404 }) : new Response('v1.0.1\n'))
      )
    );
    await expect(io.fetchText('https://example.com/bundle.txt')).resolves.toBe('v1.0.1\n');
    await expect(io.fetchBytes('https://example.com/sig')).resolves.toEqual(Buffer.from('v1.0.1\n'));
    await expect(io.fetchText('https://example.com/gone')).resolves.toBeNull();
    await expect(io.fetchBytes('https://example.com/gone')).resolves.toBeNull();
  });

  it('stops reading an answer that is too large, and closes it', async () => {
    for (const fetchOne of [io.fetchText, io.fetchBytes]) {
      const { body, read } = endless();
      vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(new Response(body)));
      // eslint-disable-next-line no-await-in-loop
      await expect(fetchOne('https://example.com/bundle.txt')).rejects.toThrow('is larger than');
      expect(read.isCancelled).toBe(true);
      expect(read.pulls).toBeLessThan(10);
    }
  });

  it('does not read an answer whose length says it is too large', async () => {
    const { body, read } = endless();
    const response = new Response(body, { headers: { 'Content-Length': String(1024 * 1024) } });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(response));
    await expect(io.fetchText('https://example.com/bundle.txt')).rejects.toThrow('is larger than');
    expect(read.pulls).toBeLessThan(2);
  });
});

/** A folder of the test's own for mount points, and the programs run, as a fake for runProgram that fails `fails`. */
async function mountPlace(fails = '') {
  const made = await mkdtemp(path.join(tmpdir(), 'mounted-'));
  const parent = await realpath(made);
  onTestFinished(() => rm(parent, { recursive: true, force: true }));
  const ran: string[] = [];
  const run = (argv: string[]) => {
    ran.push(argv.map(word => (word.startsWith(parent) ? 'MOUNT_POINT' : word)).join(' '));
    return argv[0] === fails ? Promise.reject(new Error(`${fails} failed`)) : Promise.resolve();
  };
  return { parent, ran, run, prefix: path.join(parent, 'boot-') };
}

describe('mounting a boot partition', () => {
  it('mounts it for the step, and unmounts it and removes the mount point after, also when the step fails', async () => {
    const { parent, ran, run, prefix } = await mountPlace();
    await expect(withMounted('/dev/sda1', () => Promise.resolve('done'), run, prefix)).resolves.toBe('done');
    await expect(withMounted('/dev/sda1', () => Promise.reject(new Error('no root')), run, prefix)).rejects.toThrow(
      'no root'
    );
    expect(ran).toEqual([
      '/usr/bin/mount /dev/sda1 MOUNT_POINT',
      '/usr/bin/umount MOUNT_POINT',
      '/usr/bin/mount /dev/sda1 MOUNT_POINT',
      '/usr/bin/umount MOUNT_POINT'
    ]);
    await expect(readdir(parent)).resolves.toEqual([]);
  });

  it('removes the mount point when the mount fails, and does not run the step', async () => {
    const { parent, ran, run, prefix } = await mountPlace('/usr/bin/mount');
    const step = vi.fn();
    await expect(withMounted('/dev/sda1', step, run, prefix)).rejects.toThrow('/usr/bin/mount failed');
    expect(step).not.toHaveBeenCalled();
    expect(ran).toEqual(['/usr/bin/mount /dev/sda1 MOUNT_POINT']);
    await expect(readdir(parent)).resolves.toEqual([]);
  });
});

const REGISTRY = 'https://api.countdown.run';
const CONFIG_URL = `${REGISTRY}/api/devices/config`;
const TOKEN_URL = 'https://id.countdown.run/api/oidc/token';
const SECRET = 'ab'.repeat(32);
const IDENTITY = { deviceId: 'a1b2c3d4e5f6', secret: SECRET };
const CLIENT = { ...IDENTITY, clientId: 'screen-a1b2c3d4e5f6' };
const TOKEN = 'first.token.one';
const NEW_TOKEN = 'second.token.two';

/** What the registry or Pocket ID answers a request with, or what the request fails with. */
type Answer = Response | Error;

const granted = (accessToken: string) =>
  Response.json({ access_token: accessToken, token_type: 'Bearer', expires_in: 3600 });
const onChannel = (channel: string) => Response.json({ type: 'touchscreen', update_channel: channel });
const status = (code: number) => new Response(null, { status: code });
const offline = () =>
  new TypeError('fetch failed', { cause: Object.assign(new Error('offline'), { code: 'ENOTFOUND' }) });

/**
 * A Pi with what kiosk-server keeps (the identity, and the production client unless `hasClient` is false), on a network
 * where Pocket ID gives `exchanges` and the registry `configs`, each one after the other.
 */
async function updaterPi({
  hasIdentity = true,
  hasClient = true,
  exchanges = [],
  configs = []
}: {
  hasIdentity?: boolean;
  hasClient?: boolean;
  exchanges?: Answer[];
  configs?: Answer[];
}) {
  const made = await mkdtemp(path.join(tmpdir(), 'registry-channel-'));
  onTestFinished(() => rm(made, { recursive: true, force: true }));
  const registry = path.join(made, 'registry.json');
  const clientFile = path.join(made, 'oauth-client.json');
  if (hasIdentity) await writeFile(registry, JSON.stringify(IDENTITY));
  if (hasClient) await writeFile(clientFile, JSON.stringify({ clients: { [REGISTRY]: CLIENT } }));
  const left = new Map([
    [TOKEN_URL, [...exchanges]],
    [CONFIG_URL, [...configs]]
  ]);
  const fetched = vi.fn<typeof fetch>(input => {
    const url = typeof input === 'string' ? input : '';
    const next = left.get(url)?.shift();
    if (next === undefined) return Promise.reject(new Error(`No request to ${url} was expected.`));
    return next instanceof Response ? Promise.resolve(next) : Promise.reject(next);
  });
  vi.stubGlobal('fetch', fetched);
  const log = vi.fn<(line: string) => void>();
  const warn = vi.fn<(line: string) => void>();
  /** The channel as the updater asks for it: with the client's token when kiosk-server keeps one. */
  const channel = () => registryChannel(registry, deviceAuthFromFile({ clientFile, log, warn }));
  /** Where each request went, with what the registry's came with. */
  const requests = () =>
    fetched.mock.calls.map(([url, init]) =>
      url === CONFIG_URL ? `config ${new Headers(init?.headers).get('Authorization')}` : url
    );
  /** The form the first request sent, which is the exchange when there is a client. */
  const form = () => {
    const body = fetched.mock.calls[0]?.[1]?.body;
    return Object.fromEntries(new URLSearchParams(typeof body === 'string' ? body : ''));
  };
  return { channel, requests, form, fetched, registry, log, warn };
}

describe("the Pi's channel on the registry", () => {
  it('asks nothing before the Pi has an identity there', async () => {
    const { channel, fetched } = await updaterPi({ hasIdentity: false });
    await expect(channel()).resolves.toBeNull();
    expect(fetched).not.toHaveBeenCalled();
  });

  it("asks with the identity's secret while there is no client, as before", async () => {
    const { channel, requests, log, warn } = await updaterPi({ hasClient: false, configs: [onChannel('beta')] });
    await expect(channel()).resolves.toBe('beta');
    expect(requests()).toEqual([`config Bearer ${SECRET}`]);
    expect(log).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();
  });

  it('asks with the secret alone when it is given no tokens', async () => {
    const { registry, requests } = await updaterPi({ configs: [onChannel('stable')] });
    await expect(registryChannel(registry)).resolves.toBe('stable');
    expect(requests()).toEqual([`config Bearer ${SECRET}`]);
  });

  it("exchanges the production client at production's Pocket ID and asks with the token", async () => {
    const { channel, requests, form, log, warn } = await updaterPi({
      exchanges: [granted(TOKEN)],
      configs: [onChannel('beta')]
    });
    await expect(channel()).resolves.toBe('beta');
    expect(requests()).toEqual([TOKEN_URL, `config Bearer ${TOKEN}`]);
    expect(form()).toEqual({
      grant_type: 'client_credentials',
      client_id: CLIENT.clientId,
      client_secret: SECRET,
      resource: REGISTRY
    });
    expect(log).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();
  });

  it('asks once more with a new token after a 401, and then with the secret', async () => {
    const retried = await updaterPi({
      exchanges: [granted(TOKEN), granted(NEW_TOKEN)],
      configs: [status(401), onChannel('beta')]
    });
    await expect(retried.channel()).resolves.toBe('beta');
    expect(retried.requests()).toEqual([TOKEN_URL, `config Bearer ${TOKEN}`, TOKEN_URL, `config Bearer ${NEW_TOKEN}`]);
    expect(retried.warn).not.toHaveBeenCalled();

    const untaken = await updaterPi({
      exchanges: [granted(TOKEN), granted(NEW_TOKEN)],
      configs: [status(401), status(401), onChannel('stable')]
    });
    await expect(untaken.channel()).resolves.toBe('stable');
    expect(untaken.requests()).toEqual([
      TOKEN_URL,
      `config Bearer ${TOKEN}`,
      TOKEN_URL,
      `config Bearer ${NEW_TOKEN}`,
      `config Bearer ${SECRET}`
    ]);
    expect(untaken.warn.mock.calls).toEqual([
      [`${REGISTRY} answered 401 to a token and to a new one. Asking with the device secret.`]
    ]);
  });

  it('has no channel when the registry knows neither the tokens nor the secret', async () => {
    const { channel, requests } = await updaterPi({
      exchanges: [granted(TOKEN), granted(NEW_TOKEN)],
      configs: [status(401), status(401), status(401)]
    });
    await expect(channel()).resolves.toBeNull();
    expect(requests()).toHaveLength(5);
  });

  it('asks with the secret when Pocket ID refuses the client, and warns', async () => {
    const { channel, requests, log, warn } = await updaterPi({
      exchanges: [status(401)],
      configs: [onChannel('beta')]
    });
    await expect(channel()).resolves.toBe('beta');
    expect(requests()).toEqual([TOKEN_URL, `config Bearer ${SECRET}`]);
    expect(warn.mock.calls).toEqual([
      [`No token for ${REGISTRY}: Pocket ID answered 401. Asking with the device secret.`]
    ]);
    expect(log).not.toHaveBeenCalled();
  });

  it('asks with the secret when Pocket ID cannot be reached, and only notes it', async () => {
    const { channel, requests, log, warn } = await updaterPi({ exchanges: [offline()], configs: [onChannel('beta')] });
    await expect(channel()).resolves.toBe('beta');
    expect(requests()).toEqual([TOKEN_URL, `config Bearer ${SECRET}`]);
    expect(log.mock.calls).toEqual([
      [`No token for ${REGISTRY}: Pocket ID could not be reached (ENOTFOUND). Asking with the device secret.`]
    ]);
    expect(warn).not.toHaveBeenCalled();
  });

  it('fails offline as before, after one try at each', async () => {
    const { channel, requests } = await updaterPi({ exchanges: [offline()], configs: [offline()] });
    await expect(channel()).rejects.toThrow('fetch failed');
    expect(requests()).toEqual([TOKEN_URL, `config Bearer ${SECRET}`]);
  });

  it('takes any other answer to a token as before: no channel for a 404, a failure for the rest', async () => {
    const unknown = await updaterPi({ exchanges: [granted(TOKEN)], configs: [status(404)] });
    await expect(unknown.channel()).resolves.toBeNull();
    const failing = await updaterPi({ exchanges: [granted(TOKEN)], configs: [status(503)] });
    await expect(failing.channel()).rejects.toThrow('The registry answered 503.');
    expect(failing.requests()).toEqual([TOKEN_URL, `config Bearer ${TOKEN}`]);
    const silent = await updaterPi({ exchanges: [granted(TOKEN)], configs: [Response.json({ type: 'touchscreen' })] });
    await expect(silent.channel()).resolves.toBeNull();
  });

  it('sends the secret to the registry and its Pocket ID alone, and writes neither it nor a token anywhere', async () => {
    const { channel, fetched, log, warn } = await updaterPi({
      exchanges: [granted(TOKEN), status(400)],
      configs: [status(401), onChannel('beta')]
    });
    await expect(channel()).resolves.toBe('beta');
    expect(new Set(fetched.mock.calls.map(([url]) => url))).toEqual(new Set([CONFIG_URL, TOKEN_URL]));
    const lines = [...log.mock.calls, ...warn.mock.calls].flat().join('\n');
    expect(lines).toBe(`No token for ${REGISTRY}: Pocket ID answered 400. Asking with the device secret.`);
    expect(lines).not.toContain(SECRET);
    expect(lines).not.toContain(TOKEN);
  });
});
