// @vitest-environment node
import { mkdtemp, readdir, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { join, keyFile, requestKey, setSsh, tailscaleUp } from './kiosk-tailscale-join.ts';
import type { JoinIO, KeyAnswer } from './kiosk-tailscale-join.ts';
import type { Run } from './run-command.ts';

// Made up for the tests: no tailnet takes it.
const KEY = 'tskey-auth-kTestOnly11CNTRL-madeUpForTheUnitTests';
const SECRET = 'ab'.repeat(32);
const IDENTITY = { deviceId: 'a1b2c3', secret: SECRET };

const folders: string[] = [];
afterEach(async () => {
  await Promise.all(folders.splice(0).map(folder => rm(folder, { recursive: true, force: true })));
});

async function temporaryFolder(): Promise<string> {
  const folder = await mkdtemp(path.join(tmpdir(), 'tailscale-join-'));
  folders.push(folder);
  return folder;
}

/**
 * A Pi whose Tailscale goes through `states`, one per read (the last one stays), with the real key file in a
 * temporary folder. `up` sees the file as `tailscale up` would.
 */
async function pi({
  states,
  identity = IDENTITY,
  answer = { key: KEY },
  up = () => Promise.resolve(0),
  setSshCode = 0
}: {
  states: (string | null)[];
  identity?: typeof IDENTITY | null;
  answer?: KeyAnswer;
  up?: (file: string) => Promise<number>;
  setSshCode?: number;
}) {
  const folder = path.join(await temporaryFolder(), 'run');
  const lines: string[] = [];
  const asked: string[] = [];
  const ups: { file: string; content: string; mode: number; folderMode: number }[] = [];
  let reads = 0;
  let sshSets = 0;
  const io: JoinIO = {
    identity: () => Promise.resolve(identity),
    state: () => {
      const state = states[Math.min(reads, states.length - 1)] ?? null;
      reads += 1;
      return Promise.resolve(state);
    },
    requestKey: secret => {
      asked.push(secret);
      return Promise.resolve(answer);
    },
    keyFile: keyFile(folder),
    up: async file => {
      ups.push({
        file,
        content: await readFile(file, 'utf8'),
        mode: (await stat(file)).mode & 0o777,
        folderMode: (await stat(folder)).mode & 0o777
      });
      return up(file);
    },
    setSsh: () => {
      sshSets += 1;
      return Promise.resolve(setSshCode);
    },
    sleep: () => Promise.resolve(),
    log: line => {
      lines.push(line);
    },
    warn: line => {
      lines.push(line);
    }
  };
  const left = async () => {
    try {
      return await readdir(folder);
    } catch {
      return [];
    }
  };
  return { io, lines, asked, ups, left, reads: () => reads, sshSets: () => sshSets };
}

describe('join', () => {
  it('does nothing before the Pi is paired', async () => {
    const { io, asked, ups, reads, lines } = await pi({ states: ['NeedsLogin'], identity: null });
    await expect(join(io)).resolves.toBe(0);
    expect(reads()).toBe(0);
    expect(asked).toEqual([]);
    expect(ups).toEqual([]);
    expect(lines).toEqual(['Not paired yet: no identity to ask for a Tailscale key with.']);
  });

  it.each([['Running'], ['NeedsMachineAuth'], ['Stopped'], [null]])(
    'leaves Tailscale alone when it is %s',
    async state => {
      const { io, asked, ups } = await pi({ states: [state] });
      await expect(join(io)).resolves.toBe(0);
      expect(asked).toEqual([]);
      expect(ups).toEqual([]);
    }
  );

  it.each([['Running'], ['NeedsMachineAuth']])('sets Tailscale SSH on a node that is %s already', async state => {
    const { io, sshSets, lines } = await pi({ states: ['Starting', state] });
    await expect(join(io)).resolves.toBe(0);
    expect(sshSets()).toBe(1);
    expect(lines).toEqual([`Tailscale is ${state}: nothing to join.`]);
  });

  it('says so when Tailscale SSH could not be set, which the next connection tries again', async () => {
    const { io, lines } = await pi({ states: ['Running'], setSshCode: 1 });
    await expect(join(io)).resolves.toBe(0);
    expect(lines).toEqual([
      'Tailscale is Running: nothing to join.',
      'Could not set Tailscale SSH: tailscale set ended with 1.'
    ]);
  });

  it.each([['Stopped'], ['NeedsLogin'], [null]])('leaves Tailscale SSH alone on a node that is %s', async state => {
    const { io, sshSets } = await pi({ states: [state], answer: { status: 503 } });
    await expect(join(io)).resolves.toBe(0);
    expect(sshSets()).toBe(0);
  });

  it.each([['Starting'], ['NoState']])(
    'waits for a tailscaled that says %s, and leaves one that stays so',
    async state => {
      const settled = await pi({ states: [state, state, 'Running'] });
      await expect(join(settled.io)).resolves.toBe(0);
      expect(settled.reads()).toBe(3);
      expect(settled.asked).toEqual([]);

      const stuck = await pi({ states: [state] });
      await expect(join(stuck.io)).resolves.toBe(0);
      expect(stuck.reads()).toBe(10);
      expect(stuck.asked).toEqual([]);
      expect(stuck.ups).toEqual([]);
    }
  );

  it('joins a logged-out node with a key only root can read, and removes the key', async () => {
    const { io, asked, ups, left, lines } = await pi({ states: ['Starting', 'NeedsLogin', 'Running'] });
    await expect(join(io)).resolves.toBe(0);
    expect(asked).toEqual([SECRET]);
    expect(ups).toHaveLength(1);
    expect(ups[0]).toMatchObject({ content: `${KEY}\n`, mode: 0o600, folderMode: 0o700 });
    await expect(left()).resolves.toEqual([]);
    expect(lines).toEqual(['Joined the tailnet.']);
  });

  it('takes a timeout while the node waits for approval as joined', async () => {
    const { io, left, lines } = await pi({ states: ['NeedsLogin', 'NeedsMachineAuth'], up: () => Promise.resolve(1) });
    await expect(join(io)).resolves.toBe(0);
    await expect(left()).resolves.toEqual([]);
    expect(lines).toEqual(['Joined the tailnet: waiting for approval in the admin console.']);
  });

  it('fails when tailscale up did not join, with the key removed and out of every line', async () => {
    const failed = await pi({ states: ['NeedsLogin'], up: () => Promise.resolve(1) });
    await expect(join(failed.io)).resolves.toBe(1);
    await expect(failed.left()).resolves.toEqual([]);
    expect(failed.lines).toEqual(['Could not join the tailnet: tailscale up ended with 1, Tailscale is NeedsLogin.']);

    const thrown = await pi({
      states: ['NeedsLogin', null],
      up: () => Promise.reject(new Error(`invalid key ${KEY}`))
    });
    await expect(join(thrown.io)).resolves.toBe(1);
    await expect(thrown.left()).resolves.toEqual([]);
    expect(thrown.lines).toEqual([
      'Could not join the tailnet: tailscale up ended with 1, Tailscale is not answering.'
    ]);
  });

  it.each<[KeyAnswer, string]>([
    [{ status: 401 }, 'No Tailscale key now: the registry answered 401.'],
    [{ status: 404 }, 'No Tailscale key now: the registry answered 404.'],
    [{ status: 409 }, 'No Tailscale key now: the registry answered 409.'],
    [{ status: 429 }, 'No Tailscale key now: the registry answered 429.'],
    [{ status: 502 }, 'No Tailscale key now: the registry answered 502.'],
    [{ status: 503 }, 'No Tailscale key now: the registry answered 503.'],
    [{ error: 'no-key' }, 'No Tailscale key now: the registry answered without a key.'],
    [{ error: 'unreachable' }, 'No Tailscale key now: the registry could not be reached.']
  ])('exits quietly with one line when there is no key: %j', async (answer, line) => {
    const { io, ups, lines, left } = await pi({ states: ['NeedsLogin'], answer });
    await expect(join(io)).resolves.toBe(0);
    expect(ups).toEqual([]);
    await expect(left()).resolves.toEqual([]);
    expect(lines).toEqual([line]);
  });

  it('never logs the key or the secret', async () => {
    const runs = await Promise.all([
      pi({ states: ['NeedsLogin', 'Running'] }),
      pi({ states: ['NeedsLogin', 'NeedsMachineAuth'], up: () => Promise.resolve(124) }),
      pi({ states: ['NeedsLogin'], up: () => Promise.resolve(1) }),
      pi({ states: ['NeedsLogin'], up: () => Promise.reject(new Error(KEY)) }),
      pi({ states: ['NeedsLogin'], answer: { status: 503 } })
    ]);
    await Promise.all(runs.map(run => join(run.io)));
    const lines = runs.flatMap(run => run.lines);
    expect(lines).toHaveLength(runs.length);
    expect(lines.join('\n')).not.toContain('tskey');
    expect(lines.join('\n')).not.toContain(SECRET);
  });
});

describe('requestKey', () => {
  it('asks the production registry with the secret, following no redirect', async () => {
    const request = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ key: KEY, expires_in: 600 }));
    await expect(requestKey(SECRET, request)).resolves.toEqual({ key: KEY });
    expect(request).toHaveBeenCalledExactlyOnceWith('https://api.countdown.run/api/devices/tailscale/key', {
      method: 'POST',
      headers: { Authorization: `Bearer ${SECRET}` },
      redirect: 'error',
      signal: expect.any(AbortSignal) as AbortSignal
    });
  });

  it.each([[401], [404], [409], [429], [502], [503], [201], [204]])('gives the status of a %i', async status => {
    const body = status === 204 ? null : JSON.stringify({ key: KEY, error: 'nope' });
    const request = vi.fn<typeof fetch>().mockResolvedValue(new Response(body, { status }));
    await expect(requestKey(SECRET, request)).resolves.toEqual({ status });
  });

  it.each([[{}], [{ key: '' }], [{ key: 7 }], [null], [{ expires_in: 600 }]])(
    'takes only a key that is a string with something in it, not %j',
    async body => {
      const request = vi.fn<typeof fetch>().mockResolvedValue(Response.json(body));
      await expect(requestKey(SECRET, request)).resolves.toEqual({ error: 'no-key' });
    }
  );

  it('says only that the registry could not be reached, whatever went wrong', async () => {
    const offline = vi.fn<typeof fetch>().mockRejectedValue(new TypeError(`fetch failed with ${SECRET}`));
    await expect(requestKey(SECRET, offline)).resolves.toEqual({ error: 'unreachable' });
    const notJson = vi.fn<typeof fetch>().mockResolvedValue(new Response(`<html>${KEY}</html>`));
    await expect(requestKey(SECRET, notJson)).resolves.toEqual({ error: 'unreachable' });
  });
});

/** Records what is run, and has it fail with the key in its output. */
function recorder() {
  const calls: { argv: string[]; stdin: string | undefined; timeoutMs: number | undefined }[] = [];
  const run: Run = (argv, stdin, timeoutMs) => {
    calls.push({ argv, stdin, timeoutMs });
    return Promise.resolve({ code: 1, stdout: '', stderr: `backend error: invalid key ${KEY}` });
  };
  return { calls, run };
}

describe('tailscaleUp', () => {
  // Always one of the two: `tailscale up` refuses to run on a Pi with Tailscale SSH on when it isn't mentioned.
  it.each([
    [true, '--ssh=true'],
    [false, '--ssh=false']
  ])("gives tailscale the key's file, never the key, and whether SSH is on: %s", async (isSshOn, flag) => {
    const { calls, run } = recorder();
    await expect(tailscaleUp('/run/kiosk-tailscale-join/auth-key', isSshOn, run)).resolves.toBe(1);
    expect(calls).toEqual([
      {
        argv: ['/usr/bin/tailscale', 'up', '--auth-key=file:/run/kiosk-tailscale-join/auth-key', flag, '--timeout=30s'],
        stdin: '',
        timeoutMs: 45_000
      }
    ]);
  });
});

describe('setSsh', () => {
  it.each([
    [true, '--ssh=true'],
    [false, '--ssh=false']
  ])('sets only SSH: %s', async (isSshOn, flag) => {
    const { calls, run } = recorder();
    await expect(setSsh(isSshOn, run)).resolves.toBe(1);
    expect(calls.map(call => call.argv)).toEqual([['/usr/bin/tailscale', 'set', flag]]);
  });
});

describe('keyFile', () => {
  it('replaces a file left behind, and removing twice is fine', async () => {
    const file = keyFile(await temporaryFolder());
    await file.write('old');
    const written = await file.write(KEY);
    await expect(readFile(written, 'utf8')).resolves.toBe(`${KEY}\n`);
    expect((await stat(written)).mode & 0o777).toBe(0o600);
    await file.remove();
    await file.remove();
    await expect(readFile(written, 'utf8')).rejects.toThrow('ENOENT');
  });
});
