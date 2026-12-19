import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SHUTDOWN_MS, stopThenExit } from './shutdown.ts';

describe('stopThenExit', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(console, 'warn').mockReturnValue();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('exits once everything has stopped', async () => {
    const order: string[] = [];
    await stopThenExit(
      async () => {
        await Promise.resolve();
        order.push('stopped');
      },
      () => {
        order.push('exit');
      }
    );
    expect(order).toEqual(['stopped', 'exit']);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('exits even when stopping fails', async () => {
    const exit = vi.fn();
    await stopThenExit(() => Promise.reject(new Error('nmcli is gone')), exit);
    expect(exit).toHaveBeenCalledOnce();
  });

  it('exits at the deadline when stopping takes too long', async () => {
    const exit = vi.fn();
    void stopThenExit(() => new Promise(() => undefined), exit);
    await vi.advanceTimersByTimeAsync(SHUTDOWN_MS - 1);
    expect(exit).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(exit).toHaveBeenCalledOnce();
  });
});
