// @vitest-environment node
/* eslint-disable unicorn/prefer-event-target -- A child process is an EventEmitter, so the stand-in is one. */
import type { ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { deviceAuth } from './device-auth.ts';
import { TokenError } from './oauth-client.ts';
import type { GetBearerToken } from './oauth-client.ts';
import { fetchSoloistKey, SoloistPlayer, soloistDeviceId, validSoloistRequest } from './soloist.ts';
import type { FetchKey, KeptKeys, KeyResult, SoloistRequest } from './soloist.ts';

const REQUEST: SoloistRequest = { person: 'nikolai', server: 'https://api.countdown.build', secret: 'device-secret' };
const TOKEN = 'first.token.one';
const NEW_TOKEN = 'second.token.two';

/** countdown-server's key route, answering each request with the next status: the key with a 200. */
function keyRoute(...statuses: number[]) {
  const left = [...statuses];
  const fetched = vi.fn<typeof fetch>(() => {
    const status = left.shift() ?? 500;
    return Promise.resolve(status === 200 ? Response.json({ api_key: 'key-n' }) : new Response(null, { status }));
  });
  vi.stubGlobal('fetch', fetched);
  /** What each request came with, in turn. */
  const bearers = () => fetched.mock.calls.map(([, init]) => new Headers(init?.headers).get('Authorization'));
  return { fetched, bearers };
}

/** The screen's tokens, one answer per ask: a token, null for no client, or what asking fails with. */
function tokens(...given: (string | null | Error)[]) {
  const left = [...given];
  return vi.fn<GetBearerToken>(() => {
    const next = left.shift();
    if (next === undefined) return Promise.reject(new Error('No token was expected to be asked for.'));
    return typeof next === 'string' || next === null ? Promise.resolve(next) : Promise.reject(next);
  });
}

/** The key as a caller with these tokens fetches it. */
const fetchKeyWith = (getBearerToken: GetBearerToken) => fetchSoloistKey(REQUEST, deviceAuth({ getBearerToken }));

/** Pocket ID would not have the client: what asking for a token then fails with. */
const refusal = (status: number) =>
  new TokenError('refused', `No token for https://api.countdown.build: Pocket ID answered ${status}.`);

/**
 * Stands in for a running Soloist: it exits when killed (unless `isSlowToStop`, when it waits for a test to end it), or
 * when a test says so.
 */
class FakeChild extends EventEmitter {
  exitCode: number | null = null;
  signalCode: NodeJS.Signals | null = null;
  isSlowToStop = false;
  readonly stdout = new PassThrough();
  readonly signals: string[] = [];
  kill(signal: NodeJS.Signals): boolean {
    this.signals.push(signal);
    if (!this.isSlowToStop) this.end(null, signal);
    return true;
  }
  end(code: number | null, signal: NodeJS.Signals | null = null): void {
    if (this.exitCode !== null || this.signalCode !== null) return;
    if (signal === null) this.exitCode = code ?? 0;
    else this.signalCode = signal;
    this.emit('exit', this.exitCode, this.signalCode);
  }
}

const KEYS: Record<string, KeyResult> = { nikolai: { key: 'key-n' }, ola: { key: 'key-o' } };
const stateDirs: string[] = [];

afterEach(async () => {
  vi.unstubAllGlobals();
  await Promise.all(stateDirs.splice(0).map(folder => rm(folder, { recursive: true, force: true })));
});

async function player(keptKeys?: KeptKeys) {
  const stateDir = await mkdtemp(path.join(tmpdir(), 'soloist-'));
  stateDirs.push(stateDir);
  const children: FakeChild[] = [];
  const runs: string[][] = [];
  const fetchKey = vi.fn<FetchKey>(request => Promise.resolve(KEYS[request.person] ?? { error: 'no-key' }));
  const deviceIds: (string | null)[] = [];
  const soloist = new SoloistPlayer({
    onDeviceId: id => {
      deviceIds.push(id);
    },
    stateDir,
    deviceName: 'The Max Mix 4',
    fetchKey,
    ...(keptKeys && { keptKeys }),
    restartMs: 5,
    log: () => {
      // Quiet in tests.
    },
    spawn: args => {
      runs.push(args);
      const child = new FakeChild();
      children.push(child);
      return child as unknown as ChildProcess;
    }
  });
  return { soloist, children, runs, fetchKey, stateDir, deviceIds };
}

const argument = (args: string[] | undefined, flag: string) => args?.[args.indexOf(flag) + 1];

describe('validSoloistRequest', () => {
  it('takes a Spotify ID, an https server and a secret', () => {
    expect(validSoloistRequest({ ...REQUEST, server: 'https://api.countdown.build/some/path' })).toEqual(REQUEST);
    const run = { ...REQUEST, server: 'https://api.countdown.run' };
    expect(validSoloistRequest(run)).toEqual(run);
  });

  it('takes only a countdown-server it knows, since the device secret goes there', () => {
    for (const server of ['https://evil.example', 'https://countdown.run', 'https://api.countdown.run:8443']) {
      expect(validSoloistRequest({ ...REQUEST, server })).toBeNull();
    }
    const allowed = new Set(['https://api.example']);
    expect(validSoloistRequest({ ...REQUEST, server: 'https://api.example/x' }, allowed)?.server).toBe(
      'https://api.example'
    );
    expect(validSoloistRequest(REQUEST, allowed)).toBeNull();
  });

  it('refuses anything else', () => {
    for (const person of ['', '../x', '.hidden', 'a/b', 'with space', 'x'.repeat(129), 7]) {
      expect(validSoloistRequest({ ...REQUEST, person })).toBeNull();
    }
    // eslint-disable-next-line sonarjs/no-clear-text-protocols, unicorn/prefer-https -- plain http is what it refuses
    expect(validSoloistRequest({ ...REQUEST, server: 'http://api.countdown.build' })).toBeNull();
    expect(validSoloistRequest({ ...REQUEST, server: 'not a url' })).toBeNull();
    expect(validSoloistRequest({ ...REQUEST, secret: 'has space' })).toBeNull();
    expect(validSoloistRequest(null)).toBeNull();
  });
});

describe('SoloistPlayer', () => {
  it("runs Soloist with the person's key and their own data folder", async () => {
    const { soloist, runs, fetchKey, stateDir } = await player();
    expect(await soloist.play(REQUEST)).toBe('playing');
    expect(fetchKey).toHaveBeenCalledWith(REQUEST);
    expect(argument(runs[0], '--api-key')).toBe('key-n');
    expect(argument(runs[0], '--ws')).toBe('127.0.0.1:7342');
    expect(argument(runs[0], '--device-name')).toBe('The Max Mix 4');
    const dataDir = argument(runs[0], '--data-dir') ?? '';
    expect(dataDir).toBe(path.join(stateDir, 'people', 'nikolai'));
    expect((await stat(dataDir)).mode & 0o777).toBe(0o700);
  });

  it('changes nothing when asked for the same person again', async () => {
    const { soloist, runs } = await player();
    await soloist.play(REQUEST);
    expect(await soloist.play({ ...REQUEST })).toBe('playing');
    expect(runs).toHaveLength(1);
  });

  it('stops one person’s Soloist before starting the next one’s', async () => {
    const { soloist, runs, children, stateDir } = await player();
    await soloist.play(REQUEST);
    await soloist.play({ ...REQUEST, person: 'ola' });
    expect(children[0]?.signals).toEqual(['SIGTERM']);
    expect(argument(runs[1], '--api-key')).toBe('key-o');
    expect(argument(runs[1], '--data-dir')).toBe(path.join(stateDir, 'people', 'ola'));
  });

  it('runs one Soloist at a time, for the person asked for last, however the asks overlap', async () => {
    const { soloist, runs, children } = await player();
    await soloist.play(REQUEST);
    const [first] = children;
    if (first) first.isSlowToStop = true;
    const ola = soloist.play({ ...REQUEST, person: 'ola' });
    const nikolaiAgain = soloist.play({ ...REQUEST, secret: 'new-secret' });
    await new Promise(resolve => setTimeout(resolve, 20));
    // Nothing starts while the first one is still stopping: it holds Soloist's port.
    expect(runs).toHaveLength(1);
    first?.end(null, 'SIGTERM');
    await Promise.all([ola, nikolaiAgain]);
    expect(runs).toHaveLength(2);
    expect(argument(runs[1], '--api-key')).toBe('key-n');
    expect(children.filter(child => child.exitCode === null && child.signalCode === null)).toHaveLength(1);
    expect(soloist.state).toBe('playing');
  });

  it('does not wait for a Soloist that could not be started to exit', async () => {
    const { soloist, children, runs } = await player();
    await soloist.play(REQUEST);
    const [first] = children;
    if (first) first.isSlowToStop = true;
    const ola = soloist.play({ ...REQUEST, person: 'ola' });
    // A process that could not be started (or killed) says so with an error, and never exits.
    first?.emit('error', new Error('spawn ENOENT'));
    await ola;
    expect(argument(runs[1], '--api-key')).toBe('key-o');
  });

  it('stops a Soloist asked for while another was stopping, so none is left behind', async () => {
    const { soloist, children } = await player();
    await soloist.play(REQUEST);
    const [first] = children;
    if (first) first.isSlowToStop = true;
    const ola = soloist.play({ ...REQUEST, person: 'ola' });
    const stopped = soloist.stop();
    first?.end(null, 'SIGTERM');
    await Promise.all([ola, stopped]);
    expect(children.filter(child => child.exitCode === null && child.signalCode === null)).toEqual([]);
    expect(soloist.state).toBe('stopped');
  });

  it('fails, and tries again later, when the data folder cannot be made', async () => {
    const { soloist, runs, stateDir } = await player();
    await writeFile(path.join(stateDir, 'people'), 'in the way');
    expect(await soloist.play(REQUEST)).toBe('failed');
    expect(soloist.state).toBe('failed');
    await rm(path.join(stateDir, 'people'));
    await vi.waitFor(() => {
      expect(runs).toHaveLength(1);
    });
    expect(soloist.state).toBe('playing');
    await soloist.stop();
  });

  it('starts nothing for someone with no key', async () => {
    const { soloist, runs } = await player();
    expect(await soloist.play({ ...REQUEST, person: 'nobody' })).toBe('no-key');
    expect(runs).toEqual([]);
  });

  it('keeps each key it was given, and plays with the kept one when the server has none', async () => {
    const remember = vi.fn<KeptKeys['remember']>(() => Promise.resolve());
    const { soloist, runs } = await player({ remember, recall: () => Promise.resolve('kept-key') });
    expect(await soloist.play(REQUEST)).toBe('playing');
    expect(remember).toHaveBeenCalledExactlyOnceWith('key-n');
    expect(await soloist.play({ ...REQUEST, person: 'nobody' })).toBe('playing');
    expect(argument(runs[1], '--api-key')).toBe('kept-key');
    expect(soloist.person).toBe('nobody');
  });

  it('still says no-key when none is kept, or the kept one cannot be read', async () => {
    const none = await player({ remember: () => Promise.resolve(), recall: () => Promise.resolve(null) });
    expect(await none.soloist.play({ ...REQUEST, person: 'nobody' })).toBe('no-key');
    const broken = await player({
      remember: () => Promise.resolve(),
      recall: () => Promise.reject(new Error('no disk'))
    });
    expect(await broken.soloist.play({ ...REQUEST, person: 'nobody' })).toBe('no-key');
  });

  it('starts Soloist again, with a fresh key, when it stops by itself', async () => {
    const { soloist, runs, children, fetchKey } = await player();
    await soloist.play(REQUEST);
    children[0]?.end(1);
    expect(soloist.state).toBe('failed');
    await vi.waitFor(() => {
      expect(runs).toHaveLength(2);
    });
    expect(fetchKey).toHaveBeenCalledTimes(2);
    expect(soloist.state).toBe('playing');
  });

  it('waits for a new build when this one has expired', async () => {
    const { soloist, runs, children } = await player();
    await soloist.play(REQUEST);
    children[0]?.end(10);
    expect(soloist.state).toBe('expired');
    await new Promise(resolve => setTimeout(resolve, 30));
    expect(runs).toHaveLength(1);
    await soloist.stop();
  });

  it('stops', async () => {
    const { soloist, children, runs } = await player();
    await soloist.play(REQUEST);
    await soloist.stop();
    expect(children[0]?.signals).toEqual(['SIGTERM']);
    expect(soloist.state).toBe('stopped');
    await new Promise(resolve => setTimeout(resolve, 30));
    expect(runs).toHaveLength(1);
  });

  it("forgets a person's Spotify session once Soloist has stopped, and keeps the others'", async () => {
    const { soloist, children, stateDir } = await player();
    const folder = (person: string) => path.join(stateDir, 'people', person);
    await soloist.play({ ...REQUEST, person: 'ola' });
    await soloist.play(REQUEST);
    await writeFile(path.join(folder('nikolai'), 'session'), 'x');
    const child = children[1];
    if (!child) throw new Error('Soloist was not started');
    child.isSlowToStop = true;
    const forgotten = soloist.forget('nikolai');
    await vi.waitFor(() => {
      expect(child.signals).toEqual(['SIGTERM']);
    });
    // A Soloist still running could write its session back.
    expect((await stat(folder('nikolai'))).isDirectory()).toBe(true);
    child.end(0);
    await forgotten;
    await expect(stat(folder('nikolai'))).rejects.toThrow('ENOENT');
    expect((await stat(folder('ola'))).isDirectory()).toBe(true);
    expect(soloist.state).toBe('stopped');
  });

  it('plays on for someone else while it forgets a person', async () => {
    const { soloist, children, stateDir } = await player();
    await soloist.play(REQUEST);
    await soloist.play({ ...REQUEST, person: 'ola' });
    await soloist.forget('nikolai');
    await expect(stat(path.join(stateDir, 'people', 'nikolai'))).rejects.toThrow('ENOENT');
    expect(children[1]?.signals).toEqual([]);
    expect(soloist.state).toBe('playing');
  });

  it('forgets a person who never had a session', async () => {
    const { soloist } = await player();
    await expect(soloist.forget('nikolai')).resolves.toBeUndefined();
  });
});

describe("Soloist's device id", () => {
  it('is read from the line Soloist prints once it is ready, and from no other', () => {
    expect(soloistDeviceId('ready, device_name=Motha.Board device_id=568d069d-0a1b')).toBe('568d069d-0a1b');
    expect(soloistDeviceId('INFO ready, device_name=The Max Mix 4 device_id=abc123')).toBe('abc123');
    expect(soloistDeviceId('connecting, device_id=abc123')).toBeNull();
    expect(soloistDeviceId('ready, device_name=x')).toBeNull();
    expect(soloistDeviceId('ready, device_id=bad;id')).toBe('bad');
  });

  it('is passed on as Soloist prints it, even across chunks, and forgotten when it stops', async () => {
    // eslint-disable-next-line unicorn/consistent-boolean-name -- a spy on stdout.write, not a boolean
    const journal = vi.spyOn(process.stdout, 'write').mockReturnValue(true);
    try {
      const { soloist, children, deviceIds } = await player();
      await soloist.play(REQUEST);
      const child = children[0];
      child?.stdout.write('starting\nready, device_name=The Max Mix 4 dev');
      child?.stdout.write('ice_id=568d069d\n');
      await vi.waitFor(() => {
        expect(deviceIds).toEqual([null, '568d069d']);
      });
      // Soloist's lines still reach the journal.
      expect(journal).toHaveBeenCalledWith('starting\nready, device_name=The Max Mix 4 dev');
      await soloist.stop();
      expect(deviceIds.at(-1)).toBeNull();
    } finally {
      journal.mockRestore();
    }
  });
});

describe('fetchSoloistKey', () => {
  it("asks countdown-server for the person's key with the device secret", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(() => Promise.resolve(Response.json({ api_key: 'key-n' })));
    vi.stubGlobal('fetch', fetch);
    expect(await fetchSoloistKey(REQUEST)).toEqual({ key: 'key-n' });
    const [url = '', init] = fetch.mock.calls[0] ?? [];
    expect(new Request(url).url).toBe('https://api.countdown.build/api/devices/soloist/key');
    expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer device-secret');
  });

  it('says why there is no key', async () => {
    const answers: [number, KeyResult][] = [
      [404, { error: 'no-key' }],
      [409, { error: 'not-paired' }],
      [401, { error: 'unknown-device' }],
      [500, { error: 'failed' }]
    ];
    for (const [status, result] of answers) {
      vi.stubGlobal('fetch', () => Promise.resolve(new Response(null, { status })));
      // Each answer is checked on its own.
      // eslint-disable-next-line no-await-in-loop
      expect(await fetchSoloistKey(REQUEST)).toEqual(result);
    }
    vi.stubGlobal('fetch', () => Promise.reject(new TypeError('offline')));
    expect(await fetchSoloistKey(REQUEST)).toEqual({ error: 'failed' });
  });

  it("asks with the screen's token for that server once it has a client there, and sends the secret nowhere", async () => {
    const { fetched, bearers } = keyRoute(200);
    const getBearerToken = tokens(TOKEN);
    expect(await fetchKeyWith(getBearerToken)).toEqual({ key: 'key-n' });
    expect(getBearerToken).toHaveBeenCalledExactlyOnceWith('https://api.countdown.build');
    const [url = '', init] = fetched.mock.calls[0] ?? [];
    expect(new Request(url).url).toBe('https://api.countdown.build/api/devices/soloist/key');
    expect(init?.redirect).toBe('error');
    expect(bearers()).toEqual([`Bearer ${TOKEN}`]);
  });

  it('asks with the secret while the screen has no client there', async () => {
    const { bearers } = keyRoute(200);
    expect(await fetchKeyWith(tokens(null))).toEqual({ key: 'key-n' });
    expect(bearers()).toEqual(['Bearer device-secret']);
  });

  it('asks once more with a new token after a 401, and then with the secret', async () => {
    const retried = keyRoute(401, 200);
    const getBearerToken = tokens(TOKEN, NEW_TOKEN);
    expect(await fetchKeyWith(getBearerToken)).toEqual({ key: 'key-n' });
    expect(retried.bearers()).toEqual([`Bearer ${TOKEN}`, `Bearer ${NEW_TOKEN}`]);
    expect(getBearerToken).toHaveBeenLastCalledWith('https://api.countdown.build', { forceRefresh: true });

    const untaken = keyRoute(401, 401, 200);
    expect(await fetchKeyWith(tokens(TOKEN, NEW_TOKEN))).toEqual({ key: 'key-n' });
    expect(untaken.bearers()).toEqual([`Bearer ${TOKEN}`, `Bearer ${NEW_TOKEN}`, 'Bearer device-secret']);
  });

  it('takes the device as unknown only once the secret got a 401 too', async () => {
    const { bearers } = keyRoute(401, 401, 401);
    const getBearerToken = tokens(TOKEN, NEW_TOKEN);
    expect(await fetchKeyWith(getBearerToken)).toEqual({ error: 'unknown-device' });
    expect(bearers()).toHaveLength(3);
    expect(getBearerToken).toHaveBeenCalledTimes(2);
  });

  it('says why there is no key for a token as for the secret', async () => {
    const answers: [number, KeyResult][] = [
      [404, { error: 'no-key' }],
      [409, { error: 'not-paired' }],
      [500, { error: 'failed' }]
    ];
    for (const [status, result] of answers) {
      const { bearers } = keyRoute(status);
      // Each answer is checked on its own.
      // eslint-disable-next-line no-await-in-loop
      expect(await fetchKeyWith(tokens(TOKEN))).toEqual(result);
      expect(bearers()).toEqual([`Bearer ${TOKEN}`]);
    }
  });
});

/** A player that fetches the key itself, with `getBearerToken`, and what it wrote to the journal. */
async function tokenPlayer(getBearerToken?: GetBearerToken) {
  const stateDir = await mkdtemp(path.join(tmpdir(), 'soloist-'));
  stateDirs.push(stateDir);
  const runs: string[][] = [];
  const lines: string[] = [];
  const warnings: string[] = [];
  const soloist = new SoloistPlayer({
    stateDir,
    deviceName: 'The Max Mix 4',
    getBearerToken,
    restartMs: 60_000,
    log: line => {
      lines.push(line);
    },
    warn: line => {
      warnings.push(line);
    },
    spawn: args => {
      runs.push(args);
      return new FakeChild() as unknown as ChildProcess;
    }
  });
  return { soloist, runs, lines, warnings };
}

describe("SoloistPlayer with the screen's tokens", () => {
  it('fetches the key with a token, and with a new one when the server answers 401 to it', async () => {
    const { bearers } = keyRoute(200, 401, 200);
    const getBearerToken = tokens(TOKEN, TOKEN, NEW_TOKEN);
    const { soloist, runs, warnings } = await tokenPlayer(getBearerToken);
    expect(await soloist.play(REQUEST)).toBe('playing');
    expect(await soloist.play({ ...REQUEST, person: 'ola' })).toBe('playing');
    expect(runs.map(args => argument(args, '--api-key'))).toEqual(['key-n', 'key-n']);
    expect(bearers()).toEqual([`Bearer ${TOKEN}`, `Bearer ${TOKEN}`, `Bearer ${NEW_TOKEN}`]);
    expect(warnings).toEqual([]);
    await soloist.stop();
  });

  it('fetches the key with the secret when it is given no tokens, as before', async () => {
    const { bearers } = keyRoute(200);
    const { soloist, runs } = await tokenPlayer();
    expect(await soloist.play(REQUEST)).toBe('playing');
    expect(argument(runs[0], '--api-key')).toBe('key-n');
    expect(bearers()).toEqual(['Bearer device-secret']);
    await soloist.stop();
  });

  it('plays with the secret when Pocket ID refuses the client, and says so once', async () => {
    const { bearers } = keyRoute(200, 200);
    const { soloist, warnings } = await tokenPlayer(tokens(refusal(401), refusal(401)));
    expect(await soloist.play(REQUEST)).toBe('playing');
    expect(await soloist.play({ ...REQUEST, person: 'ola' })).toBe('playing');
    expect(bearers()).toEqual(['Bearer device-secret', 'Bearer device-secret']);
    expect(warnings).toEqual([
      'Soloist: No token for https://api.countdown.build: Pocket ID answered 401. Asking with the device secret.'
    ]);
    await soloist.stop();
  });

  it('plays with the secret when the server takes no token of the client, and says so', async () => {
    const { bearers } = keyRoute(401, 401, 200);
    const { soloist, warnings } = await tokenPlayer(tokens(TOKEN, NEW_TOKEN));
    expect(await soloist.play(REQUEST)).toBe('playing');
    expect(bearers()).toEqual([`Bearer ${TOKEN}`, `Bearer ${NEW_TOKEN}`, 'Bearer device-secret']);
    expect(warnings).toEqual([
      'Soloist: https://api.countdown.build answered 401 to a token and to a new one. Asking with the device secret.'
    ]);
    await soloist.stop();
  });

  it('plays with the secret, and adds no line of its own, when Pocket ID cannot be reached', async () => {
    const { bearers } = keyRoute(200);
    const offline = new TokenError(
      'unreachable',
      'No token for https://api.countdown.build: Pocket ID could not be reached (ENOTFOUND).'
    );
    const { soloist, warnings } = await tokenPlayer(tokens(offline));
    expect(await soloist.play(REQUEST)).toBe('playing');
    expect(bearers()).toEqual(['Bearer device-secret']);
    expect(warnings).toEqual([]);
    await soloist.stop();
  });

  it('plays with the secret, and says so, when asking for a token fails some other way', async () => {
    const { bearers } = keyRoute(200);
    const { soloist, warnings } = await tokenPlayer(tokens(new Error(`boom ${TOKEN}`)));
    expect(await soloist.play(REQUEST)).toBe('playing');
    expect(bearers()).toEqual(['Bearer device-secret']);
    expect(warnings).toEqual([
      'Soloist: No token for https://api.countdown.build: asking for one failed. Asking with the device secret.'
    ]);
    await soloist.stop();
  });

  it('never logs a token or the secret', async () => {
    keyRoute(401, 401, 401, 200);
    const { soloist, lines, warnings } = await tokenPlayer(tokens(TOKEN, NEW_TOKEN, refusal(400)));
    expect(await soloist.play(REQUEST)).toBe('unknown-device');
    expect(await soloist.play({ ...REQUEST, person: 'ola' })).toBe('playing');
    await soloist.stop();
    expect(warnings).toHaveLength(2);
    const everything = [...lines, ...warnings].join('\n');
    for (const hidden of [TOKEN, NEW_TOKEN, REQUEST.secret, 'key-n']) expect(everything).not.toContain(hidden);
  });
});
