import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { stubRuntimeConfig } from '../config/runtimeConfig';
import { peopleOnKiosk } from '../spotify/auth';
import { getClientId } from '../spotify/settings';
import { KIOSK_SERVICE } from '../utils/kioskService';
import { finishSetup, isSetupAgain, needsSetup, setupVerifier } from './registration';
import { setUpAgain } from './setUpAgain';

const PHONE = '1C:3C:78:F2:61:1D';

/** The Pi's service, which takes everything, and countdown-server, which answers a report with `status`. */
function answers(status = 200) {
  const reports: unknown[] = [];
  const posts: [path: string, body: unknown][] = [];
  const fetch = async (input: string | URL | Request, init?: RequestInit) => {
    const request = new Request(input, init);
    const { origin, pathname } = new URL(request.url);
    if (origin === KIOSK_SERVICE) {
      if (request.method === 'POST') posts.push([pathname, await request.json()]);
      return new Response(null, { status: request.method === 'POST' ? 204 : 404 });
    }
    reports.push(await request.json());
    return Response.json({ step: 'spotify' }, { status });
  };
  vi.stubGlobal('fetch', vi.fn(fetch));
  return { reports, posts };
}

function signIn(activeId: string | null = 'max') {
  const person = (spotifyId: string, phoneAddress: string) => ({
    spotifyId,
    name: spotifyId,
    imageUrl: '',
    refreshToken: 'r',
    phoneAddress
  });
  localStorage.setItem(
    'maxmix.people',
    JSON.stringify({ clientId: getClientId(), activeId, people: [person('max', PHONE), person('ola', '')] })
  );
}

beforeEach(() => {
  localStorage.clear();
  history.replaceState(null, '', '/?kiosk=1');
  stubRuntimeConfig('countdownApi', 'https://api.countdown.build');
  stubRuntimeConfig('countdownServer', 'https://countdown.build');
  localStorage.setItem('maxmix.deviceSecret', 'secret');
  localStorage.setItem('maxmix.deviceId', 'device');
  finishSetup();
  signIn();
});

afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.clear();
  history.replaceState(null, '', '/');
});

describe('setUpAgain', () => {
  it('from Spotify, forgets who is signed in and asks for a sign-in with a new verifier', async () => {
    const { reports, posts } = answers();
    localStorage.setItem('maxmix.setupVerifier', 'from-before');
    expect(await setUpAgain('spotify')).toBe(true);
    expect(reports).toEqual([
      {
        finished: false,
        spotify_signed_in: false,
        soloist_signed_in: false,
        phone_paired: false,
        spotify: {
          client_id: getClientId(),
          code_challenge: expect.stringMatching(/^[\w-]{43}$/) as string,
          scope: expect.any(String) as string
        }
      }
    ]);
    expect(setupVerifier()).not.toBe('from-before');
    expect(peopleOnKiosk()).toMatchObject([{ spotifyId: 'ola', active: false }]);
    expect(posts).toContainEqual(['/bluetooth/remove', { address: PHONE }]);
    expect(posts).toContainEqual(['/soloist/forget', { person: 'max' }]);
    expect([needsSetup(), isSetupAgain()]).toEqual([true, true]);
  });

  it('from the pick in Spotify, forgets Soloist’s session and the phone, and leaves the person signed in', async () => {
    const { reports, posts } = answers();
    expect(await setUpAgain('soloist_sign_in')).toBe(true);
    expect(reports).toEqual([{ finished: false, soloist_signed_in: false, phone_paired: false }]);
    expect(peopleOnKiosk()[0]).toMatchObject({ spotifyId: 'max', active: true, signedIn: true, phoneAddress: '' });
    expect(new Set(posts.map(([path]) => path))).toEqual(new Set(['/bluetooth/remove', '/soloist/forget']));
  });

  it('from the phone, forgets the phone alone', async () => {
    const { reports, posts } = answers();
    expect(await setUpAgain('presence')).toBe(true);
    expect(reports).toEqual([{ finished: false, phone_paired: false }]);
    expect(peopleOnKiosk()[0]).toMatchObject({ active: true, phoneAddress: '' });
    expect(posts).toEqual([['/bluetooth/remove', { address: PHONE }]]);
  });

  it('starts at Spotify with nobody signed in', async () => {
    const { reports } = answers();
    signIn(null);
    expect(await setUpAgain('presence')).toBe(true);
    expect(reports).toMatchObject([{ spotify_signed_in: false }]);
  });

  it('changes nothing when countdown-server does not answer', async () => {
    const { posts } = answers(500);
    expect(await setUpAgain('spotify')).toBe(false);
    expect(peopleOnKiosk()[0]).toMatchObject({ active: true, phoneAddress: PHONE });
    expect(posts).toEqual([]);
    expect(needsSetup()).toBe(false);
  });
});
