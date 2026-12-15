import { useEffect, useRef } from 'react';

// Input that counts as someone using the screen. Capture phase, so nothing in the page can hide it.
const ACTIVITY_EVENTS = ['pointerdown', 'keydown', 'wheel'] as const;

/** How long the kiosk waits, untouched with nothing playing, before it switches to the Dashboard. */
export const IDLE_DASHBOARD_MS = 60_000;

/**
 * Calls `onIdle` once nobody has touched the screen for `idleMs` while `busy` (music playing) is false. A touch, or
 * `busy` turning true, starts the countdown again. Does nothing when not `enabled`.
 */
export function useIdle({
  enabled,
  busy,
  idleMs,
  onIdle
}: Readonly<{ enabled: boolean; busy: boolean; idleMs: number; onIdle: () => void }>) {
  const onIdleRef = useRef(onIdle);
  useEffect(() => {
    onIdleRef.current = onIdle;
  }, [onIdle]);

  // A touch starts the countdown again by setting its timer afresh, without drawing the app again.
  useEffect(() => {
    if (!enabled || busy) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const start = () => {
      clearTimeout(timer);
      timer = setTimeout(() => onIdleRef.current(), idleMs);
    };
    start();
    for (const type of ACTIVITY_EVENTS) window.addEventListener(type, start, { capture: true, passive: true });
    return () => {
      clearTimeout(timer);
      for (const type of ACTIVITY_EVENTS) window.removeEventListener(type, start, { capture: true });
    };
  }, [enabled, busy, idleMs]);
}
