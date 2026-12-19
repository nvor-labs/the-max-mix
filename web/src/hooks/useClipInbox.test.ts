import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clipInbox, deleteClip, markClipHeard } from '../countdown/clips';
import type { InboxClip } from '../countdown/clips';
import { CLIP_INBOX_POLL_MS, useClipInbox } from './useClipInbox';

vi.mock('../countdown/clips', () => ({
  clipInbox: vi.fn(),
  markClipHeard: vi.fn(() => Promise.resolve(true)),
  deleteClip: vi.fn(() => Promise.resolve(true))
}));

const clip = (id: string, heard: boolean): InboxClip => ({
  id,
  from: { deviceId: 'kitchen', name: 'Kitchen' },
  kind: 'audio',
  durationMs: 8000,
  sentAt: '2026-11-29T17:45:00Z',
  expiresAt: '2026-12-06T17:45:00Z',
  heard
});

const settle = () => act(() => vi.advanceTimersByTimeAsync(0));

beforeEach(() => {
  vi.useFakeTimers();
  localStorage.clear();
  vi.mocked(clipInbox).mockResolvedValue([clip('a', false), clip('b', true), clip('c', false)]);
});

afterEach(() => {
  vi.useRealTimers();
});

describe('useClipInbox', () => {
  it('reads the inbox, counts the new ones, and reads it again every half minute', async () => {
    const { result } = renderHook(() => useClipInbox(true, false));
    expect(result.current.available).toBe(false);
    await settle();
    expect(result.current.available).toBe(true);
    expect(result.current.unread).toBe(2);
    expect(localStorage.getItem('maxmix.clipsAvailable')).toBe('1');
    vi.mocked(clipInbox).mockResolvedValue([clip('a', true)]);
    await act(() => vi.advanceTimersByTimeAsync(CLIP_INBOX_POLL_MS));
    expect(result.current.unread).toBe(0);
    expect(clipInbox).toHaveBeenCalledTimes(2);
  });

  it('marks heard and deletes here at once and on the server; a deleted one stays gone', async () => {
    const { result } = renderHook(() => useClipInbox(true, false));
    await settle();
    act(() => result.current.markHeard('a'));
    expect(result.current.unread).toBe(1);
    expect(markClipHeard).toHaveBeenCalledWith('a');
    act(() => result.current.remove('c'));
    expect(result.current.clips?.map(item => item.id)).toEqual(['a', 'b']);
    expect(deleteClip).toHaveBeenCalledWith('c');
    act(() => result.current.refresh());
    await settle();
    expect(result.current.clips?.map(item => item.id)).toEqual(['a', 'b']);
  });

  it('has no tab when the server has no clips for it, and keeps the last answer when there is none', async () => {
    localStorage.setItem('maxmix.clipsAvailable', '1');
    vi.mocked(clipInbox).mockResolvedValue(null);
    const { result, rerender } = renderHook(({ open }) => useClipInbox(true, open), { initialProps: { open: false } });
    await settle();
    expect(result.current.available).toBe(true);
    expect(result.current.clips).toBeNull();
    vi.mocked(clipInbox).mockResolvedValue('off');
    rerender({ open: true });
    await settle();
    expect(result.current.available).toBe(false);
    expect(localStorage.getItem('maxmix.clipsAvailable')).toBeNull();
  });

  it('stops reading while paused, keeping what it has, and reads at once when it carries on', async () => {
    const { result, rerender } = renderHook(({ paused }) => useClipInbox(true, false, paused), {
      initialProps: { paused: false }
    });
    await settle();
    rerender({ paused: true });
    await act(() => vi.advanceTimersByTimeAsync(CLIP_INBOX_POLL_MS * 4));
    expect(clipInbox).toHaveBeenCalledOnce();
    expect(result.current.available).toBe(true);
    expect(result.current.unread).toBe(2);
    rerender({ paused: false });
    await settle();
    expect(clipInbox).toHaveBeenCalledTimes(2);
  });

  it('asks nothing while disabled', async () => {
    localStorage.setItem('maxmix.clipsAvailable', '1');
    const { result } = renderHook(() => useClipInbox(false, true));
    await settle();
    expect(clipInbox).not.toHaveBeenCalled();
    expect(result.current.available).toBe(false);
  });
});
