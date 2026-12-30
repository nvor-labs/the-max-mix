import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SOLOIST_KEY_PAGE } from '../../../shared/src/soloist';
import { deviceSecret } from '../countdown/registration';
import { stubRuntimeConfig } from '../config/runtimeConfig';
import { WINDOW_POLL_MS } from '../utils/kioskWindow';
import { usePhoneSignIn } from './usePhoneSignIn';
import type { PhoneSignInState } from './usePhoneSignIn';
import { useSignInWindow } from './useSignInWindow';

vi.mock('./usePhoneSignIn', () => ({ usePhoneSignIn: vi.fn() }));

const FIRST = 'https://app.countdown.build/spotify/sign-in?id=first';
const LOGIN = { url: 'https://accounts.spotify.com/login', title: 'Log in' };
const fetchMock = vi.fn<typeof fetch>();
/** What the kiosk says is in the window. */
const kiosk: { popup: { url: string; title: string } | null; canOpen: boolean; box: 'email' | 'code' | null } = {
  popup: null,
  canOpen: true,
  box: null
};
const handed = (code: PhoneSignInState['code']) => vi.mocked(usePhoneSignIn).mockReturnValue({ code, error: null });
const pass = (ms = 0) => act(() => vi.advanceTimersByTimeAsync(ms));
/** What the kiosk was asked to do, without the asking where the window stands. */
const posts = () =>
  fetchMock.mock.calls
    .filter(([, init]) => init?.method === 'POST')
    .map(([url, init]) => [new URL(url as string).pathname, JSON.parse(init?.body as string) as object]);

beforeEach(() => {
  vi.useFakeTimers();
  kiosk.popup = null;
  kiosk.canOpen = true;
  kiosk.box = null;
  handed({ pageUrl: FIRST });
  fetchMock.mockReset().mockImplementation(url => {
    const path = new URL(url as string).pathname;
    if (path === '/popup') return Promise.resolve(Response.json(kiosk.popup));
    if (path === '/popup/spotify-login') return Promise.resolve(Response.json({ box: kiosk.box, typed: false }));
    if (path === '/popup/open' && !kiosk.canOpen) return Promise.resolve(new Response(null, { status: 500 }));
    kiosk.popup = path === '/popup/open' ? { url: '', title: '' } : null;
    return Promise.resolve(new Response(null, { status: 204 }));
  });
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('useSignInWindow', () => {
  it('opens the sign-in once there is one, says what is in the window, and closes it at the end', async () => {
    handed('starting');
    const { result, rerender, unmount } = renderHook(() => useSignInWindow(vi.fn()));
    await pass();
    expect(posts()).toEqual([]);
    handed({ pageUrl: FIRST });
    rerender();
    await pass();
    expect(posts()).toEqual([['/popup/open', { url: FIRST }]]);
    expect(result.current.page).toBe('opening');
    kiosk.popup = LOGIN;
    await pass(WINDOW_POLL_MS);
    expect(result.current.page).toBe('https://accounts.spotify.com/login Log in');
    unmount();
    expect(posts().at(-1)).toEqual(['/popup/close', {}]);
  });

  it('has the kiosk type what the phone left into Spotify’s login page alone, and says when that wants a code', async () => {
    stubRuntimeConfig('countdownApi', 'https://api.countdown.build');
    const asked = () => posts().filter(([path]) => path === '/popup/spotify-login');
    const { result } = renderHook(() => useSignInWindow(vi.fn()));
    await pass();
    kiosk.popup = { url: 'https://app.countdown.build/spotify/sign-in', title: 'Sign in' };
    await pass(WINDOW_POLL_MS);
    expect(asked()).toEqual([]);

    kiosk.popup = LOGIN;
    kiosk.box = 'email';
    await pass(WINDOW_POLL_MS);
    expect(asked()).toEqual([
      ['/popup/spotify-login', { server: 'https://api.countdown.build', secret: deviceSecret() }]
    ]);
    expect(result.current.isCodeWanted).toBe(false);
    kiosk.box = 'code';
    await pass(WINDOW_POLL_MS);
    expect(result.current.isCodeWanted).toBe(true);

    kiosk.popup = null;
    await pass(WINDOW_POLL_MS);
    expect(result.current.isCodeWanted).toBe(false);
  });

  it('stays closed once someone closed it, whatever sign-in comes next, until it is opened again', async () => {
    const { result, rerender } = renderHook(() => useSignInWindow(vi.fn()));
    await pass();
    kiosk.popup = null;
    await pass(WINDOW_POLL_MS);
    expect(result.current.page).toBe('closed');
    const second = FIRST.replace('first', 'second');
    handed({ pageUrl: second });
    rerender();
    await pass(WINDOW_POLL_MS);
    expect(posts()).toHaveLength(1);
    act(() => {
      result.current.open();
    });
    await pass();
    expect(result.current.page).toBe('opening');
    expect(posts().at(-1)).toEqual(['/popup/open', { url: second }]);
  });

  it('moves the open window to a new sign-in when the last one lapsed', async () => {
    const { rerender } = renderHook(() => useSignInWindow(vi.fn()));
    await pass();
    const second = FIRST.replace('first', 'second');
    handed({ pageUrl: second });
    rerender();
    await pass();
    expect(posts()).toEqual([
      ['/popup/open', { url: FIRST }],
      ['/popup/open', { url: second }]
    ]);
  });

  it('closes the window and says why when Spotify signed nobody in, until it is opened again', async () => {
    const { result, rerender } = renderHook(() => useSignInWindow(vi.fn()));
    await pass();
    const second = FIRST.replace('first', 'second');
    const error = 'Spotify sign-in was declined.';
    for (const pageUrl of [FIRST, second]) {
      vi.mocked(usePhoneSignIn).mockReturnValue({ code: { pageUrl }, error });
      rerender();
    }
    await pass(WINDOW_POLL_MS);
    expect(result.current).toMatchObject({ page: 'closed', error });
    expect(kiosk.popup).toBeNull();
    expect(posts().filter(([path]) => path === '/popup/open')).toHaveLength(1);
    act(() => {
      result.current.open();
    });
    await pass(WINDOW_POLL_MS);
    expect(posts().at(-1)).toEqual(['/popup/open', { url: second }]);
    expect(kiosk.popup).not.toBeNull();
  });

  it('goes on once someone is signed in, leaving the window open and signed in for the key', async () => {
    const onSignedIn = vi.fn();
    renderHook(() => useSignInWindow(onSignedIn));
    await pass();
    vi.mocked(usePhoneSignIn).mock.lastCall?.[0]();
    await pass();
    expect(onSignedIn).toHaveBeenCalledTimes(1);
    // The window is not sent to the key page; it stays signed in so the key can be read in its background.
    expect(
      posts().some(([path, body]) => path === '/popup/open' && (body as { url?: string }).url === SOLOIST_KEY_PAGE)
    ).toBe(false);
  });

  it('is closed when the kiosk can not open one, or there is no sign-in to be had', async () => {
    kiosk.canOpen = false;
    const { result, rerender } = renderHook(() => useSignInWindow(vi.fn()));
    await pass();
    expect(result.current.page).toBe('closed');
    handed('unavailable');
    rerender();
    expect(result.current.page).toBe('closed');
  });
});
