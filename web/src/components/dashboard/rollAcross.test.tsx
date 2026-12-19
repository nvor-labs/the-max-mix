import { act, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ROLL_ACROSS_EVERY_MS, useRollAcross } from './rollAcross';

function Line({ enabled }: Readonly<{ enabled?: boolean }>) {
  const ref = useRollAcross(enabled);
  return (
    <strong>
      <span ref={ref}>Harrow &amp; Wealdstone</span>
    </strong>
  );
}

const animate = vi.fn(() => ({ cancel: vi.fn(), onfinish: null }));
const run = () =>
  act(() => {
    vi.advanceTimersByTime(ROLL_ACROSS_EVERY_MS);
  });

beforeEach(() => {
  vi.useFakeTimers();
  animate.mockClear();
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: false, media: query }));
  Object.defineProperties(HTMLElement.prototype, {
    animate: { value: animate, configurable: true },
    scrollWidth: { get: () => 260, configurable: true },
    clientWidth: { get: () => 200, configurable: true }
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  for (const key of ['animate', 'scrollWidth', 'clientWidth']) Reflect.deleteProperty(HTMLElement.prototype, key);
  delete document.body.dataset['asleep'];
});

describe('useRollAcross', () => {
  it('leaves the line still, measuring nothing, while the screen sleeps, and rolls it again once awake', () => {
    render(<Line />);
    document.body.dataset['asleep'] = '';
    const measured = vi.spyOn(HTMLElement.prototype, 'scrollWidth', 'get');
    run();
    expect(measured).not.toHaveBeenCalled();
    expect(animate).not.toHaveBeenCalled();
    delete document.body.dataset['asleep'];
    run();
    expect(animate).toHaveBeenCalledOnce();
  });

  it('keeps no clock running when not enabled', () => {
    render(<Line enabled={false} />);
    expect(vi.getTimerCount()).toBe(0);
  });
});
