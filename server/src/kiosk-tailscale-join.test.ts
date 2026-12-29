// @vitest-environment node
import { mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { deviceAuthFromFile } from './device-auth.ts';
import { join, keyFile, requestKey, tailscaleUp } from './kiosk-tailscale-join.ts';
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
  up = () => Promise.resolve(0)
}: {
  states: (string | null)[];
  identity?: typeof IDENTITY | null;
  answer?: KeyAnswer;
  up?: (file: string) => Promise<number>;
}) {
  const folder = path.join(await temporaryFolder(), 'run');
  const lines: string[] = [];
  const asked: string[] = [];
  const ups: { file: string; content: string; mode: number; folderMode: number }[] = [];
  let reads = 0;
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
  return { io, lines, asked, ups, left, reads: () => reads };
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

describe("requestKey with the Pi's production client", () => {
  const KEY_URL = 'https://api.countdown.run/api/devices/tailscale/key';
  const TOKEN_URL = 'https://id.countdown.run/api/oidc/token';
  const TOKEN = 'first.token.one';
  const NEW_TOKEN = 'second.token.two';
  const CLIENT = { ...IDENTITY, deviceId: 'a1b2c3d4e5f6', clientId: 'screen-a1b2c3d4e5f6' };

  /** What the registry or Pocket ID answers a request with, or what the request fails with. */
  type Answer = Response | Error;
  const granted = (accessToken: string) =>
    Response.json({ access_token: accessToken, token_type: 'Bearer', expires_in: 3600 });
  const keyed = () => Response.json({ key: KEY, expires_in: 600 });
  const status = (code: number) => Response.json({ error: `nope ${KEY}` }, { status: code });
  const offline = () =>
    new TypeError('fetch failed', { cause: Object.assign(new Error('offline'), { code: 'ENOTFOUND' }) });

  /**
   * The helper on a Pi whose kiosk-server keeps the production client (unless `hasClient` is false), on a network where
   * Pocket ID gives `exchanges` and the registry `keys`, each one after the other.
   */
  async function helper({
    hasClient = true,
    exchanges = [],
    keys = []
  }: {
    hasClient?: boolean;
    exchanges?: Answer[];
    keys?: Answer[];
  }) {
    const clientFile = path.join(await temporaryFolder(), 'oauth-client.json');
    // The dev server's client, which a Pi on beta keeps too, is none of this helper's.
    const dev = { deviceId: 'f5e4d3c2b1a0', clientId: 'screen-f5e4d3c2b1a0', secret: 'cd'.repeat(32) };
    const clients = { 'https://api.countdown.build': dev, 'https://api.countdown.run': CLIENT };
    if (hasClient) await writeFile(clientFile, JSON.stringify({ clients }));
    const left = new Map([
      [TOKEN_URL, [...exchanges]],
      [KEY_URL, [...keys]]
    ]);
    const request = vi.fn<typeof fetch>(input => {
      const url = typeof input === 'string' ? input : '';
      const next = left.get(url)?.shift();
      if (next === undefined) return Promise.reject(new Error(`No request to ${url} was expected.`));
      return next instanceof Response ? Promise.resolve(next) : Promise.reject(next);
    });
    const lines: string[] = [];
    const warnings: string[] = [];
    const sendAsDevice = deviceAuthFromFile({
      clientFile,
      request,
      log: line => {
        lines.push(line);
      },
      warn: line => {
        warnings.push(line);
      }
    });
    /** Where each request went, with what the registry's came with. */
    const requests = () =>
      request.mock.calls.map(([url, init]) =>
        url === KEY_URL ? `key ${new Headers(init?.headers).get('Authorization')}` : url
      );
    /** The form the first request sent, which is the exchange when there is a client. */
    const form = () => {
      const body = request.mock.calls[0]?.[1]?.body;
      return Object.fromEntries(new URLSearchParams(typeof body === 'string' ? body : ''));
    };
    return { ask: () => requestKey(SECRET, request, sendAsDevice), request, requests, form, lines, warnings };
  }

  it("exchanges the client at production's Pocket ID and asks for the key with the token", async () => {
    const { ask, request, requests, form, lines, warnings } = await helper({
      exchanges: [granted(TOKEN)],
      keys: [keyed()]
    });
    await expect(ask()).resolves.toEqual({ key: KEY });
    expect(requests()).toEqual([TOKEN_URL, `key Bearer ${TOKEN}`]);
    expect(form()).toEqual({
      grant_type: 'client_credentials',
      client_id: CLIENT.clientId,
      client_secret: SECRET,
      resource: 'https://api.countdown.run'
    });
    expect(request.mock.calls[1]?.[1]).toMatchObject({ method: 'POST', redirect: 'error' });
    expect([...lines, ...warnings]).toEqual([]);
  });

  it('asks with the secret while there is no client, as before', async () => {
    const { ask, requests, lines, warnings } = await helper({ hasClient: false, keys: [keyed()] });
    await expect(ask()).resolves.toEqual({ key: KEY });
    expect(requests()).toEqual([`key Bearer ${SECRET}`]);
    expect([...lines, ...warnings]).toEqual([]);
  });

  it('asks once more with a new token after a 401, and then with the secret', async () => {
    const retried = await helper({ exchanges: [granted(TOKEN), granted(NEW_TOKEN)], keys: [status(401), keyed()] });
    await expect(retried.ask()).resolves.toEqual({ key: KEY });
    expect(retried.requests()).toEqual([TOKEN_URL, `key Bearer ${TOKEN}`, TOKEN_URL, `key Bearer ${NEW_TOKEN}`]);
    expect(retried.warnings).toEqual([]);

    const untaken = await helper({
      exchanges: [granted(TOKEN), granted(NEW_TOKEN)],
      keys: [status(401), status(401), keyed()]
    });
    await expect(untaken.ask()).resolves.toEqual({ key: KEY });
    expect(untaken.requests()).toEqual([
      TOKEN_URL,
      `key Bearer ${TOKEN}`,
      TOKEN_URL,
      `key Bearer ${NEW_TOKEN}`,
      `key Bearer ${SECRET}`
    ]);
    expect(untaken.warnings).toEqual([
      'https://api.countdown.run answered 401 to a token and to a new one. Asking with the device secret.'
    ]);
  });

  it('gives the 401 once the secret got one too, after three requests for a key at most', async () => {
    const { ask, requests } = await helper({
      exchanges: [granted(TOKEN), granted(NEW_TOKEN)],
      keys: [status(401), status(401), status(401)]
    });
    await expect(ask()).resolves.toEqual({ status: 401 });
    expect(requests()).toHaveLength(5);
  });

  it.each([[404], [409], [429], [502], [503]])(
    'gives the status of a %i to a token, and asks for no second key',
    async code => {
      const { ask, requests } = await helper({ exchanges: [granted(TOKEN)], keys: [status(code)] });
      await expect(ask()).resolves.toEqual({ status: code });
      expect(requests()).toEqual([TOKEN_URL, `key Bearer ${TOKEN}`]);
    }
  );

  it('asks with the secret when Pocket ID refuses the client, and warns', async () => {
    const { ask, requests, lines, warnings } = await helper({ exchanges: [status(401)], keys: [keyed()] });
    await expect(ask()).resolves.toEqual({ key: KEY });
    expect(requests()).toEqual([TOKEN_URL, `key Bearer ${SECRET}`]);
    expect(warnings).toEqual([
      'No token for https://api.countdown.run: Pocket ID answered 401. Asking with the device secret.'
    ]);
    expect(lines).toEqual([]);
  });

  it('asks with the secret when Pocket ID cannot be reached, and only notes it', async () => {
    const { ask, requests, lines, warnings } = await helper({ exchanges: [offline()], keys: [keyed()] });
    await expect(ask()).resolves.toEqual({ key: KEY });
    expect(requests()).toEqual([TOKEN_URL, `key Bearer ${SECRET}`]);
    expect(lines).toEqual([
      'No token for https://api.countdown.run: Pocket ID could not be reached (ENOTFOUND). Asking with the device secret.'
    ]);
    expect(warnings).toEqual([]);
  });

  it('says only that the registry could not be reached when the Pi is offline, after one try at each', async () => {
    const { ask, requests } = await helper({ exchanges: [offline()], keys: [offline()] });
    await expect(ask()).resolves.toEqual({ error: 'unreachable' });
    expect(requests()).toEqual([TOKEN_URL, `key Bearer ${SECRET}`]);
  });

  it('sends the secret to the registry and its Pocket ID alone, and logs no secret, token or key', async () => {
    const { ask, request, lines, warnings } = await helper({
      exchanges: [granted(TOKEN), status(403)],
      keys: [status(401), keyed()]
    });
    await expect(ask()).resolves.toEqual({ key: KEY });
    expect(new Set(request.mock.calls.map(([url]) => url))).toEqual(new Set([KEY_URL, TOKEN_URL]));
    const journal = [...lines, ...warnings].join('\n');
    expect(journal).toBe(
      'No token for https://api.countdown.run: Pocket ID answered 403. Asking with the device secret.'
    );
    for (const hidden of [SECRET, TOKEN, 'tskey']) expect(journal).not.toContain(hidden);
  });
});

describe('tailscaleUp', () => {
  it("gives tailscale the key's file, never the key, and drops its output", async () => {
    const calls: { argv: string[]; stdin: string | undefined; timeoutMs: number | undefined }[] = [];
    const run: Run = (argv, stdin, timeoutMs) => {
      calls.push({ argv, stdin, timeoutMs });
      return Promise.resolve({ code: 1, stdout: '', stderr: `backend error: invalid key ${KEY}` });
    };
    await expect(tailscaleUp('/run/kiosk-tailscale-join/auth-key', run)).resolves.toBe(1);
    expect(calls).toEqual([
      {
        argv: [
          '/usr/bin/tailscale',
          'up',
          '--auth-key=file:/run/kiosk-tailscale-join/auth-key',
          '--ssh=true',
          '--timeout=30s'
        ],
        stdin: '',
        timeoutMs: 45_000
      }
    ]);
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
