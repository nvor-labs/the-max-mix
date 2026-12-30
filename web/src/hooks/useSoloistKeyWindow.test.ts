import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { SOLOIST_KEY_PAGE } from '../../../shared/src/soloist';
import { WINDOW_POLL_MS } from '../utils/kioskWindow';
import type { KeyResult } from '../utils/kioskWindow';
import { BACKGROUND_TRIES, SAVE_RETRY_MS, useSoloistKeyWindow } from './useSoloistKeyWindow';

const API = 'https://api.countdown.build';
vi.mock('../countdown/registration', () => ({ deviceSecret: () => 'a-secret' }));
vi.mock('../countdown/server', () => ({ countdownApi: () => 'https://api.countdown.build' }));

const DASHBOARD = { url: SOLOIST_KEY_PAGE, title: 'Soloist' };
const fetchMock = vi.fn<typeof fetch>();
/** What the background read answers, what is in the window once surfaced, and what saving its page's key answers. */
const kiosk: { background: KeyResult; popup: typeof DASHBOARD | null; key: KeyResult } = {
  background: 'none',
  popup: DASHBOARD,
  key: 'none'
};
const pass = (ms = 0) => act(() => vi.advanceTimersByTimeAsync(ms));
const posts = (path: string) =>
  fetchMock.mock.calls
    .filter(([url]) => new URL(url as string).pathname === path)
    .map(([, init]) => JSON.parse(init?.body as string) as object);

beforeEach(() => {
  vi.useFakeTimers();
  Object.assign(kiosk, { background: 'none', popup: DASHBOARD, key: 'none' });
  fetchMock.mockReset().mockImplementation(url => {
    const path = new URL(url as string).pathname;
    if (path === '/popup') return Promise.resolve(Response.json(kiosk.popup));
    if (path === '/popup/soloist-key/background') return Promise.resolve(Response.json({ key: kiosk.background }));
    if (path === '/popup/soloist-key') return Promise.resolve(Response.json({ key: kiosk.key }));
    kiosk.popup = DASHBOARD;
    return Promise.resolve(new Response(null, { status: 204 }));
  });
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('reads the key in the background and has it saved, with no window shown', async () => {
  const { result } = renderHook(() => useSoloistKeyWindow());
  await pass();
  expect(result.current.isBackground).toBe(true);
  expect(posts('/popup/soloist-key/background')).toEqual([{ server: API, secret: 'a-secret' }]);
  expect(posts('/popup/open')).toEqual([]);
  kiosk.background = 'saved';
  await pass(WINDOW_POLL_MS);
  expect(result.current.page).toBe('opening');
  expect(posts('/popup/open')).toEqual([]);
  const asked = fetchMock.mock.calls.length;
  await pass(WINDOW_POLL_MS * 3);
  expect(fetchMock).toHaveBeenCalledTimes(asked);
});

it('says when the background read could not save the key, and tries again', async () => {
  kiosk.background = 'failed';
  const { result } = renderHook(() => useSoloistKeyWindow());
  await pass();
  expect(result.current).toMatchObject({ hasFailed: true, isBackground: true });
  await pass(SAVE_RETRY_MS - 1);
  expect(posts('/popup/soloist-key/background')).toHaveLength(1);
  kiosk.background = 'saved';
  await pass(1);
  expect(result.current).toMatchObject({ hasFailed: false, page: 'opening' });
});

it('surfaces the window when no key comes in the background, then saves the one its page shows', async () => {
  const { result } = renderHook(() => useSoloistKeyWindow());
  await pass();
  await pass(WINDOW_POLL_MS * (BACKGROUND_TRIES - 2));
  expect(posts('/popup/open')).toEqual([]);
  expect(result.current.isBackground).toBe(true);
  await pass(WINDOW_POLL_MS);
  expect(posts('/popup/open')).toEqual([{ url: SOLOIST_KEY_PAGE }]);
  await pass();
  expect(result.current).toMatchObject({ isBackground: false, page: `${SOLOIST_KEY_PAGE} Soloist` });
  kiosk.key = 'saved';
  await pass(WINDOW_POLL_MS);
  expect(result.current.page).toBe('opening');
});

it('surfaces the window when asked', async () => {
  const { result } = renderHook(() => useSoloistKeyWindow());
  await pass();
  act(() => {
    result.current.open();
  });
  await pass();
  expect(posts('/popup/open')).toEqual([{ url: SOLOIST_KEY_PAGE }]);
  expect(result.current).toMatchObject({ isBackground: false, page: `${SOLOIST_KEY_PAGE} Soloist` });
});
