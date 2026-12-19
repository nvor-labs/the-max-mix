import { useLayoutEffect, useSyncExternalStore } from 'react';

/** How often a playing position moves on between reports. */
const TICK_MS = 1000;

/** A playing position, in the player's unit, read and followed without React's state. */
export interface PositionStore {
  get: () => number;
  subscribe: (listener: () => void) => () => void;
}

/**
 * A position kept outside React's state: it moves on while something plays, and only the components that show it
 * (usePosition) are drawn again, not the whole app around the player.
 */
export function createPositionStore(): PositionStore & { set: (next: number) => void } {
  let value = 0;
  const listeners = new Set<() => void>();
  return {
    get: () => value,
    set: (next: number) => {
      if (next === value) return;
      value = next;
      for (const listener of listeners) listener();
    },
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    }
  };
}

const stopNothing = () => {};
const unfollowed = () => stopNothing;

/**
 * Where `store` is: drawn again each time it moves while `live`, else read as of each time the component draws (as on
 * a clock of its own, or out of sight).
 */
export function usePosition(store: PositionStore, live = true): number {
  return useSyncExternalStore(live ? store.subscribe : unfollowed, store.get);
}

/**
 * Keeps `store` at `positionAt(now)`: at once whenever `positionAt` changes (before the screen is painted, so nothing
 * shows the old one), then every TICK_MS while `running`.
 */
export function useMovingPosition(
  store: ReturnType<typeof createPositionStore>,
  positionAt: (now: number) => number,
  running: boolean
): void {
  useLayoutEffect(() => {
    const tick = () => store.set(positionAt(Date.now()));
    tick();
    if (!running) return;
    const timer = setInterval(tick, TICK_MS);
    return () => clearInterval(timer);
  }, [store, positionAt, running]);
}
