// @vitest-environment node
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import example from '../../vendor/countdown-api/src/countdown_api/fixtures/device_oauth_client.json' with { type: 'json' };
import { COUNTDOWN_APIS } from './app-files.ts';
import {
  bearerTokenFromFile,
  fetchAccessToken,
  issuerOf,
  knownApi,
  OAUTH_CLIENT_FILE,
  oauthClients,
  parseHandedClient,
  parseOAuthClient,
  readOAuthClient,
  TokenError
} from './oauth-client.ts';
import type { GetBearerToken } from './oauth-client.ts';
import { REGISTRY_FILE } from './registry.ts';

const PROD = 'https://api.countdown.run';
const DEV = 'https://api.countdown.build';
const PROD_TOKENS = 'https://id.countdown.run/api/oidc/token';
const DEV_TOKENS = 'https://id.countdown.build/api/oidc/token';
/** The contract's example: the client countdown-server makes for the device, with a secret as the app makes them. */
const CLIENT = {
  deviceId: example.device_id,
  clientId: example.answers.created.answer.client_id,
  secret: 'ab'.repeat(32)
};
const OTHER = { deviceId: 'f5e4d3c2b1a0', clientId: 'screen-f5e4d3c2b1a0', secret: 'cd'.repeat(32) };
const TOKEN = 'eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiJjbGllbnQtc2NyZWVuIn0.c2lnbmF0dXJl';

const folders: string[] = [];

async function folder(): Promise<string> {
  const made = await mkdtemp(path.join(tmpdir(), 'oauth-client-'));
  folders.push(made);
  return made;
}

afterEach(async () => {
  await Promise.all(folders.splice(0).map(made => rm(made, { recursive: true, force: true })));
});

/** Pocket ID's answer with a token that lasts `expiresIn` seconds, as it says. */
const granted = (accessToken = TOKEN, expiresIn: unknown = 3600) =>
  Response.json({ access_token: accessToken, token_type: 'Bearer', expires_in: expiresIn });

/** Its answer with a token and no word of how long it lasts. */
const untimed = (accessToken = TOKEN) => Response.json({ access_token: accessToken, token_type: 'Bearer' });

/** An answer, a way to get one later, or what the request fails with. */
type Answer = Response | (() => Promise<Response>) | Error;

/** A Pocket ID that gives `answers` one after the other, and fails any request after the last. */
function pocketId(...answers: Answer[]) {
  const left = [...answers];
  return vi.fn<typeof fetch>(() => {
    const next = left.shift();
    if (next === undefined) return Promise.reject(new Error('No answer was expected.'));
    if (typeof next === 'function') return next();
    // Not `instanceof Error`: fetch's own errors come from outside the tests' context.
    return next instanceof Response ? Promise.resolve(next) : Promise.reject(next);
  });
}

/** The form the `index`th request sent, and where to. */
function sent(request: ReturnType<typeof pocketId>, index = 0) {
  const [url, init] = request.mock.calls[index] ?? [];
  const body = typeof init?.body === 'string' ? init.body : '';
  return { url, init, form: Object.fromEntries(new URLSearchParams(body)) };
}

/** An error as Node's fetch rejects with when the network fails. */
const networkError = (code: string) =>
  new TypeError('fetch failed', { cause: Object.assign(new Error(`getaddrinfo ${code} id.countdown.run`), { code }) });

/** An answer that comes only once `release` is called. */
function held() {
  const { promise, resolve } = Promise.withResolvers<Response>();
  return { answer: () => promise, release: resolve };
}

/** The TokenError a call fails with, which it has to. */
async function failureOf(call: Promise<unknown>): Promise<TokenError> {
  try {
    await call;
  } catch (error) {
    if (error instanceof TokenError) return error;
    throw error;
  }
  throw new Error('The call did not fail.');
}

/** The TokenError of one exchange of the production client, at a Pocket ID that gives `answer`. */
const exchangeFailure = (answer: Answer): Promise<TokenError> =>
  failureOf(fetchAccessToken(PROD, CLIENT, pocketId(answer)));

/**
 * A caller as soloist.ts and lights.ts are, given the function alone: the token it sends first, and the one it sends
 * after the API refused that one (401).
 */
const refusedOnce = async (getBearerToken: GetBearerToken, api: string) => [
  await getBearerToken(api),
  await getBearerToken(api, { forceRefresh: true })
];

/** A store with the production client in it, a Pocket ID of `answers`, and a clock to move by hand. */
async function storeWith(...answers: Answer[]) {
  const file = path.join(await folder(), 'oauth-client.json');
  const request = pocketId(...answers);
  const warn = vi.fn<(line: string) => void>();
  const clock = { ms: 5000 };
  const store = oauthClients({ file, request, now: () => clock.ms, warn });
  await store.save(PROD, CLIENT);
  return { file, request, warn, clock, store };
}

describe('issuerOf', () => {
  it("names each API's own Pocket ID", () => {
    expect(issuerOf(PROD)).toBe('https://id.countdown.run');
    expect(issuerOf(DEV)).toBe('https://id.countdown.build');
  });

  it('knows the Pocket ID of every countdown-server API on the allowlist', () => {
    expect(COUNTDOWN_APIS.map(api => issuerOf(api))).not.toContain(null);
  });

  it('knows no other API', () => {
    const others = [
      'https://api.countdown.example',
      'https://id.countdown.run',
      `${PROD}/`,
      'constructor',
      '__proto__',
      ''
    ];
    expect(others.map(api => issuerOf(api))).toEqual(others.map(() => null));
  });
});

describe('knownApi', () => {
  it('takes an API on the allowlist, as its origin', () => {
    expect(knownApi(PROD)).toBe(PROD);
    expect(knownApi(`${DEV}/`)).toBe(DEV);
    expect(knownApi('HTTPS://API.COUNTDOWN.RUN:443/api/devices/config')).toBe(PROD);
  });

  it('takes nothing else', () => {
    const others = [
      // eslint-disable-next-line sonarjs/no-clear-text-protocols, unicorn/prefer-https -- plain http, to be refused
      'http://api.countdown.run',
      'https://api.countdown.run.evil.example',
      'https://api.countdown.run@evil.example',
      'https://id.countdown.run',
      'api.countdown.run',
      '',
      null,
      undefined,
      7,
      [PROD],
      { api: PROD }
    ];
    expect(others.map(value => knownApi(value))).toEqual(others.map(() => null));
  });
});

describe('parseOAuthClient', () => {
  it("takes the client countdown-api's example answers, with the device's own secret, and nothing else", () => {
    expect(CLIENT.clientId).toBe(`screen-${CLIENT.deviceId}`);
    expect(parseOAuthClient({ ...CLIENT, api: PROD, extra: 1 })).toEqual(CLIENT);
  });

  it('takes nothing that is not a whole client', () => {
    expect(parseOAuthClient({ ...CLIENT, clientId: undefined })).toBeNull();
    expect(parseOAuthClient({ ...CLIENT, clientId: '' })).toBeNull();
    expect(parseOAuthClient({ ...CLIENT, clientId: 'screen 1' })).toBeNull();
    expect(parseOAuthClient({ ...CLIENT, clientId: 'x'.repeat(129) })).toBeNull();
    expect(parseOAuthClient({ ...CLIENT, clientId: 7 })).toBeNull();
    expect(parseOAuthClient({ ...CLIENT, secret: 'short' })).toBeNull();
    expect(parseOAuthClient({ ...CLIENT, deviceId: 'has space' })).toBeNull();
    expect(parseOAuthClient({ clientId: CLIENT.clientId })).toBeNull();
    expect(parseOAuthClient(null)).toBeNull();
    expect(parseOAuthClient('client')).toBeNull();
  });
});

describe('parseHandedClient', () => {
  it('takes the API beside the client, as its origin', () => {
    expect(parseHandedClient({ api: `${PROD}/`, ...CLIENT })).toEqual({ api: PROD, client: CLIENT });
    expect(parseHandedClient({ api: DEV, ...CLIENT })).toEqual({ api: DEV, client: CLIENT });
  });

  it('takes no client without an API it knows', () => {
    expect(parseHandedClient(CLIENT)).toBeNull();
    expect(parseHandedClient({ api: 'https://api.countdown.example', ...CLIENT })).toBeNull();
    expect(parseHandedClient({ api: PROD, ...CLIENT, secret: 'short' })).toBeNull();
    expect(parseHandedClient(null)).toBeNull();
  });
});

describe('the file of clients', () => {
  it('is beside registry.json', () => {
    expect(OAUTH_CLIENT_FILE).toBe('/home/kiosk/.local/state/the-max-mix/oauth-client.json');
    expect(path.dirname(OAUTH_CLIENT_FILE)).toBe(path.dirname(REGISTRY_FILE));
  });

  it("keeps each API's client for its owner alone, as one object by API", async () => {
    const state = path.join(await folder(), 'state');
    const file = path.join(state, 'oauth-client.json');
    const store = oauthClients({ file, request: pocketId() });
    await store.save(PROD, CLIENT);
    await store.save(DEV, OTHER);
    expect(JSON.parse(await readFile(file, 'utf8'))).toEqual({ clients: { [PROD]: CLIENT, [DEV]: OTHER } });
    expect((await stat(file)).mode & 0o777).toBe(0o600);
    expect((await stat(state)).mode & 0o777).toBe(0o700);
    // Written beside the file and moved over it: nothing of the write is left.
    await expect(readdir(state)).resolves.toEqual(['oauth-client.json']);
    await expect(readOAuthClient(PROD, file)).resolves.toEqual(CLIENT);
    await expect(readOAuthClient(DEV, file)).resolves.toEqual(OTHER);
  });

  it('is one line that a search for the device ID finds, as Devi makes it', async () => {
    const file = path.join(await folder(), 'oauth-client.json');
    await oauthClients({ file }).save(PROD, CLIENT);
    const text = await readFile(file, 'utf8');
    expect(text.endsWith('}\n')).toBe(true);
    expect(text.trimEnd().split('\n')).toHaveLength(1);
    // grep -w: the ID with no letter or digit on either side.
    expect(text.split(/\W+/)).toContain(CLIENT.deviceId);
  });

  it('holds no client when it is missing, unreadable or not this file', async () => {
    const root = await folder();
    const file = path.join(root, 'oauth-client.json');
    await expect(readOAuthClient(PROD, file)).resolves.toBeNull();
    await expect(oauthClients({ file, request: pocketId() }).token(PROD)).resolves.toBeNull();
    const texts = ['', 'not json', 'null', '7', '[]', '{}', '{"clients":null}', '{"clients":[]}', '{"clients":"x"}'];
    const read = texts.map(async (text, index) => {
      const other = path.join(root, `${index}.json`);
      await writeFile(other, text);
      return readOAuthClient(PROD, other);
    });
    await expect(Promise.all(read)).resolves.toEqual(texts.map(() => null));
    // A folder where the file should be: reading it fails.
    const taken = path.join(root, 'taken');
    await mkdir(path.join(taken, 'oauth-client.json'), { recursive: true });
    await expect(readOAuthClient(PROD, path.join(taken, 'oauth-client.json'))).resolves.toBeNull();
    const store = oauthClients({ file: path.join(taken, 'oauth-client.json'), request: pocketId() });
    await expect(store.getBearerToken(PROD)).resolves.toBeNull();
  });

  it('holds the whole clients of the APIs it knows, and nothing else that is in it', async () => {
    const file = path.join(await folder(), 'oauth-client.json');
    const clients = {
      [PROD]: CLIENT,
      [DEV]: { ...OTHER, secret: 'short' },
      'https://api.countdown.example': OTHER,
      __proto__: OTHER
    };
    await writeFile(file, JSON.stringify({ clients, extra: true }));
    await expect(readOAuthClient(PROD, file)).resolves.toEqual(CLIENT);
    await expect(readOAuthClient(DEV, file)).resolves.toBeNull();
    await expect(readOAuthClient('https://api.countdown.example', file)).resolves.toBeNull();
    await expect(readOAuthClient('__proto__', file)).resolves.toBeNull();
    // The next change writes the file as this module makes it.
    const store = oauthClients({ file, request: pocketId() });
    await store.save(DEV, OTHER);
    expect(JSON.parse(await readFile(file, 'utf8'))).toEqual({ clients: { [PROD]: CLIENT, [DEV]: OTHER } });
  });

  it('writes a file that was not this one anew', async () => {
    const file = path.join(await folder(), 'oauth-client.json');
    await writeFile(file, 'not json');
    await oauthClients({ file }).save(PROD, CLIENT);
    expect(JSON.parse(await readFile(file, 'utf8'))).toEqual({ clients: { [PROD]: CLIENT } });
  });

  it("replaces an API's client and leaves the other API's", async () => {
    const file = path.join(await folder(), 'oauth-client.json');
    const store = oauthClients({ file });
    await store.save(PROD, CLIENT);
    await store.save(DEV, CLIENT);
    await store.save(PROD, OTHER);
    await expect(readOAuthClient(PROD, file)).resolves.toEqual(OTHER);
    await expect(readOAuthClient(DEV, file)).resolves.toEqual(CLIENT);
  });

  it("forgets an API's client alone, and writes nothing for an API that has none", async () => {
    const file = path.join(await folder(), 'oauth-client.json');
    const store = oauthClients({ file });
    await store.remove(PROD);
    await expect(stat(file)).rejects.toThrow('ENOENT');
    await store.save(PROD, CLIENT);
    await store.save(DEV, OTHER);
    await store.remove(PROD);
    expect(JSON.parse(await readFile(file, 'utf8'))).toEqual({ clients: { [DEV]: OTHER } });
    await store.remove(DEV);
    expect(JSON.parse(await readFile(file, 'utf8'))).toEqual({ clients: {} });
  });

  it('makes changes that come at once one after the other, so none is lost', async () => {
    const file = path.join(await folder(), 'oauth-client.json');
    const store = oauthClients({ file });
    await Promise.all([store.save(PROD, CLIENT), store.save(DEV, OTHER), store.save(PROD, OTHER)]);
    expect(JSON.parse(await readFile(file, 'utf8'))).toEqual({ clients: { [PROD]: OTHER, [DEV]: OTHER } });
  });

  it('keeps no client for an API it does not know, and none that is not a whole client', async () => {
    const file = path.join(await folder(), 'oauth-client.json');
    const store = oauthClients({ file });
    await expect(store.save('https://api.countdown.example', CLIENT)).rejects.toThrow('Not a client');
    await expect(store.save(PROD, { ...CLIENT, secret: 'short' })).rejects.toThrow('Not a client');
    await expect(stat(file)).rejects.toThrow('ENOENT');
  });

  it('changes nothing when the file cannot be written, and goes on to the next change', async () => {
    const root = await folder();
    // A file where the folder should be.
    await writeFile(path.join(root, 'state'), '');
    const file = path.join(root, 'state', 'oauth-client.json');
    const request = pocketId();
    const store = oauthClients({ file, request });
    await expect(store.save(PROD, CLIENT)).rejects.toThrow(/ENOTDIR|EEXIST/);
    await expect(store.token(PROD)).resolves.toBeNull();
    await rm(path.join(root, 'state'));
    await store.save(PROD, CLIENT);
    await expect(readOAuthClient(PROD, file)).resolves.toEqual(CLIENT);
    expect(request).not.toHaveBeenCalled();
  });
});

describe('fetchAccessToken', () => {
  it("asks the API's own Pocket ID with the client's ID and secret, for a token for that API", async () => {
    const timeout = vi.spyOn(AbortSignal, 'timeout');
    const request = pocketId(granted());
    await expect(fetchAccessToken(PROD, CLIENT, request)).resolves.toEqual({ accessToken: TOKEN, expiresIn: 3600 });
    const { url, init, form } = sent(request);
    expect(url).toBe(PROD_TOKENS);
    expect(init?.method).toBe('POST');
    expect(init?.headers).toEqual({
      Accept: 'application/json',
      'Content-Type': 'application/x-www-form-urlencoded'
    });
    expect(form).toEqual({
      grant_type: 'client_credentials',
      client_id: CLIENT.clientId,
      client_secret: CLIENT.secret,
      resource: PROD
    });
    // A redirect would take the secret elsewhere, and a Pocket ID that hangs must not hold the caller up.
    expect(init?.redirect).toBe('error');
    expect(timeout).toHaveBeenCalledExactlyOnceWith(10_000);
    expect(init?.signal).toBe(timeout.mock.results[0]?.value);
  });

  it("sends the dev API's client to the dev Pocket ID alone", async () => {
    const request = pocketId(granted());
    await fetchAccessToken(DEV, OTHER, request);
    expect(request).toHaveBeenCalledOnce();
    expect(sent(request).url).toBe(DEV_TOKENS);
    expect(sent(request).form).toMatchObject({ client_secret: OTHER.secret, resource: DEV });
  });

  it('sends nothing for an API it does not know', async () => {
    const request = pocketId(granted());
    await expect(fetchAccessToken('https://api.countdown.example', CLIENT, request)).rejects.toThrow(TypeError);
    await expect(fetchAccessToken('https://id.countdown.run', CLIENT, request)).rejects.toThrow(
      'Not a countdown-server API.'
    );
    expect(request).not.toHaveBeenCalled();
  });

  it('takes a token whose lifetime the answer does not say as one for this call alone', async () => {
    const answers = [untimed(), ...[null, '3600', 0, -5, NaN].map(lifetime => granted(TOKEN, lifetime))];
    const tokens = answers.map(answer => fetchAccessToken(PROD, CLIENT, pocketId(answer)));
    await expect(Promise.all(tokens)).resolves.toEqual(answers.map(() => ({ accessToken: TOKEN, expiresIn: 0 })));
    const untyped = pocketId(Response.json({ access_token: TOKEN, expires_in: 60 }));
    await expect(fetchAccessToken(PROD, CLIENT, untyped)).resolves.toEqual({ accessToken: TOKEN, expiresIn: 60 });
  });

  it("is refused by Pocket ID's 4xx answers, with the status and nothing of the answer", async () => {
    const statuses = [400, 401, 403, 404];
    const refusal = { error: 'invalid_client', error_description: 'private detail' };
    const answers = statuses.map(status => Response.json(refusal, { status }));
    const errors = await Promise.all(answers.map(answer => exchangeFailure(answer)));
    expect(errors.map(error => error.reason)).toEqual(statuses.map(() => 'refused'));
    expect(errors.map(error => error.message)).toEqual(
      statuses.map(status => `No token for ${PROD}: Pocket ID answered ${status}.`)
    );
    expect(errors[0]?.name).toBe('TokenError');
  });

  it('is unreachable when Pocket ID fails or asks to wait, since a later try may work', async () => {
    const statuses = [408, 429, 500, 502, 503];
    const answers = statuses.map(status => new Response('down', { status }));
    const errors = await Promise.all(answers.map(answer => exchangeFailure(answer)));
    expect(errors.map(error => error.reason)).toEqual(statuses.map(() => 'unreachable'));
    expect(errors.map(error => error.message)).toEqual(
      statuses.map(status => `No token for ${PROD}: Pocket ID answered ${status}.`)
    );
  });

  it('is unreachable with no answer, and says only which failure it was', async () => {
    const offline = await exchangeFailure(networkError('ENOTFOUND'));
    expect(offline.reason).toBe('unreachable');
    expect(offline.message).toBe(`No token for ${PROD}: Pocket ID could not be reached (ENOTFOUND).`);
    const slow = new DOMException('The operation was aborted due to timeout', 'TimeoutError');
    const timedOut = await exchangeFailure(slow);
    expect(timedOut.message).toBe(`No token for ${PROD}: Pocket ID could not be reached (timeout).`);
    // A redirect, or anything else that names no code: the error's own words are not passed on.
    const odd = [
      new TypeError(`unexpected redirect to https://elsewhere.example/?secret=${CLIENT.secret}`),
      new TypeError('fetch failed', {
        cause: Object.assign(new Error('odd'), { code: `not a code ${CLIENT.secret}` })
      }),
      new TypeError('fetch failed', { cause: 'a string' })
    ];
    // And what is not even an error.
    const notAnError = vi.fn<typeof fetch>().mockRejectedValue('a string');
    const errors = await Promise.all([
      ...odd.map(failure => exchangeFailure(failure)),
      failureOf(fetchAccessToken(PROD, CLIENT, notAnError))
    ]);
    expect(errors.map(error => error.reason)).toEqual(errors.map(() => 'unreachable'));
    expect(errors.map(error => error.message)).toEqual(
      errors.map(() => `No token for ${PROD}: Pocket ID could not be reached.`)
    );
  });

  it('is unreachable when the answer holds no bearer token', async () => {
    const answers = [
      new Response('<html>Bad gateway</html>'),
      new Response(null, { status: 204 }),
      Response.json(null),
      Response.json('token'),
      Response.json({ expires_in: 3600 }),
      Response.json({ access_token: '', expires_in: 3600 }),
      Response.json({ access_token: 7, expires_in: 3600 }),
      Response.json({ access_token: 'two words', expires_in: 3600 }),
      Response.json({ access_token: `${TOKEN}\r\nX-Injected: 1`, expires_in: 3600 }),
      Response.json({ access_token: 'x'.repeat(8193), expires_in: 3600 }),
      Response.json({ access_token: TOKEN, token_type: 'mac', expires_in: 3600 }),
      Response.json({ access_token: TOKEN, token_type: 7, expires_in: 3600 })
    ];
    const errors = await Promise.all(answers.map(answer => exchangeFailure(answer)));
    expect(errors.map(error => error.reason)).toEqual(answers.map(() => 'unreachable'));
    expect(errors.map(error => error.message)).toEqual(
      answers.map(() => `No token for ${PROD}: Pocket ID's answer held no token.`)
    );
  });

  it('takes a token of any case of "bearer"', async () => {
    const request = pocketId(Response.json({ access_token: TOKEN, token_type: 'bearer', expires_in: 5 }));
    await expect(fetchAccessToken(PROD, CLIENT, request)).resolves.toEqual({ accessToken: TOKEN, expiresIn: 5 });
  });
});

describe('bearerTokenFromFile', () => {
  it("exchanges the file's client for that API once, and is null with none", async () => {
    const file = path.join(await folder(), 'oauth-client.json');
    const request = pocketId(granted(), granted('second.token.here'));
    await expect(bearerTokenFromFile(PROD, file, request)).resolves.toBeNull();
    expect(request).not.toHaveBeenCalled();
    await oauthClients({ file }).save(PROD, CLIENT);
    await expect(bearerTokenFromFile(DEV, file, request)).resolves.toBeNull();
    await expect(bearerTokenFromFile(PROD, file, request)).resolves.toBe(TOKEN);
    expect(sent(request).url).toBe(PROD_TOKENS);
    expect(sent(request).form).toMatchObject({ client_id: CLIENT.clientId, client_secret: CLIENT.secret });
    // Nothing is kept between calls.
    await expect(bearerTokenFromFile(PROD, file, request)).resolves.toBe('second.token.here');
    expect(request).toHaveBeenCalledTimes(2);
  });

  it('fails when there is a client and no token could be had', async () => {
    const file = path.join(await folder(), 'oauth-client.json');
    await oauthClients({ file }).save(PROD, CLIENT);
    const refusing = pocketId(new Response(null, { status: 401 }));
    const error = await failureOf(bearerTokenFromFile(PROD, file, refusing));
    expect(error.reason).toBe('refused');
  });
});

describe('the tokens', () => {
  it('is nothing with no client for the API, and asks Pocket ID nothing', async () => {
    const { store, request } = await storeWith();
    await expect(store.getBearerToken(DEV)).resolves.toBeNull();
    await expect(store.token(DEV, { forceRefresh: true })).resolves.toBeNull();
    await expect(store.getBearerToken('https://api.countdown.example')).resolves.toBeNull();
    await expect(store.getBearerToken('__proto__')).resolves.toBeNull();
    expect(request).not.toHaveBeenCalled();
  });

  it('keeps the token until it has under a minute left, by the monotonic clock', async () => {
    const { store, request, clock } = await storeWith(
      granted('first.token.one', 3600),
      granted('second.token.two', 3600)
    );
    await expect(store.token(PROD)).resolves.toEqual({ accessToken: 'first.token.one', expiresInMs: 3_600_000 });
    clock.ms += 1000;
    await expect(store.token(PROD)).resolves.toEqual({ accessToken: 'first.token.one', expiresInMs: 3_599_000 });
    // A little over a minute left: still this one.
    clock.ms = 5000 + 3_600_000 - 60_001;
    await expect(store.getBearerToken(PROD)).resolves.toBe('first.token.one');
    expect(request).toHaveBeenCalledOnce();
    // A minute left: a new one.
    clock.ms += 1;
    await expect(store.token(PROD)).resolves.toEqual({ accessToken: 'second.token.two', expiresInMs: 3_600_000 });
    expect(request).toHaveBeenCalledTimes(2);
    expect(sent(request, 1).form).toMatchObject({ client_id: CLIENT.clientId, resource: PROD });
  });

  it('counts a token from when it was asked for, so a slow answer is not taken to last longer', async () => {
    const slow = held();
    const { store, request, clock } = await storeWith(slow.answer);
    const asked = store.token(PROD);
    await vi.waitFor(() => {
      expect(request).toHaveBeenCalledOnce();
    });
    clock.ms += 4000;
    slow.release(granted(TOKEN, 100));
    await expect(asked).resolves.toEqual({ accessToken: TOKEN, expiresInMs: 96_000 });
  });

  it('makes one exchange for everyone who asks while it is under way', async () => {
    const slow = held();
    const { store, request } = await storeWith(slow.answer, granted('second.token.two'));
    const asked = [store.getBearerToken(PROD), store.token(PROD), store.getBearerToken(PROD, { forceRefresh: true })];
    await vi.waitFor(() => {
      expect(request).toHaveBeenCalledOnce();
    });
    slow.release(granted());
    await expect(Promise.all(asked)).resolves.toEqual([TOKEN, { accessToken: TOKEN, expiresInMs: 3_600_000 }, TOKEN]);
    expect(request).toHaveBeenCalledOnce();
    // The one they shared is kept.
    await expect(store.getBearerToken(PROD)).resolves.toBe(TOKEN);
    expect(request).toHaveBeenCalledOnce();
  });

  it("keeps each API's token apart, each from its own Pocket ID", async () => {
    const { store, request } = await storeWith(granted('prod.token.one'), granted('dev.token.one'));
    await store.save(DEV, OTHER);
    await expect(store.getBearerToken(PROD)).resolves.toBe('prod.token.one');
    await expect(store.getBearerToken(DEV)).resolves.toBe('dev.token.one');
    await expect(store.getBearerToken(PROD)).resolves.toBe('prod.token.one');
    expect(request.mock.calls.map(([url]) => url)).toEqual([PROD_TOKENS, DEV_TOKENS]);
    expect(sent(request, 0).form['client_secret']).toBe(CLIENT.secret);
    expect(sent(request, 1).form['client_secret']).toBe(OTHER.secret);
  });

  it('asks Pocket ID again for a caller whose token was refused, whatever is in hand', async () => {
    const { store, request } = await storeWith(granted('first.token.one'), granted('second.token.two'));
    await expect(store.getBearerToken(PROD)).resolves.toBe('first.token.one');
    await expect(store.getBearerToken(PROD, { forceRefresh: true })).resolves.toBe('second.token.two');
    expect(request).toHaveBeenCalledTimes(2);
    // The new one is the one in hand from then on.
    await expect(store.getBearerToken(PROD, { forceRefresh: false })).resolves.toBe('second.token.two');
    await expect(store.getBearerToken(PROD, {})).resolves.toBe('second.token.two');
    expect(request).toHaveBeenCalledTimes(2);
  });

  it('never hands the refused token out again, also when no new one could be had', async () => {
    const { store, request } = await storeWith(granted('first.token.one'), networkError('ECONNREFUSED'), granted());
    await store.getBearerToken(PROD);
    await expect(store.getBearerToken(PROD, { forceRefresh: true })).rejects.toThrow('ECONNREFUSED');
    await expect(store.getBearerToken(PROD)).resolves.toBe(TOKEN);
    expect(request).toHaveBeenCalledTimes(3);
  });

  it('fails for everyone who waited, and asks again at the next call', async () => {
    const slow = held();
    const { store, request } = await storeWith(slow.answer, granted());
    const asked = [failureOf(store.getBearerToken(PROD)), failureOf(store.token(PROD))];
    await vi.waitFor(() => {
      expect(request).toHaveBeenCalledOnce();
    });
    slow.release(new Response(null, { status: 401 }));
    const errors = await Promise.all(asked);
    expect(errors.map(error => error.reason)).toEqual(['refused', 'refused']);
    expect(request).toHaveBeenCalledOnce();
    await expect(store.getBearerToken(PROD)).resolves.toBe(TOKEN);
    expect(request).toHaveBeenCalledTimes(2);
  });

  it('asks for a token whose lifetime is unknown or short at every call', async () => {
    const { store, request } = await storeWith(untimed('first.token.one'), granted('second.token.two', 60));
    await expect(store.token(PROD)).resolves.toEqual({ accessToken: 'first.token.one', expiresInMs: 0 });
    await expect(store.token(PROD)).resolves.toEqual({ accessToken: 'second.token.two', expiresInMs: 60_000 });
    await expect(store.getBearerToken(PROD)).rejects.toThrow('could not be reached');
    expect(request).toHaveBeenCalledTimes(3);
  });

  it("drops the token of the client before when the API's client is replaced", async () => {
    const { store, request, file } = await storeWith(granted('first.token.one'), granted('second.token.two'));
    await expect(store.getBearerToken(PROD)).resolves.toBe('first.token.one');
    await store.save(PROD, OTHER);
    await expect(store.getBearerToken(PROD)).resolves.toBe('second.token.two');
    expect(sent(request, 1).form).toMatchObject({ client_id: OTHER.clientId, client_secret: OTHER.secret });
    await expect(readOAuthClient(PROD, file)).resolves.toEqual(OTHER);
  });

  it("leaves the other API's token when a client is replaced or forgotten", async () => {
    const { store, request } = await storeWith(granted('prod.token.one'), granted('dev.token.one'));
    await store.save(DEV, OTHER);
    await store.getBearerToken(PROD);
    await store.getBearerToken(DEV);
    await store.save(DEV, CLIENT);
    await expect(store.getBearerToken(PROD)).resolves.toBe('prod.token.one');
    await store.remove(DEV);
    await expect(store.getBearerToken(PROD)).resolves.toBe('prod.token.one');
    await expect(store.getBearerToken(DEV)).resolves.toBeNull();
    expect(request).toHaveBeenCalledTimes(2);
  });

  it('does not keep a token that came for the client before', async () => {
    const slow = held();
    const { store, request } = await storeWith(slow.answer, granted('second.token.two'));
    const asked = store.getBearerToken(PROD);
    await vi.waitFor(() => {
      expect(request).toHaveBeenCalledOnce();
    });
    await store.save(PROD, OTHER);
    slow.release(granted('first.token.one'));
    // Whoever asked before the change gets what was asked for; the new client gets its own.
    await expect(asked).resolves.toBe('first.token.one');
    await expect(store.getBearerToken(PROD)).resolves.toBe('second.token.two');
    expect(sent(request, 1).form['client_id']).toBe(OTHER.clientId);
    await expect(store.getBearerToken(PROD)).resolves.toBe('second.token.two');
    expect(request).toHaveBeenCalledTimes(2);
  });

  it('has no token once the client is forgotten, and none of it left in the file', async () => {
    const { store, request, file } = await storeWith(granted());
    await store.getBearerToken(PROD);
    await store.remove(PROD);
    await expect(store.token(PROD)).resolves.toBeNull();
    await expect(store.getBearerToken(PROD, { forceRefresh: true })).resolves.toBeNull();
    expect(request).toHaveBeenCalledOnce();
    expect(await readFile(file, 'utf8')).not.toContain(CLIENT.secret);
  });

  it('reads the clients a service before it kept', async () => {
    const { file } = await storeWith();
    const request = pocketId(granted());
    const restarted = oauthClients({ file, request });
    await expect(restarted.getBearerToken(PROD)).resolves.toBe(TOKEN);
    expect(sent(request).form['client_secret']).toBe(CLIENT.secret);
  });

  it('works as a function handed on by itself, as soloist.ts and lights.ts are given it', async () => {
    const { store, request } = await storeWith(granted(), granted('second.token.two'));
    await expect(refusedOnce(store.getBearerToken, PROD)).resolves.toEqual([TOKEN, 'second.token.two']);
    await expect(refusedOnce(store.getBearerToken, DEV)).resolves.toEqual([null, null]);
    expect(request).toHaveBeenCalledTimes(2);
  });

  it('writes a failure to the journal once, and again when it changes or comes back', async () => {
    const { store, warn } = await storeWith(
      networkError('ENOTFOUND'),
      networkError('ENOTFOUND'),
      new Response(null, { status: 401 }),
      new Response(null, { status: 401 }),
      granted(TOKEN, 1),
      networkError('ENOTFOUND')
    );
    const unreachable = `oauth: No token for ${PROD}: Pocket ID could not be reached (ENOTFOUND).`;
    const refused = `oauth: No token for ${PROD}: Pocket ID answered 401.`;
    await expect(store.getBearerToken(PROD)).rejects.toThrow('ENOTFOUND');
    await expect(store.getBearerToken(PROD)).rejects.toThrow('ENOTFOUND');
    expect(warn.mock.calls).toEqual([[unreachable]]);
    await expect(store.getBearerToken(PROD)).rejects.toThrow('answered 401');
    await expect(store.getBearerToken(PROD)).rejects.toThrow('answered 401');
    expect(warn.mock.calls).toEqual([[unreachable], [refused]]);
    await expect(store.getBearerToken(PROD)).resolves.toBe(TOKEN);
    await expect(store.getBearerToken(PROD)).rejects.toThrow('ENOTFOUND');
    expect(warn.mock.calls).toEqual([[unreachable], [refused], [unreachable]]);
  });

  it('writes to the journal by itself, and never a secret, a token or what Pocket ID answered', async () => {
    const logged: string[] = [];
    for (const method of ['log', 'info', 'warn', 'error', 'debug'] as const) {
      vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
        logged.push(args.map(String).join(' '));
      });
    }
    const file = path.join(await folder(), 'oauth-client.json');
    const request = pocketId(
      Response.json({ error: 'invalid_client', error_description: 'private detail' }, { status: 400 }),
      new Response('<html>private detail</html>'),
      networkError('ECONNRESET'),
      granted()
    );
    const store = oauthClients({ file, request });
    await store.save(PROD, CLIENT);
    await expect(store.getBearerToken(PROD)).rejects.toThrow('answered 400');
    await expect(store.getBearerToken(PROD)).rejects.toThrow('held no token');
    await expect(store.getBearerToken(PROD)).rejects.toThrow('ECONNRESET');
    await expect(store.getBearerToken(PROD)).resolves.toBe(TOKEN);
    await store.remove(PROD);
    expect(logged).toEqual([
      `oauth: No token for ${PROD}: Pocket ID answered 400.`,
      `oauth: No token for ${PROD}: Pocket ID's answer held no token.`,
      `oauth: No token for ${PROD}: Pocket ID could not be reached (ECONNRESET).`
    ]);
    const everything = logged.join('\n');
    expect(everything).not.toContain(CLIENT.secret);
    expect(everything).not.toContain(TOKEN);
    expect(everything).not.toContain('private detail');
  });
});
