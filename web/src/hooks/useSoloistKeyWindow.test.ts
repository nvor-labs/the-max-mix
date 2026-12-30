import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { SOLOIST_KEY_PAGE } from '../../../shared/src/soloist';
import { WINDOW_POLL_MS } from '../utils/kioskWindow';
import { SAVE_RETRY_MS, useSoloistKeyWindow } from './useSoloistKeyWindow';

const API = 'https://api.countdown.build';
vi.mock('../countdown/registration', () => ({ deviceSecret: () => 'a-secret' }));
vi.mock('../countdown/server', () => ({ countdownApi: () => 'https://api.countdown.build' }));

const DASHBOARD = { url: SOLOIST_KEY_PAGE, title: 'Soloist' };
const fetchMock = vi.fn<typeof fetch>();
/** What is in the window, and what comes of looking for the key there. */
const kiosk: { popup: typeof DASHBOARD | null; key: string } = { popup: DASHBOARD, key: 'none' };
const pass = (ms = 0) => act(() => vi.advanceTimersByTimeAsync(ms));
const posts = (path: string) =>
  fetchMock.mock.calls
    .filter(([url]) => new URL(url as string).pathname === path)
    .map(([, init]) => JSON.parse(init?.body as string) as object);

beforeEach(() => {
  vi.useFakeTimers();
  Object.assign(kiosk, { popup: DASHBOARD, key: 'none' });
  fetchMock.mockReset().mockImplementation(url => {
    const path = new URL(url as string).pathname;
    if (path === '/popup') return Promise.resolve(Response.json(kiosk.popup));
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

it('takes up the window the sign-in left open, and has the key saved once it is there', async () => {
  const { result } = renderHook(() => useSoloistKeyWindow());
  await pass();
  expect(result.current.page).toBe(`${SOLOIST_KEY_PAGE} Soloist`);
  expect(posts('/popup/open')).toEqual([]);
  expect(posts('/popup/soloist-key')).toEqual([{ server: API, secret: 'a-secret' }]);
  kiosk.key = 'saved';
  await pass(WINDOW_POLL_MS);
  expect(result.current.page).toBe('opening');
  const asked = fetchMock.mock.calls.length;
  await pass(WINDOW_POLL_MS * 3);
  expect(fetchMock).toHaveBeenCalledTimes(asked);
});

it('says when the key could not be saved, and tries again', async () => {
  kiosk.key = 'failed';
  const { result } = renderHook(() => useSoloistKeyWindow());
  await pass();
  expect(result.current.hasFailed).toBe(true);
  await pass(SAVE_RETRY_MS - 1);
  expect(posts('/popup/soloist-key')).toHaveLength(1);
  kiosk.key = 'saved';
  await pass(1);
  expect(result.current).toMatchObject({ hasFailed: false, page: 'opening' });
});

it('opens a window only when asked, with none there', async () => {
  kiosk.popup = null;
  const { result } = renderHook(() => useSoloistKeyWindow());
  await pass(WINDOW_POLL_MS * 2);
  expect(result.current.page).toBe('closed');
  expect(posts('/popup/open')).toEqual([]);
  act(() => {
    result.current.open();
  });
  await pass();
  expect(posts('/popup/open')).toEqual([{ url: SOLOIST_KEY_PAGE }]);
  expect(result.current.page).toBe(`${SOLOIST_KEY_PAGE} Soloist`);
});
