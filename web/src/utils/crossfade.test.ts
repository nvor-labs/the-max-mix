import { afterEach, describe, expect, it, vi } from 'vitest';
import { crossfade, flyAcross } from './crossfade';

const askForLessMotion = (reduce: boolean) =>
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: reduce && query.includes('reduce') }));

describe('crossfade', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    Reflect.deleteProperty(document, 'startViewTransition');
  });

  it('runs the change as a view transition', () => {
    askForLessMotion(false);
    const start = vi.fn((callback: () => void) => {
      callback();
      return { finished: Promise.resolve() };
    });
    Object.assign(document, { startViewTransition: start });
    const update = vi.fn();
    crossfade(update);
    expect(start).toHaveBeenCalledOnce();
    expect(update).toHaveBeenCalledOnce();
  });

  it('marks the page as changing tab while the fade runs, so the tab bar morphs, and only the latest fade unmarks it', async () => {
    askForLessMotion(false);
    const ends: (() => void)[] = [];
    Object.assign(document, {
      startViewTransition: (callback: () => void) => {
        callback();
        return {
          finished: new Promise<void>(resolve => {
            ends.push(resolve);
          })
        };
      }
    });
    crossfade(() => {});
    expect(document.documentElement).toHaveAttribute('data-tab-change');
    // A quick second tap starts the next fade, which cuts the first short.
    crossfade(() => {});
    ends[0]?.();
    await Promise.resolve();
    await Promise.resolve();
    expect(document.documentElement).toHaveAttribute('data-tab-change');
    ends[1]?.();
    await Promise.resolve();
    await Promise.resolve();
    expect(document.documentElement).not.toHaveAttribute('data-tab-change');
  });

  it('changes at once, with no fade, when less motion is asked for (as in the e2e tests)', () => {
    askForLessMotion(true);
    const start = vi.fn();
    Object.assign(document, { startViewTransition: start });
    const update = vi.fn();
    crossfade(update);
    expect(start).not.toHaveBeenCalled();
    expect(update).toHaveBeenCalledOnce();
  });

  it('changes at once where the browser has no view transitions', () => {
    askForLessMotion(false);
    const update = vi.fn();
    crossfade(update);
    expect(update).toHaveBeenCalledOnce();
  });
});

const nameOf = (element: HTMLElement) => element.style.viewTransitionName;

describe('flyAcross', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    Reflect.deleteProperty(document, 'startViewTransition');
  });

  it('takes the name off both ends, without an unhandled rejection, when the fly is cut short', async () => {
    askForLessMotion(false);
    const source = document.createElement('div');
    const target = document.createElement('div');
    Object.assign(document, {
      startViewTransition: (callback: () => void) => {
        callback();
        // Chromium rejects `finished` when a fly is aborted, as by the next one starting.
        return { finished: Promise.reject(new DOMException('Transition was skipped', 'AbortError')) };
      }
    });
    flyAcross(
      'cover',
      () => source,
      () => target,
      () => {}
    );
    await new Promise(resolve => setTimeout(resolve, 0));
    // jsdom has no view-transition-name, so toHaveStyle cannot see it; the property set is read back as it is.
    expect(nameOf(source)).toBe('');
    expect(nameOf(target)).toBe('');
  });

  it('leaves the next fly its names when it cuts this one short', async () => {
    askForLessMotion(false);
    // As Chromium does: the update runs once the old screen is snapshotted, and a new start skips the fly before it,
    // running its update at once and rejecting its `finished`.
    let pending: { callback: () => void; resolve: () => void; reject: (error: unknown) => void } | null = null;
    Object.assign(document, {
      startViewTransition: (callback: () => void) => {
        const skipped = pending;
        pending = null;
        skipped?.callback();
        skipped?.reject(new DOMException('Transition was skipped', 'AbortError'));
        const finished = new Promise<void>((resolve, reject) => {
          pending = { callback, resolve, reject };
        });
        return { finished };
      }
    });
    const [a, b, c] = [document.createElement('div'), document.createElement('div'), document.createElement('div')];
    const named = () => [a, b, c].filter(element => nameOf(element) === 'cover');
    const updates: string[] = [];

    flyAcross(
      'cover',
      () => a,
      () => b,
      () => {
        updates.push('first');
      }
    );
    flyAcross(
      'cover',
      () => b,
      () => c,
      () => {
        updates.push('second');
      }
    );
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(named()).toEqual([b]);

    const second = pending as { callback: () => void; resolve: () => void } | null;
    second?.callback();
    expect(named()).toEqual([c]);
    second?.resolve();
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(named()).toEqual([]);
    expect(updates).toEqual(['first', 'second']);
  });
});
