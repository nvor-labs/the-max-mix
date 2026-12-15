import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { deferred } from '../test/deferred';
import { createLatestSender } from './latestSender';

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('createLatestSender', () => {
  it('says it is idle once the last send has finished', async () => {
    const send = vi.fn(() => Promise.resolve(true));
    const onIdle = vi.fn();
    const sender = createLatestSender(send, 100, onIdle);
    await expect(sender.push(1)).resolves.toBe(true);
    expect(onIdle).toHaveBeenCalledOnce();
  });

  it('says nothing once cancelled, though a send was still under way', async () => {
    const answer = deferred<boolean>();
    const onIdle = vi.fn();
    const sender = createLatestSender(() => answer.promise, 100, onIdle);
    const sent = sender.push(1);
    sender.cancel();
    answer.resolve(true);
    // The send went, so whoever waits for it hears so.
    await expect(sent).resolves.toBe(true);
    expect(onIdle).not.toHaveBeenCalled();
  });

  it('works again after a cancel, as React runs an effect twice in development', async () => {
    const answer = deferred<boolean>();
    const send = vi.fn().mockReturnValueOnce(answer.promise).mockResolvedValue(true);
    const onIdle = vi.fn();
    const sender = createLatestSender(send, 100, onIdle);
    const first = sender.push(1);
    sender.cancel();
    const second = sender.push(2);
    answer.resolve(true);
    await expect(first).resolves.toBe(true);
    expect(onIdle).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(100);
    await expect(second).resolves.toBe(true);
    expect(send).toHaveBeenLastCalledWith(2);
    expect(onIdle).toHaveBeenCalledOnce();
  });
});
