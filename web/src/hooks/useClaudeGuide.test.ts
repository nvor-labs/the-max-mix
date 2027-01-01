import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { stubRuntimeConfig } from '../config/runtimeConfig';
import { deferred } from '../test/deferred';
import { SETTLE_MS, UNREGISTERED_RETRY_MS, useClaudeGuide } from './useClaudeGuide';

const fetchMock = vi.fn<typeof fetch>();
const says = (say: string, chips: string[] = []) => Promise.resolve(Response.json({ say, chips }));
const SERVER = 'https://api.countdown.build';
/** What the kiosk's service was asked, in order, each with where the kiosk is registered. */
const turns = () =>
  fetchMock.mock.calls.map(([, init]) => {
    const { server, secret, ...turn } = JSON.parse(init?.body as string) as Record<string, unknown>;
    expect(server).toBe(SERVER);
    expect(secret).toMatch(/^[0-9a-f]{64}$/);
    return turn;
  });
const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
const follow = (first: string | null, isNew = false) =>
  renderHook(({ scene }: { scene: string | null }) => useClaudeGuide(scene, isNew), {
    initialProps: { scene: first }
  });

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('fetch', fetchMock.mockReset());
  stubRuntimeConfig('countdownApi', SERVER);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('useClaudeGuide', () => {
  it('says what to do on each page once it has settled, and starts a conversation only once', async () => {
    fetchMock.mockImplementationOnce(() => says('Scan it.')).mockImplementationOnce(() => says('Now Spotify.'));
    const { result, rerender } = follow('account', true);
    expect(result.current.state).toBe('thinking');
    expect(fetchMock).not.toHaveBeenCalled();
    await wait(SETTLE_MS);
    expect(result.current).toMatchObject({ state: 'talking', reply: { say: 'Scan it.' } });

    // A page that only waits says nothing, and one that lasts a moment is never shown to Claude.
    rerender({ scene: null });
    await wait(SETTLE_MS);
    rerender({ scene: 'passing' });
    rerender({ scene: 'spotify' });
    await wait(SETTLE_MS);
    expect(result.current.reply?.say).toBe('Now Spotify.');
    expect(turns()).toEqual([{ start: true }, {}]);
  });

  it('passes on what the person said', async () => {
    fetchMock.mockImplementationOnce(() => says('Scan it.')).mockImplementationOnce(() => says('Hold it closer.'));
    const { result } = follow('account');
    await wait(SETTLE_MS);
    act(() => result.current.answer('It won’t scan'));
    await wait(0);
    expect(result.current.reply?.say).toBe('Hold it closer.');
    expect(turns()).toEqual([{}, { said: 'It won’t scan' }]);
  });

  it('drops what is said about a page that is gone', async () => {
    const late = deferred<Response>();
    fetchMock.mockReturnValueOnce(late.promise).mockImplementationOnce(() => says('New page.'));
    const { result, rerender } = follow('account');
    await wait(SETTLE_MS);
    rerender({ scene: 'spotify' });
    await wait(SETTLE_MS);
    late.resolve(Response.json({ say: 'Old page.', chips: [] }));
    await wait(0);
    expect(result.current.reply?.say).toBe('New page.');
  });

  it('sleeps when Claude can’t be reached, and asks again when woken', async () => {
    fetchMock
      .mockRejectedValueOnce(new Error('no service'))
      .mockResolvedValueOnce(new Response(null, { status: 502 }))
      .mockImplementationOnce(() => says('Morning.'));
    const { result } = follow('account', true);
    await wait(SETTLE_MS);
    expect(result.current.state).toBe('asleep');
    act(() => result.current.wake());
    await wait(0);
    expect(result.current.state).toBe('asleep');
    act(() => result.current.wake());
    await wait(0);
    expect(result.current).toMatchObject({ state: 'talking', reply: { say: 'Morning.' } });
    // The conversation starts with the first turn that got through.
    expect(turns()).toEqual([{ start: true }, { start: true }, { start: true }]);
  });

  it('asks again while countdown-server does not know the kiosk yet', async () => {
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 409 })).mockImplementationOnce(() => says('Scan it.'));
    const { result } = follow('account', true);
    await wait(SETTLE_MS);
    expect(result.current.state).toBe('thinking');
    await wait(UNREGISTERED_RETRY_MS);
    expect(result.current.reply?.say).toBe('Scan it.');
    expect(turns()).toEqual([{ start: true }, { start: true }]);
  });
});
