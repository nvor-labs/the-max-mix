import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  LOCATED,
  LONDON_STOPS,
  PHONE_POSITION,
  POSITION_SAVED,
  POSTCODES_NEAR,
  REFUSALS,
  SAVE_REQUEST,
  SAVED,
  SAVED_AT_ONCE,
  SPOTIFY_TARGET,
  SPOTIFY_TARGET_WITH_EMAIL,
  SPOTIFY_WAITING,
  WALWORTH,
  WIZARD_DEVICE as DEVICE
} from '../../../e2e/fake-wizard';
import {
  findPostcode,
  leaveSpotifyLogin,
  locationInUs,
  ownerEmail,
  postcodesNear,
  readStatus,
  saveLocation,
  savePosition,
  saveSoloistKey,
  setupAddress,
  skipLocation,
  spotifySignIn
} from './api';
import { goTo } from './browser';

vi.mock('./browser', () => ({ goTo: vi.fn() }));

const BASE = `/device/${DEVICE}/setup/api`;
const PLACE = LONDON_STOPS.postcode;
/** What the server answered before its location step moved to the contract's shapes. */
const BEFORE_THE_CONTRACT = { saved: null, us: false, place: { postcode: 'SE17 2PU' }, stations: [], bus_stops: [] };

const answer = (status: number, body?: unknown) =>
  vi
    .spyOn(globalThis, 'fetch')
    .mockResolvedValue(body === undefined ? new Response(null, { status }) : Response.json(body, { status }));

/** Answers one of the contract's refusals (setup_wizard.json's `errors`), with the status it comes with. */
const refuse = (error: keyof typeof REFUSALS) => answer(REFUSALS[error].status, REFUSALS[error].body);

/** What the one call sent: where, how, and its JSON body. */
function sent(fetched: ReturnType<typeof answer>) {
  expect(fetched).toHaveBeenCalledTimes(1);
  const [input, init] = fetched.mock.calls[0] ?? [];
  // A path, or an address the contract's client made.
  const url = new URL(input instanceof Request ? input.url : (input ?? ''), location.origin);
  return {
    origin: url.origin,
    path: `${url.pathname}${url.search}`,
    init,
    headers: new Headers(init?.headers),
    body: typeof init?.body === 'string' ? (JSON.parse(init.body) as unknown) : undefined
  };
}

/** The login's cookie, never a cache, and never a redirect followed. */
const AS_OWNER = { credentials: 'same-origin', cache: 'no-store', redirect: 'manual' };

beforeEach(() => {
  vi.mocked(goTo).mockClear();
});

describe("the wizard's calls to countdown-server", () => {
  it('reads the setup with the login, never from a cache, and never follows a redirect', async () => {
    const fetched = answer(200, { step: 'spotify' });
    expect(await readStatus(DEVICE)).toEqual({ step: 'spotify' });
    const { path, init, headers } = sent(fetched);
    expect(path).toBe(`/api/devices/setup?device_id=${DEVICE}`);
    expect(init).toMatchObject({ method: 'GET', ...AS_OWNER });
    expect(headers.get('Accept')).toBe('application/json');
    expect(init?.body).toBeUndefined();
  });

  it('has no status when the server is down, answers an error, or answers something else', async () => {
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new TypeError('Failed to fetch'));
    expect(await readStatus(DEVICE)).toBeNull();
    answer(404, { error: 'unknown device' });
    expect(await readStatus(DEVICE)).toBeNull();
    answer(200, ['not', 'a', 'status']);
    expect(await readStatus(DEVICE)).toBeNull();
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('<html>', { status: 200 }));
    expect(await readStatus(DEVICE)).toBeNull();
    expect(goTo).not.toHaveBeenCalled();
  });

  it("goes back through the login, by the setup's own address, when a call is turned away", async () => {
    expect(setupAddress('a b')).toBe('/device/a%20b/setup');
    answer(401, { error: 'sign in' });
    expect(await readStatus(DEVICE)).toBeNull();
    expect(goTo).toHaveBeenCalledExactlyOnceWith(`/device/${DEVICE}/setup`);
    // The server's own 401, which is not JSON.
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('Sign in required.', { status: 401 }));
    expect(await findPostcode(DEVICE, 'SE17 2PU')).toEqual({ kind: 'problem', problem: 'unavailable' });
    expect(goTo).toHaveBeenCalledTimes(2);
    // A redirect to the sign-in, which the call doesn't follow.
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(null, { status: 302, headers: { Location: '/login' } })
    );
    expect(await skipLocation(DEVICE)).toBe(false);
    expect(goTo).toHaveBeenCalledTimes(3);
    vi.spyOn(globalThis, 'fetch').mockResolvedValue({ type: 'opaqueredirect', status: 0 } as Response);
    expect(await spotifySignIn(DEVICE)).toBeNull();
    expect(goTo).toHaveBeenCalledTimes(4);
    expect(goTo).toHaveBeenLastCalledWith(`/device/${DEVICE}/setup`);
  });

  it("asks for the Spotify sign-in to go to, and takes only an address on the server's own site", async () => {
    const fetched = answer(200, SPOTIFY_TARGET);
    expect(await spotifySignIn(DEVICE)).toEqual(SPOTIFY_TARGET);
    const { origin, path, init, headers, body } = sent(fetched);
    // The contract's client, on the site the wizard is served from, as the owner.
    expect(origin).toBe(location.origin);
    expect(path).toBe(`${BASE}/spotify`);
    expect(init).toMatchObject({ method: 'POST', ...AS_OWNER });
    expect(headers.get('Content-Type')).toBe('application/json');
    expect(headers.get('Accept')).toBe('application/json');
    expect(headers.has('Authorization')).toBe(false);
    expect(body).toEqual({});
    answer(200, SPOTIFY_TARGET_WITH_EMAIL);
    expect(await spotifySignIn(DEVICE)).toEqual(SPOTIFY_TARGET_WITH_EMAIL);
    answer(200, SPOTIFY_WAITING);
    expect(await spotifySignIn(DEVICE)).toBeNull();
    refuse('not_at_step');
    expect(await spotifySignIn(DEVICE)).toBeNull();
    answer(200, { url: 'https://elsewhere.example/' });
    expect(await spotifySignIn(DEVICE)).toBeNull();
    answer(200, { url: '//elsewhere.example/' });
    expect(await spotifySignIn(DEVICE)).toBeNull();
    // Not the JSON a 200 is.
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('<html>', { status: 200 }));
    expect(await spotifySignIn(DEVICE)).toBeNull();
    expect(goTo).not.toHaveBeenCalled();
  });

  it.each([
    ['email', 'ada@example.com'],
    ['code', '492057']
  ] as const)('leaves the Spotify %s for the touchscreen, and says how that went', async (kind, typed) => {
    const fetched = answer(204);
    expect(await leaveSpotifyLogin(DEVICE, kind, typed)).toBe('saved');
    expect(sent(fetched)).toMatchObject({ path: `${BASE}/spotify/login-${kind}`, body: { [kind]: typed } });
    refuse('invalid');
    expect(await leaveSpotifyLogin(DEVICE, kind, typed)).toBe('invalid');
    answer(500);
    expect(await leaveSpotifyLogin(DEVICE, kind, typed)).toBe('failed');
  });

  it('reads the email the owner is signed in with, with or without a sign-in to go to', async () => {
    const fetched = answer(200, { ...SPOTIFY_WAITING, email: 'ada@example.com' });
    expect(await ownerEmail(DEVICE)).toBe('ada@example.com');
    expect(sent(fetched)).toMatchObject({ path: `${BASE}/spotify`, body: {} });
    answer(200, SPOTIFY_TARGET);
    expect(await ownerEmail(DEVICE)).toBeNull();
    answer(500);
    expect(await ownerEmail(DEVICE)).toBeNull();
  });

  it('saves a Soloist key, and says how that went', async () => {
    const fetched = answer(204);
    expect(await saveSoloistKey(DEVICE, 'a-key')).toBe('saved');
    expect(sent(fetched)).toMatchObject({ path: `${BASE}/soloist-key`, body: { api_key: 'a-key' } });
    refuse('invalid');
    expect(await saveSoloistKey(DEVICE, '')).toBe('invalid');
    refuse('not_at_step');
    expect(await saveSoloistKey(DEVICE, 'a-key')).toBe('failed');
    answer(500);
    expect(await saveSoloistKey(DEVICE, 'a-key')).toBe('failed');
    // A POST the server didn't take as its own page's.
    answer(400, { error: 'not json' });
    expect(await saveSoloistKey(DEVICE, 'a-key')).toBe('failed');
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new TypeError('Failed to fetch'));
    expect(await saveSoloistKey(DEVICE, 'a-key')).toBe('failed');
  });

  it('asks whether the place is in the US, which it takes as not until the server says so', async () => {
    const fetched = answer(200, { us: true });
    expect(await locationInUs(DEVICE)).toBe(true);
    const { path, init } = sent(fetched);
    expect(path).toBe(`${BASE}/location`);
    expect(init).toMatchObject({ method: 'GET', ...AS_OWNER });
    answer(200, LOCATED);
    expect(await locationInUs(DEVICE)).toBe(false);
    refuse('not_at_step');
    expect(await locationInUs(DEVICE)).toBe(false);
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new TypeError('Failed to fetch'));
    expect(await locationInUs(DEVICE)).toBe(false);
  });

  it("posts the phone's position for the postcodes near it, and answers them as the server found them", async () => {
    const fetched = answer(200, POSTCODES_NEAR);
    expect(await postcodesNear(DEVICE, WALWORTH)).toEqual({ kind: 'postcodes', postcodes: POSTCODES_NEAR });
    const { path, body } = sent(fetched);
    // In the body, never in an address.
    expect(path).toBe(`${BASE}/location/near`);
    expect(body).toEqual(WALWORTH);
    // None near, or the lookup down.
    answer(200, []);
    expect(await postcodesNear(DEVICE, WALWORTH)).toEqual({ kind: 'postcodes', postcodes: [] });
    refuse('no_position');
    expect(await postcodesNear(DEVICE, WALWORTH)).toEqual({ kind: 'no_position' });
    refuse('not_at_step');
    expect(await postcodesNear(DEVICE, WALWORTH)).toEqual({ kind: 'not_at_step' });
    answer(502);
    expect(await postcodesNear(DEVICE, WALWORTH)).toEqual({ kind: 'problem', problem: 'unavailable' });
    // Not the contract's list.
    answer(200, { us: false, postcodes: ['SE17 2PU'] });
    expect(await postcodesNear(DEVICE, WALWORTH)).toEqual({ kind: 'problem', problem: 'unavailable' });
    answer(200, ['SE17 2PU', POSTCODES_NEAR[0]]);
    expect(await postcodesNear(DEVICE, WALWORTH)).toEqual({ kind: 'postcodes', postcodes: [POSTCODES_NEAR[0]] });
  });

  it('takes a postcode: the stops near it as the server found them, or it saved at once, or why not', async () => {
    const fetched = answer(200, LONDON_STOPS);
    expect(await findPostcode(DEVICE, 'SE17 2PU')).toEqual({ kind: 'stops', stops: LONDON_STOPS });
    const { path, body } = sent(fetched);
    expect(path).toBe(`${BASE}/location/postcode`);
    // Typed: nothing of where the phone is.
    expect(body).toEqual({ postcode: 'SE17 2PU' });
    answer(200, SAVED_AT_ONCE);
    expect(await findPostcode(DEVICE, '0150')).toEqual({ kind: 'saved', saved: SAVED_AT_ONCE.saved });
    refuse('not_a_postcode');
    expect(await findPostcode(DEVICE, 'nope')).toEqual({ kind: 'problem', problem: 'not_a_postcode', us: false });
    refuse('unknown');
    expect(await findPostcode(DEVICE, '00000')).toEqual({ kind: 'problem', problem: 'unknown', us: true });
    refuse('unavailable');
    expect(await findPostcode(DEVICE, 'SE17 2PU')).toEqual({ kind: 'problem', problem: 'unavailable', us: false });
    // No word on the country, and a 422 that says nothing.
    answer(422, { error: 'unavailable' });
    expect(await findPostcode(DEVICE, 'SE17 2PU')).toEqual({ kind: 'problem', problem: 'unavailable' });
    answer(422);
    expect(await findPostcode(DEVICE, 'SE17 2PU')).toEqual({ kind: 'problem', problem: 'unavailable' });
    refuse('not_at_step');
    expect(await findPostcode(DEVICE, 'SE17 2PU')).toEqual({ kind: 'not_at_step' });
    // Not the contract's answer, which the page couldn't draw.
    answer(200, { saved: null });
    expect(await findPostcode(DEVICE, 'SE17 2PU')).toEqual({ kind: 'problem', problem: 'unavailable' });
    answer(200, BEFORE_THE_CONTRACT);
    expect(await findPostcode(DEVICE, 'SE17 2PU')).toEqual({ kind: 'problem', problem: 'unavailable' });
    answer(500);
    expect(await findPostcode(DEVICE, 'SE17 2PU')).toEqual({ kind: 'problem', problem: 'unavailable' });
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new TypeError('Failed to fetch'));
    expect(await findPostcode(DEVICE, 'SE17 2PU')).toEqual({ kind: 'problem', problem: 'unavailable' });
  });

  it('sends where the phone found itself with a postcode offered near it', async () => {
    const fetched = answer(200, LONDON_STOPS);
    expect(await findPostcode(DEVICE, 'SE17 2PU', PHONE_POSITION)).toEqual({ kind: 'stops', stops: LONDON_STOPS });
    expect(sent(fetched).body).toEqual({ postcode: 'SE17 2PU', phone_position: PHONE_POSITION });
  });

  it("saves the postcode found with the ticked stops' values", async () => {
    const [kennington] = LONDON_STOPS.stations;
    const [westmorelandRoad] = LONDON_STOPS.bus_stops;
    const ticked = [kennington, westmorelandRoad].flatMap(stop => (stop ? [stop.value] : []));
    const fetched = answer(200, SAVED);
    expect(await saveLocation(DEVICE, PLACE, ticked, PHONE_POSITION)).toEqual({ kind: 'saved', saved: SAVED });
    const { path, body } = sent(fetched);
    expect(path).toBe(`${BASE}/location/save`);
    // The contract's own example of a save: the postcode, its position, the phone's, each stop as the config has one.
    expect(body).toEqual(SAVE_REQUEST);
    // A save's refusal says nothing of the country.
    answer(422, { error: 'not_a_postcode' });
    expect(await saveLocation(DEVICE, PLACE, [])).toEqual({ kind: 'problem', problem: 'not_a_postcode' });
    answer(422, { error: 'unavailable' });
    expect(await saveLocation(DEVICE, PLACE, [])).toEqual({ kind: 'problem', problem: 'unavailable' });
    // A body the server doesn't take, such as a stop whose source isn't its id's.
    answer(400, { error: 'invalid' });
    expect(await saveLocation(DEVICE, PLACE, ticked)).toEqual({ kind: 'problem', problem: 'unavailable' });
    refuse('not_at_step');
    expect(await saveLocation(DEVICE, PLACE, [])).toEqual({ kind: 'not_at_step' });
    answer(200, {});
    expect(await saveLocation(DEVICE, PLACE, [])).toEqual({ kind: 'problem', problem: 'unavailable' });
    // Wrapped, as it was before the contract.
    answer(200, { saved: SAVED });
    expect(await saveLocation(DEVICE, PLACE, [])).toEqual({ kind: 'problem', problem: 'unavailable' });
  });

  it('sends no more stops than a save takes', async () => {
    const fetched = answer(200, SAVED);
    const many = Array.from({ length: 12 }, (_, index) => ({ source: 'tfl' as const, id: `stop-${index}` }));
    await saveLocation(DEVICE, PLACE, many);
    expect(sent(fetched).body).toMatchObject({ stops: many.slice(0, 10) });
  });

  it('saves a typed postcode with nothing of where the phone is', async () => {
    const fetched = answer(200, SAVED);
    await saveLocation(DEVICE, PLACE, []);
    expect(sent(fetched).body).not.toHaveProperty('phone_position');
  });

  it("saves the phone's own position, and says what was saved or why not", async () => {
    const fetched = answer(200, POSITION_SAVED);
    expect(await savePosition(DEVICE, WALWORTH)).toEqual({ kind: 'saved', saved: POSITION_SAVED });
    const { path, init, body } = sent(fetched);
    // In the body, never the address.
    expect(path).toBe(`${BASE}/location/position`);
    expect(init).toMatchObject({ method: 'POST', ...AS_OWNER });
    expect(body).toEqual(WALWORTH);

    refuse('no_position');
    expect(await savePosition(DEVICE, WALWORTH)).toEqual({ kind: 'no_position' });
    refuse('no_postcode');
    expect(await savePosition(DEVICE, WALWORTH)).toEqual({ kind: 'no_postcode' });
    refuse('not_at_step');
    expect(await savePosition(DEVICE, WALWORTH)).toEqual({ kind: 'not_at_step' });
    refuse('unavailable');
    expect(await savePosition(DEVICE, WALWORTH)).toMatchObject({ kind: 'problem', problem: 'unavailable' });
    answer(200, {});
    expect(await savePosition(DEVICE, WALWORTH)).toEqual({ kind: 'problem', problem: 'unavailable' });
  });

  it('skips the location', async () => {
    const fetched = answer(204);
    expect(await skipLocation(DEVICE)).toBe(true);
    expect(sent(fetched)).toMatchObject({ path: `${BASE}/location/skip`, body: {} });
    answer(500);
    expect(await skipLocation(DEVICE)).toBe(false);
  });
});
