// @vitest-environment node
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { exchange } from '../fixtures.ts';
import { BodyError, LOCAL_ORIGIN } from '../http.ts';
import { oauthClients, readOAuthClient } from '../oauth-client.ts';
import { handleOAuth, isOAuthRequest } from './oauth.ts';
import type { OAuthRoutesStore } from './oauth.ts';

const PROD = 'https://api.countdown.run';
const DEV = 'https://api.countdown.build';
const CLIENT = { deviceId: '0a1b2c3d4e5f', clientId: 'screen-0a1b2c3d4e5f', secret: 'ab'.repeat(32) };
const OTHER = { deviceId: 'f5e4d3c2b1a0', clientId: 'screen-f5e4d3c2b1a0', secret: 'cd'.repeat(32) };
/** The Pi's clock as each request is answered: 2026-12-29T12:00:00Z. */
const WALL = Date.UTC(2026, 11, 29, 12);
const NO_STORE = { 'Cache-Control': 'no-store' };
const JSON_NO_STORE = { ...NO_STORE, 'Content-Type': 'application/json' };

const folders: string[] = [];

afterEach(async () => {
  await Promise.all(folders.splice(0).map(made => rm(made, { recursive: true, force: true })));
});

/** Pocket ID's answer with a token that lasts an hour. */
const granted = (accessToken: string) =>
  Response.json({ access_token: accessToken, token_type: 'Bearer', expires_in: 3600 });

/** The service as on the Pi, with a Pocket ID that gives `answers` one after the other and then none. */
async function service(...answers: (Response | Error)[]) {
  const folder = await mkdtemp(path.join(tmpdir(), 'oauth-routes-'));
  folders.push(folder);
  const file = path.join(folder, 'oauth-client.json');
  const left = [...answers];
  const pocketId = vi.fn<typeof fetch>(() => {
    const next = left.shift();
    return next instanceof Response ? Promise.resolve(next) : Promise.reject(next ?? new Error('No answer left.'));
  });
  const warn = vi.fn<(line: string) => void>();
  const store = oauthClients({ file, request: pocketId, now: () => 0, warn });
  /** A request as the app's page makes it, unless `from` names another origin or none (null). */
  const ask = async (method: string, url: string, options: { body?: unknown; from?: string | null } = {}) => {
    const origin = options.from === null ? {} : { origin: options.from ?? LOCAL_ORIGIN };
    const { request, response, sent } = exchange(method, url, { ...origin, body: options.body });
    await handleOAuth(request, response, LOCAL_ORIGIN, store, () => WALL);
    return sent;
  };
  /** The token GET `url` answers, or undefined when it answers none. */
  const token = async (url: string) => {
    const { body } = await ask('GET', url);
    return (JSON.parse(body || 'null') as { accessToken?: unknown } | null)?.accessToken;
  };
  return { file, pocketId, warn, store, ask, token };
}

const tokenUrl = (api: string, more = '') => `/oauth/token?api=${encodeURIComponent(api)}${more}`;

/** The form the `index`th request to Pocket ID sent. */
function form(pocketId: Awaited<ReturnType<typeof service>>['pocketId'], index = 0) {
  const body = pocketId.mock.calls[index]?.[1]?.body;
  return Object.fromEntries(new URLSearchParams(typeof body === 'string' ? body : ''));
}

describe('isOAuthRequest', () => {
  it('is true for the three requests', () => {
    expect(isOAuthRequest('POST', '/oauth/client')).toBe(true);
    expect(isOAuthRequest('POST', '/oauth/reset')).toBe(true);
    expect(isOAuthRequest('GET', '/oauth/token')).toBe(true);
    expect(isOAuthRequest('GET', tokenUrl(PROD, '&refresh=1'))).toBe(true);
  });

  it('is false for anything else', () => {
    const others: [string | undefined, string | undefined][] = [
      ['GET', '/oauth/client'],
      ['GET', '/oauth/reset'],
      ['POST', '/oauth/token'],
      ['POST', tokenUrl(PROD)],
      ['POST', '/oauth/client?api=x'],
      ['POST', '/oauth/client/'],
      ['GET', '/oauth/tokens'],
      ['GET', '/oauth/token/more'],
      ['GET', '/oauth'],
      ['OPTIONS', '/oauth/client'],
      ['PUT', '/oauth/client'],
      ['GET', '/registry'],
      [undefined, '/oauth/token'],
      ['GET', undefined]
    ];
    expect(others.filter(([method, url]) => isOAuthRequest(method, url))).toEqual([]);
  });
});

describe('POST /oauth/client', () => {
  it("keeps the screen's client on that API, and answers nothing", async () => {
    const { ask, file } = await service();
    const sent = await ask('POST', '/oauth/client', { body: { api: PROD, ...CLIENT } });
    expect(sent).toEqual({ status: 204, headers: NO_STORE, body: '' });
    await expect(readOAuthClient(PROD, file)).resolves.toEqual(CLIENT);
    await ask('POST', '/oauth/client', { body: { api: `${DEV}/`, ...OTHER, extra: 'dropped' } });
    expect(JSON.parse(await readFile(file, 'utf8'))).toEqual({ clients: { [PROD]: CLIENT, [DEV]: OTHER } });
  });

  it('answers 400 for an API it does not know, and keeps nothing', async () => {
    const { ask, file } = await service();
    const apis = ['https://api.countdown.example', 'https://id.countdown.run', 'api.countdown.run', '', 7, null];
    const answers = await Promise.all(apis.map(api => ask('POST', '/oauth/client', { body: { api, ...CLIENT } })));
    expect(answers).toEqual(apis.map(() => ({ status: 400, headers: NO_STORE, body: '' })));
    expect((await ask('POST', '/oauth/client', { body: CLIENT })).status).toBe(400);
    await expect(readFile(file, 'utf8')).rejects.toThrow('ENOENT');
  });

  it('answers 400 for a body that is not a whole client', async () => {
    const { ask, file } = await service();
    const bodies = [
      { api: PROD, ...CLIENT, secret: 'short' },
      { api: PROD, ...CLIENT, clientId: '' },
      { api: PROD, ...CLIENT, clientId: undefined },
      { api: PROD, ...CLIENT, deviceId: 'has space' },
      { api: PROD },
      [],
      7,
      null
    ];
    const answers = await Promise.all(bodies.map(body => ask('POST', '/oauth/client', { body })));
    expect(answers.map(sent => sent.status)).toEqual(bodies.map(() => 400));
    await expect(readFile(file, 'utf8')).rejects.toThrow('ENOENT');
  });

  it('leaves a body that is not JSON, or too large, to requests.ts, which answers its status', async () => {
    const { ask, file } = await service();
    const notJson = ask('POST', '/oauth/client', { body: '{"api":' });
    await expect(notJson).rejects.toBeInstanceOf(BodyError);
    await expect(notJson).rejects.toMatchObject({ status: 400 });
    const tooLarge = ask('POST', '/oauth/client', { body: { api: PROD, ...CLIENT, padding: 'x'.repeat(4096) } });
    await expect(tooLarge).rejects.toMatchObject({ status: 413 });
    await expect(ask('POST', '/oauth/reset', { body: 'reset' })).rejects.toMatchObject({ status: 400 });
    await expect(readFile(file, 'utf8')).rejects.toThrow('ENOENT');
  });

  it("replaces the API's client, whose token is dropped", async () => {
    const { ask, token, pocketId, file } = await service(granted('first.token.one'), granted('second.token.two'));
    await ask('POST', '/oauth/client', { body: { api: PROD, ...CLIENT } });
    await expect(token(tokenUrl(PROD))).resolves.toBe('first.token.one');
    expect((await ask('POST', '/oauth/client', { body: { api: PROD, ...OTHER } })).status).toBe(204);
    await expect(readOAuthClient(PROD, file)).resolves.toEqual(OTHER);
    await expect(token(tokenUrl(PROD))).resolves.toBe('second.token.two');
    expect(form(pocketId, 0)).toMatchObject({ client_id: CLIENT.clientId, client_secret: CLIENT.secret });
    expect(form(pocketId, 1)).toMatchObject({ client_id: OTHER.clientId, client_secret: OTHER.secret });
  });
});

describe('GET /oauth/token', () => {
  it('answers 404 with no client for the API, and asks Pocket ID nothing', async () => {
    const { ask, pocketId } = await service();
    expect(await ask('GET', tokenUrl(PROD))).toEqual({ status: 404, headers: NO_STORE, body: '' });
    await ask('POST', '/oauth/client', { body: { api: PROD, ...CLIENT } });
    expect(await ask('GET', tokenUrl(DEV, '&refresh=1'))).toEqual({ status: 404, headers: NO_STORE, body: '' });
    expect(pocketId).not.toHaveBeenCalled();
  });

  it('answers 400 for no API, or one it does not know', async () => {
    const { ask, pocketId } = await service();
    const urls = [
      '/oauth/token',
      '/oauth/token?refresh=1',
      '/oauth/token?api=',
      tokenUrl('https://api.countdown.example'),
      tokenUrl('https://id.countdown.run'),
      tokenUrl('__proto__')
    ];
    const answers = await Promise.all(urls.map(url => ask('GET', url)));
    expect(answers).toEqual(urls.map(() => ({ status: 400, headers: NO_STORE, body: '' })));
    expect(pocketId).not.toHaveBeenCalled();
  });

  it("answers the token from the API's Pocket ID, and when it runs out by the Pi's clock", async () => {
    const { ask, pocketId } = await service(granted('first.token.one'));
    await ask('POST', '/oauth/client', { body: { api: PROD, ...CLIENT } });
    const sent = await ask('GET', tokenUrl(PROD));
    expect(sent.status).toBe(200);
    expect(sent.headers).toEqual(JSON_NO_STORE);
    expect(JSON.parse(sent.body ?? '')).toEqual({ accessToken: 'first.token.one', expiresAt: WALL + 3_600_000 });
    expect(pocketId.mock.calls[0]?.[0]).toBe('https://id.countdown.run/api/oidc/token');
    expect(form(pocketId)).toEqual({
      grant_type: 'client_credentials',
      client_id: CLIENT.clientId,
      client_secret: CLIENT.secret,
      resource: PROD
    });
  });

  it('answers the token in hand until refresh=1 asks for a new one', async () => {
    const { ask, token, pocketId } = await service(granted('first.token.one'), granted('second.token.two'));
    await ask('POST', '/oauth/client', { body: { api: PROD, ...CLIENT } });
    await expect(token(tokenUrl(PROD))).resolves.toBe('first.token.one');
    // The API as it is written, without the escapes, and with what is not refresh=1.
    await expect(token(`/oauth/token?api=${PROD}`)).resolves.toBe('first.token.one');
    await expect(token(tokenUrl(PROD, '&refresh=0'))).resolves.toBe('first.token.one');
    await expect(token(tokenUrl(PROD, '&refresh=true'))).resolves.toBe('first.token.one');
    expect(pocketId).toHaveBeenCalledOnce();
    await expect(token(tokenUrl(PROD, '&refresh=1'))).resolves.toBe('second.token.two');
    await expect(token(tokenUrl(PROD))).resolves.toBe('second.token.two');
    expect(pocketId).toHaveBeenCalledTimes(2);
  });

  it('answers 502 when Pocket ID refuses the client, with nothing of what it said', async () => {
    const refusal = Response.json({ error: 'invalid_client', error_description: 'private detail' }, { status: 400 });
    const { ask, warn } = await service(refusal);
    await ask('POST', '/oauth/client', { body: { api: PROD, ...CLIENT } });
    const sent = await ask('GET', tokenUrl(PROD));
    expect(sent).toEqual({ status: 502, headers: JSON_NO_STORE, body: '{"error":"refused"}' });
    expect(warn).toHaveBeenCalledExactlyOnceWith(`oauth: No token for ${PROD}: Pocket ID answered 400.`);
  });

  it('answers 503 when Pocket ID cannot be reached or fails', async () => {
    const offline = new TypeError('fetch failed', {
      cause: Object.assign(new Error('offline'), { code: 'ENOTFOUND' })
    });
    const { ask, warn } = await service(offline, new Response('down', { status: 500 }), granted('first.token.one'));
    await ask('POST', '/oauth/client', { body: { api: PROD, ...CLIENT } });
    const unreachable = { status: 503, headers: JSON_NO_STORE, body: '{"error":"unreachable"}' };
    expect(await ask('GET', tokenUrl(PROD))).toEqual(unreachable);
    expect(await ask('GET', tokenUrl(PROD, '&refresh=1'))).toEqual(unreachable);
    // Nothing of a failure is kept: the next request asks again.
    expect((await ask('GET', tokenUrl(PROD))).status).toBe(200);
    expect(warn.mock.calls).toEqual([
      [`oauth: No token for ${PROD}: Pocket ID could not be reached (ENOTFOUND).`],
      [`oauth: No token for ${PROD}: Pocket ID answered 500.`]
    ]);
  });

  it('leaves any other failure to requests.ts', async () => {
    const store: OAuthRoutesStore = {
      save: () => Promise.resolve(),
      remove: () => Promise.resolve(),
      token: () => Promise.reject(new Error('The disk is gone.'))
    };
    const { request, response } = exchange('GET', tokenUrl(PROD), { origin: LOCAL_ORIGIN });
    await expect(handleOAuth(request, response, LOCAL_ORIGIN, store)).rejects.toThrow('The disk is gone.');
  });

  it('gives expiresAt as a whole millisecond of the wall clock, Date.now unless it is told another', async () => {
    const store: OAuthRoutesStore = {
      save: () => Promise.resolve(),
      remove: () => Promise.resolve(),
      token: () => Promise.resolve({ accessToken: 'first.token.one', expiresInMs: 1234.6 })
    };
    vi.spyOn(Date, 'now').mockReturnValue(WALL);
    const { request, response, sent } = exchange('GET', tokenUrl(PROD), { origin: LOCAL_ORIGIN });
    await handleOAuth(request, response, LOCAL_ORIGIN, store);
    expect(JSON.parse(sent.body ?? '')).toEqual({ accessToken: 'first.token.one', expiresAt: WALL + 1235 });
  });
});

describe('POST /oauth/reset', () => {
  it("forgets the API's client and its token, and leaves the other API's", async () => {
    const { ask, pocketId, file } = await service(granted('first.token.one'));
    await ask('POST', '/oauth/client', { body: { api: PROD, ...CLIENT } });
    await ask('POST', '/oauth/client', { body: { api: DEV, ...OTHER } });
    expect((await ask('GET', tokenUrl(PROD))).status).toBe(200);
    expect(await ask('POST', '/oauth/reset', { body: { api: PROD } })).toEqual({
      status: 204,
      headers: NO_STORE,
      body: ''
    });
    expect((await ask('GET', tokenUrl(PROD))).status).toBe(404);
    expect((await ask('GET', tokenUrl(PROD, '&refresh=1'))).status).toBe(404);
    expect(pocketId).toHaveBeenCalledOnce();
    expect(JSON.parse(await readFile(file, 'utf8'))).toEqual({ clients: { [DEV]: OTHER } });
  });

  it('answers 204 when there was no client to forget', async () => {
    const { ask } = await service();
    expect((await ask('POST', '/oauth/reset', { body: { api: DEV } })).status).toBe(204);
  });

  it('answers 400 for no API, or one it does not know, and forgets nothing', async () => {
    const { ask, file } = await service();
    await ask('POST', '/oauth/client', { body: { api: PROD, ...CLIENT } });
    const bodies = [{}, { api: 'https://api.countdown.example' }, { api: 7 }, { deviceId: CLIENT.deviceId }, null, []];
    const answers = await Promise.all(bodies.map(body => ask('POST', '/oauth/reset', { body })));
    expect(answers).toEqual(bodies.map(() => ({ status: 400, headers: NO_STORE, body: '' })));
    await expect(readOAuthClient(PROD, file)).resolves.toEqual(CLIENT);
  });
});

describe('who may ask', () => {
  it('refuses every request that is not from the app, and does nothing for it', async () => {
    const { ask, pocketId, file } = await service(granted('first.token.one'));
    await ask('POST', '/oauth/client', { body: { api: PROD, ...CLIENT } });
    const refused = { status: 403, headers: NO_STORE, body: '' };
    for (const from of ['https://evil.example', 'http://127.0.0.1:5173', 'null', null]) {
      // eslint-disable-next-line no-await-in-loop -- one page after another
      expect(await ask('POST', '/oauth/client', { from, body: { api: PROD, ...OTHER } })).toEqual(refused);
      // eslint-disable-next-line no-await-in-loop
      expect(await ask('POST', '/oauth/reset', { from, body: { api: PROD } })).toEqual(refused);
      // eslint-disable-next-line no-await-in-loop
      expect(await ask('GET', tokenUrl(PROD), { from })).toEqual(refused);
    }
    expect(pocketId).not.toHaveBeenCalled();
    await expect(readOAuthClient(PROD, file)).resolves.toEqual(CLIENT);
  });

  it("answers the app's own page, whose GETs name no origin", async () => {
    const { store, ask } = await service(granted('first.token.one'));
    await ask('POST', '/oauth/client', { body: { api: PROD, ...CLIENT } });
    const { request, response, sent } = exchange('GET', tokenUrl(PROD));
    request.headers['sec-fetch-site'] = 'same-origin';
    request.headers.host = '127.0.0.1:7341';
    await handleOAuth(request, response, LOCAL_ORIGIN, store, () => WALL);
    expect(sent.status).toBe(200);
  });

  it('refuses a page on another name that resolves to this machine', async () => {
    const { store, pocketId } = await service(granted('first.token.one'));
    await store.save(PROD, CLIENT);
    const { request, response, sent } = exchange('GET', tokenUrl(PROD));
    request.headers['sec-fetch-site'] = 'same-origin';
    request.headers.host = 'rebound.example:7341';
    await handleOAuth(request, response, LOCAL_ORIGIN, store, () => WALL);
    expect(sent.status).toBe(403);
    expect(pocketId).not.toHaveBeenCalled();
  });

  it('refuses a hosted app, also when that is the origin the service is for', async () => {
    const hosted = 'https://the-max-mix.countdown.build';
    const { store, pocketId } = await service(granted('first.token.one'));
    await store.save(PROD, CLIENT);
    const fromHosted = exchange('GET', tokenUrl(PROD), { origin: hosted });
    await handleOAuth(fromHosted.request, fromHosted.response, hosted, store, () => WALL);
    expect(fromHosted.sent.status).toBe(403);
    const fromLocal = exchange('GET', tokenUrl(PROD), { origin: LOCAL_ORIGIN });
    await handleOAuth(fromLocal.request, fromLocal.response, hosted, store, () => WALL);
    expect(fromLocal.sent.status).toBe(403);
    expect(pocketId).not.toHaveBeenCalled();
  });

  it('answers 404 for any other request', async () => {
    const { ask } = await service();
    expect(await ask('POST', '/oauth/other', { body: { api: PROD } })).toEqual({
      status: 404,
      headers: NO_STORE,
      body: ''
    });
    expect((await ask('GET', '/oauth/client')).status).toBe(404);
    expect((await ask('PUT', '/oauth/client', { body: { api: PROD, ...CLIENT } })).status).toBe(404);
  });
});

describe('what the answers hold', () => {
  it('is never a secret', async () => {
    const { ask } = await service(
      granted('first.token.one'),
      new Response(CLIENT.secret, { status: 401 }),
      new TypeError(`fetch failed for ${CLIENT.secret}`)
    );
    const answers = [
      await ask('POST', '/oauth/client', { body: { api: PROD, ...CLIENT } }),
      await ask('GET', tokenUrl(PROD)),
      await ask('GET', tokenUrl(PROD, '&refresh=1')),
      await ask('GET', tokenUrl(PROD)),
      await ask('POST', '/oauth/client', { body: { api: PROD, ...CLIENT, clientId: '' } }),
      await ask('POST', '/oauth/reset', { body: { api: PROD } }),
      await ask('GET', tokenUrl(PROD))
    ];
    expect(answers.map(sent => sent.status)).toEqual([204, 200, 502, 503, 400, 204, 404]);
    expect(JSON.stringify(answers)).not.toContain(CLIENT.secret);
  });
});
