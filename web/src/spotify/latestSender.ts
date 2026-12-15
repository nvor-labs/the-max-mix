/**
 * Sends only the latest of a quick run of values, as a slider gives while it is dragged: the first at once, then at most
 * one every `gapMs`, never two at once, and always the last value given. Each `push` resolves with whether the send
 * that carried its value (or a later one that replaced it) worked. `onIdle` runs once a send has finished and nothing
 * waits to follow it, so the caller can read the state once after the drag instead of after every step.
 */
export interface LatestSender<T> {
  push: (value: T) => Promise<boolean>;
  /**
   * Drops a value still waiting (it resolves false) and the timer, and keeps a send already under way from calling
   * `onIdle`; for unmounting. Values pushed after it are sent as before.
   */
  cancel: () => void;
}

export function createLatestSender<T>(
  send: (value: T) => Promise<boolean>,
  gapMs: number,
  onIdle?: () => void
): LatestSender<T> {
  let pending: { value: T; resolvers: ((ok: boolean) => void)[] } | null = null;
  let inFlight = false;
  let lastSentAt = -Infinity;
  let timer: ReturnType<typeof setTimeout> | undefined;
  // Bumped by cancel, so a send that started before it does not call onIdle when it finishes.
  let epoch = 0;

  const pump = () => {
    if (inFlight || !pending || timer !== undefined) return;
    const wait = lastSentAt + gapMs - Date.now();
    if (wait > 0) {
      timer = setTimeout(() => {
        timer = undefined;
        pump();
      }, wait);
      return;
    }
    const { value, resolvers } = pending;
    pending = null;
    inFlight = true;
    lastSentAt = Date.now();
    const sentIn = epoch;
    void send(value)
      .catch(() => false)
      .then(ok => {
        inFlight = false;
        for (const resolve of resolvers) resolve(ok);
        if (pending) pump();
        else if (timer === undefined && sentIn === epoch) onIdle?.();
      });
  };

  return {
    push: value =>
      new Promise<boolean>(resolve => {
        if (pending) {
          pending.value = value;
          pending.resolvers.push(resolve);
        } else pending = { value, resolvers: [resolve] };
        pump();
      }),
    cancel: () => {
      epoch += 1;
      clearTimeout(timer);
      timer = undefined;
      const waiting = pending?.resolvers ?? [];
      for (const resolve of waiting) resolve(false);
      pending = null;
    }
  };
}
