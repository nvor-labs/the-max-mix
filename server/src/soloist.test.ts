// @vitest-environment node
/* eslint-disable unicorn/prefer-event-target -- A child process is an EventEmitter, so the stand-in is one. */
import type { ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fetchSoloistKey, SoloistPlayer, soloistDeviceId, validSoloistRequest } from './soloist.ts';
import type { FetchKey, KeyResult, SoloistRequest } from './soloist.ts';

const REQUEST: SoloistRequest = { person: 'nikolai', server: 'https://api.countdown.build', secret: 'device-secret' };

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

async function player() {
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
});

describe("Soloist's device id", () => {
  it('is read from the line Soloist prints once it is ready, and from no other', () => {
    expect(soloistDeviceId('ready, device_name=Empire State of Mix device_id=568d069d-0a1b')).toBe('568d069d-0a1b');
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
});
