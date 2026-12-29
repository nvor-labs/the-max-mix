// @vitest-environment node
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { deviceAuth, deviceAuthFromFile } from './device-auth.ts';
import type { FallbackReason } from './device-auth.ts';
import { TokenError } from './oauth-client.ts';
import type { GetBearerToken } from './oauth-client.ts';

const API = 'https://api.countdown.run';
const SECRET = 'ab'.repeat(32);
const TOKEN = 'first.token.one';
const NEW_TOKEN = 'second.token.two';
const CLIENT = { deviceId: 'a1b2c3d4e5f6', clientId: 'screen-a1b2c3d4e5f6', secret: SECRET };

const folders: string[] = [];
afterEach(async () => {
  await Promise.all(folders.splice(0).map(folder => rm(folder, { recursive: true, force: true })));
});

/** A file of clients as kiosk-server keeps it, with the screen's client on the API of that `origin` in it. */
async function clientFile(origin = API): Promise<string> {
  const folder = await mkdtemp(path.join(tmpdir(), 'device-auth-'));
  folders.push(folder);
  const file = path.join(folder, 'oauth-client.json');
  await writeFile(file, JSON.stringify({ clients: { [origin]: CLIENT } }));
  return file;
}

/** What a token source gives, one call after the other: a token, null for no client, or what it fails with. */
type Given = string | null | Error;

function tokens(...given: Given[]) {
  const left = [...given];
  return vi.fn<GetBearerToken>(() => {
    const next = left.shift();
    if (next === undefined) return Promise.reject(new Error('No token was expected to be asked for.'));
    return typeof next === 'string' || next === null ? Promise.resolve(next) : Promise.reject(next);
  });
}

/** An API that answers each request with the next status, and notes what each came with. */
function api(...statuses: number[]) {
  const left = [...statuses];
  const bearers: string[] = [];
  const answers: Response[] = [];
  const send = (bearer: string) => {
    bearers.push(bearer);
    const status = left.shift();
    if (status === undefined) return Promise.reject(new Error('No request was expected.'));
    const answer = Response.json({ status }, { status });
    answers.push(answer);
    return Promise.resolve(answer);
  };
  return { send, bearers, answers };
}

/** The lines and reasons a caller was told. */
function told() {
  const fallbacks: [string, FallbackReason][] = [];
  const onFallback = (line: string, reason: FallbackReason) => {
    fallbacks.push([line, reason]);
  };
  return { fallbacks, onFallback };
}

const refused = () => new TokenError('refused', `No token for ${API}: Pocket ID answered 401.`);
const unreachable = () =>
  new TokenError('unreachable', `No token for ${API}: Pocket ID could not be reached (ENOTFOUND).`);

describe('deviceAuth', () => {
  it('sends the secret, once, when it is given no tokens', async () => {
    const { send, bearers } = api(401);
    const answer = await deviceAuth()(API, SECRET, send);
    expect(answer.status).toBe(401);
    expect(bearers).toEqual([SECRET]);
  });

  it('sends the secret while the screen has no client on the API', async () => {
    const getBearerToken = tokens(null);
    const { fallbacks, onFallback } = told();
    const { send, bearers } = api(200);
    const answer = await deviceAuth({ getBearerToken, onFallback })(API, SECRET, send);
    expect(answer.status).toBe(200);
    expect(bearers).toEqual([SECRET]);
    expect(getBearerToken).toHaveBeenCalledExactlyOnceWith(API);
    // Nothing to tell: this is a screen from before the clients, or one nobody owns.
    expect(fallbacks).toEqual([]);
  });

  it('takes a token that is empty as none', async () => {
    const { send, bearers } = api(200);
    await deviceAuth({ getBearerToken: tokens('') })(API, SECRET, send);
    expect(bearers).toEqual([SECRET]);
  });

  it('sends the token where the secret went, and the secret nowhere', async () => {
    const getBearerToken = tokens(TOKEN);
    const { send, bearers } = api(200);
    const answer = await deviceAuth({ getBearerToken })(API, SECRET, send);
    expect(answer.status).toBe(200);
    await expect(answer.json()).resolves.toEqual({ status: 200 });
    expect(bearers).toEqual([TOKEN]);
    expect(getBearerToken).toHaveBeenCalledExactlyOnceWith(API);
  });

  it.each([[403], [404], [409], [429], [500], [503]])(
    'takes a %i to a token as the answer: only a 401 is asked again',
    async status => {
      const getBearerToken = tokens(TOKEN);
      const { send, bearers } = api(status);
      const answer = await deviceAuth({ getBearerToken })(API, SECRET, send);
      expect(answer.status).toBe(status);
      expect(bearers).toEqual([TOKEN]);
      expect(getBearerToken).toHaveBeenCalledOnce();
    }
  );

  it('asks once more with a new token when the API answers 401 to the first', async () => {
    const getBearerToken = tokens(TOKEN, NEW_TOKEN);
    const { fallbacks, onFallback } = told();
    const { send, bearers, answers } = api(401, 200);
    const answer = await deviceAuth({ getBearerToken, onFallback })(API, SECRET, send);
    expect(answer.status).toBe(200);
    expect(bearers).toEqual([TOKEN, NEW_TOKEN]);
    expect(getBearerToken.mock.calls).toEqual([[API], [API, { forceRefresh: true }]]);
    // The refused answer is let go of, and the one to go by is left to the caller to read.
    expect(answers[0]?.bodyUsed).toBe(true);
    expect(answers[1]?.bodyUsed).toBe(false);
    expect(fallbacks).toEqual([]);
  });

  it('falls back to the secret when the API answers 401 to the new token too, and asks no more', async () => {
    const getBearerToken = tokens(TOKEN, NEW_TOKEN);
    const { fallbacks, onFallback } = told();
    const { send, bearers } = api(401, 401, 200);
    const answer = await deviceAuth({ getBearerToken, onFallback })(API, SECRET, send);
    expect(answer.status).toBe(200);
    expect(bearers).toEqual([TOKEN, NEW_TOKEN, SECRET]);
    expect(getBearerToken).toHaveBeenCalledTimes(2);
    expect(fallbacks).toEqual([
      [`${API} answered 401 to a token and to a new one. Asking with the device secret.`, 'unauthorized']
    ]);
  });

  it('answers the 401 the secret got too, after three requests and two tokens at most', async () => {
    const getBearerToken = tokens(TOKEN, NEW_TOKEN);
    const { send, bearers } = api(401, 401, 401);
    const answer = await deviceAuth({ getBearerToken })(API, SECRET, send);
    expect(answer.status).toBe(401);
    expect(bearers).toEqual([TOKEN, NEW_TOKEN, SECRET]);
    expect(getBearerToken).toHaveBeenCalledTimes(2);
  });

  it('sends the secret when the client is gone by the time a new token is asked for', async () => {
    const { fallbacks, onFallback } = told();
    const { send, bearers } = api(401, 200);
    await deviceAuth({ getBearerToken: tokens(TOKEN, null), onFallback })(API, SECRET, send);
    expect(bearers).toEqual([TOKEN, SECRET]);
    expect(fallbacks).toEqual([]);
  });

  it.each<[string, () => TokenError, FallbackReason, string]>([
    ['refused the client', refused, 'refused', 'Pocket ID answered 401.'],
    ['could not be reached', unreachable, 'unreachable', 'Pocket ID could not be reached (ENOTFOUND).']
  ])('falls back to the secret for the call when Pocket ID %s', async (_what, failure, reason, why) => {
    const getBearerToken = tokens(failure());
    const { fallbacks, onFallback } = told();
    const { send, bearers } = api(200);
    const answer = await deviceAuth({ getBearerToken, onFallback })(API, SECRET, send);
    expect(answer.status).toBe(200);
    expect(bearers).toEqual([SECRET]);
    // One ask: nothing here tries Pocket ID again.
    expect(getBearerToken).toHaveBeenCalledOnce();
    expect(fallbacks).toEqual([[`No token for ${API}: ${why} Asking with the device secret.`, reason]]);
  });

  it('falls back to the secret when no new token can be had after a 401', async () => {
    const { fallbacks, onFallback } = told();
    const { send, bearers } = api(401, 200);
    const answer = await deviceAuth({ getBearerToken: tokens(TOKEN, refused()), onFallback })(API, SECRET, send);
    expect(answer.status).toBe(200);
    expect(bearers).toEqual([TOKEN, SECRET]);
    expect(fallbacks.map(([, reason]) => reason)).toEqual(['refused']);
  });

  it('falls back to the secret on a failure it does not know, and passes none of its words on', async () => {
    const getBearerToken = tokens(new Error(`boom ${SECRET} ${TOKEN}`));
    const { fallbacks, onFallback } = told();
    const { send, bearers } = api(200);
    await deviceAuth({ getBearerToken, onFallback })(API, SECRET, send);
    expect(bearers).toEqual([SECRET]);
    expect(fallbacks).toEqual([
      [`No token for ${API}: asking for one failed. Asking with the device secret.`, 'failed']
    ]);
  });

  it('tells a fallback once, and again when the reason changes or a token went through in between', async () => {
    const getBearerToken = tokens(refused(), refused(), unreachable(), refused(), TOKEN, refused(), TOKEN, NEW_TOKEN);
    const { fallbacks, onFallback } = told();
    const sendAsDevice = deviceAuth({ getBearerToken, onFallback });
    const reasons = () => fallbacks.map(([, reason]) => reason);
    await sendAsDevice(API, SECRET, api(200).send);
    await sendAsDevice(API, SECRET, api(200).send);
    expect(reasons()).toEqual(['refused']);
    await sendAsDevice(API, SECRET, api(200).send);
    await sendAsDevice(API, SECRET, api(200).send);
    expect(reasons()).toEqual(['refused', 'unreachable', 'refused']);
    // A call that went through with a token: the next refusal is news again.
    await sendAsDevice(API, SECRET, api(200).send);
    await sendAsDevice(API, SECRET, api(200).send);
    expect(reasons()).toEqual(['refused', 'unreachable', 'refused', 'refused']);
    // A 401 that a new token put right is nothing to tell.
    await sendAsDevice(API, SECRET, api(401, 200).send);
    expect(reasons()).toHaveLength(4);
  });

  it('tells tokens the API will not take once, however many calls meet it', async () => {
    const { fallbacks, onFallback } = told();
    const sendAsDevice = deviceAuth({ getBearerToken: () => Promise.resolve(TOKEN), onFallback });
    await sendAsDevice(API, SECRET, api(401, 401, 200).send);
    await sendAsDevice(API, SECRET, api(401, 401, 200).send);
    expect(fallbacks).toHaveLength(1);
  });

  it('fails as the request does, and then tries nothing else', async () => {
    const getBearerToken = tokens(TOKEN);
    const send = vi.fn<(bearer: string) => Promise<Response>>().mockRejectedValue(new TypeError('fetch failed'));
    await expect(deviceAuth({ getBearerToken })(API, SECRET, send)).rejects.toThrow('fetch failed');
    expect(send).toHaveBeenCalledExactlyOnceWith(TOKEN);
    expect(getBearerToken).toHaveBeenCalledOnce();
  });

  it('asks for the token of the API the call goes to', async () => {
    const getBearerToken = tokens(TOKEN, NEW_TOKEN);
    const sendAsDevice = deviceAuth({ getBearerToken });
    await sendAsDevice('https://api.countdown.build', SECRET, api(200).send);
    await sendAsDevice(API, SECRET, api(200).send);
    expect(getBearerToken.mock.calls).toEqual([['https://api.countdown.build'], [API]]);
  });

  it('tells nothing that holds a token or the secret', async () => {
    const { fallbacks, onFallback } = told();
    const failures = [refused(), unreachable(), new Error(`${SECRET} ${TOKEN}`)];
    const calls = failures.map(failure =>
      deviceAuth({ getBearerToken: tokens(failure), onFallback })(API, SECRET, api(200).send)
    );
    calls.push(
      deviceAuth({ getBearerToken: tokens(TOKEN, NEW_TOKEN), onFallback })(API, SECRET, api(401, 401, 401).send)
    );
    await Promise.all(calls);
    expect(fallbacks).toHaveLength(4);
    const everything = fallbacks.map(([line]) => line).join('\n');
    for (const hidden of [SECRET, TOKEN, NEW_TOKEN]) expect(everything).not.toContain(hidden);
  });
});

/** Pocket ID's answer with a token. */
const granted = (accessToken: string) =>
  Response.json({ access_token: accessToken, token_type: 'Bearer', expires_in: 3600 });

/** A Pocket ID that gives `answers` one after the other, and the notes of a helper that asks it. */
function helper(...answers: (Response | Error)[]) {
  const left = [...answers];
  const request = vi.fn<typeof fetch>(() => {
    const next = left.shift();
    if (next === undefined) return Promise.reject(new Error('No exchange was expected.'));
    return next instanceof Response ? Promise.resolve(next) : Promise.reject(next);
  });
  const log = vi.fn<(line: string) => void>();
  const warn = vi.fn<(line: string) => void>();
  /** The form the first exchange sent. */
  const form = () => {
    const body = request.mock.calls[0]?.[1]?.body;
    return Object.fromEntries(new URLSearchParams(typeof body === 'string' ? body : ''));
  };
  return { request, log, warn, form };
}

describe('deviceAuthFromFile', () => {
  it("exchanges the file's client at the API's Pocket ID for each token, the one after a 401 too", async () => {
    const { request, log, warn, form } = helper(granted(TOKEN), granted(NEW_TOKEN));
    const sendAsDevice = deviceAuthFromFile({ clientFile: await clientFile(), request, log, warn });
    const { send, bearers } = api(401, 200);
    const answer = await sendAsDevice(API, SECRET, send);
    expect(answer.status).toBe(200);
    expect(bearers).toEqual([TOKEN, NEW_TOKEN]);
    expect(request.mock.calls.map(([url]) => url)).toEqual([
      'https://id.countdown.run/api/oidc/token',
      'https://id.countdown.run/api/oidc/token'
    ]);
    expect(form()).toMatchObject({ client_id: CLIENT.clientId, client_secret: SECRET, resource: API });
    expect(log).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();
  });

  it('sends the secret, and asks Pocket ID nothing, with no file or no client for the API in it', async () => {
    const { request, log, warn } = helper();
    const missing = path.join(path.dirname(await clientFile()), 'missing.json');
    const other = await clientFile('https://api.countdown.build');
    const sends = [missing, other].map(async file => {
      const { send, bearers } = api(200);
      await deviceAuthFromFile({ clientFile: file, request, log, warn })(API, SECRET, send);
      return bearers;
    });
    await expect(Promise.all(sends)).resolves.toEqual([[SECRET], [SECRET]]);
    expect(request).not.toHaveBeenCalled();
    expect(log).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();
  });

  it('warns of a client Pocket ID refuses and of tokens the API will not take', async () => {
    const refusing = helper(new Response(null, { status: 401 }));
    const first = api(200);
    await deviceAuthFromFile({ clientFile: await clientFile(), ...refusing })(API, SECRET, first.send);
    expect(first.bearers).toEqual([SECRET]);
    expect(refusing.warn.mock.calls).toEqual([
      [`No token for ${API}: Pocket ID answered 401. Asking with the device secret.`]
    ]);
    expect(refusing.log).not.toHaveBeenCalled();

    const untaken = helper(granted(TOKEN), granted(NEW_TOKEN));
    const second = api(401, 401, 200);
    await deviceAuthFromFile({ clientFile: await clientFile(), ...untaken })(API, SECRET, second.send);
    expect(second.bearers).toEqual([TOKEN, NEW_TOKEN, SECRET]);
    expect(untaken.warn.mock.calls).toEqual([
      [`${API} answered 401 to a token and to a new one. Asking with the device secret.`]
    ]);
  });

  it('only notes a Pocket ID that could not be reached, as it is when the Pi is offline', async () => {
    const offline = new TypeError('fetch failed', {
      cause: Object.assign(new Error('offline'), { code: 'ENOTFOUND' })
    });
    const { request, log, warn } = helper(offline);
    const { send, bearers } = api(200);
    await deviceAuthFromFile({ clientFile: await clientFile(), request, log, warn })(API, SECRET, send);
    expect(bearers).toEqual([SECRET]);
    expect(log.mock.calls).toEqual([
      [`No token for ${API}: Pocket ID could not be reached (ENOTFOUND). Asking with the device secret.`]
    ]);
    expect(warn).not.toHaveBeenCalled();
  });

  it('asks with `fetch` as it is when the token is asked for, when given no other', async () => {
    const sendAsDevice = deviceAuthFromFile({ clientFile: await clientFile(), log: vi.fn(), warn: vi.fn() });
    const exchange = vi.fn<typeof fetch>(() => Promise.resolve(granted(TOKEN)));
    vi.stubGlobal('fetch', exchange);
    try {
      const { send, bearers } = api(200);
      await sendAsDevice(API, SECRET, send);
      expect(bearers).toEqual([TOKEN]);
      expect(exchange).toHaveBeenCalledOnce();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
