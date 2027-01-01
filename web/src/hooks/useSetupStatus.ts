import { useCallback, useEffect, useRef, useState } from 'react';
import type { SetupReport, SetupStatus } from 'countdown-api';
import { sendSetupReport, setupStart, setupStatus } from '../countdown/registration';

/** How often the kiosk asks where its setup stands, so it shows the step the owner's phone is on. */
export const SETUP_POLL_MS = 2000;

/** The kiosk's setup as countdown-server follows it. */
export interface SetupFollowing {
  /** Where the setup stands: undefined until the server has said. */
  status: SetupStatus | undefined;
  /**
   * Tells the server something of the kiosk's own setup, again every couple of seconds until it has answered. Resolves
   * true once it has, and false when the hook is gone first. With a `signal` it is told once, and false is no answer.
   */
  report: (report: SetupReport, signal?: AbortSignal) => Promise<boolean>;
}

const wait = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

/**
 * Where the kiosk's setup stands on countdown-server, asked every couple of seconds while `isRunning` (the wizard is up
 * and the kiosk is on a network). A kiosk the server has no setup for sends its first report (setupStart).
 */
export function useSetupStatus(isRunning: boolean): SetupFollowing {
  const [status, setStatus] = useState<SetupStatus | undefined>();
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const take = useCallback((answer: SetupStatus) => {
    // The same answer is the same state, so a step that hasn't changed draws nothing again.
    setStatus(current => (JSON.stringify(current) === JSON.stringify(answer) ? current : answer));
  }, []);

  useEffect(() => {
    if (!isRunning) return;
    const controller = new AbortController();
    const { signal } = controller;
    // Read through a call, so each step sees whether it has been stopped while it waited.
    const stopped = () => signal.aborted;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const ask = async (): Promise<void> => {
      let answer: SetupStatus | 'unreported' | null = await setupStatus(signal);
      if (stopped()) return;
      if (answer === 'unreported') {
        answer = await sendSetupReport(await setupStart(), signal);
        if (stopped()) return;
      }
      if (answer !== null) take(answer);
      timer = setTimeout(() => void ask(), SETUP_POLL_MS);
    };
    void ask();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [isRunning, take]);

  const report = useCallback(
    async (facts: SetupReport, signal?: AbortSignal): Promise<boolean> => {
      // Read through a call, so each step sees whether the wizard has gone while it waited.
      const isGone = () => !mountedRef.current;
      while (!isGone()) {
        // eslint-disable-next-line no-await-in-loop
        const answer = await (signal ? sendSetupReport(facts, signal) : sendSetupReport(facts));
        if (isGone()) break;
        if (answer !== null) {
          take(answer);
          return true;
        }
        if (signal) break;
        // eslint-disable-next-line no-await-in-loop
        await wait(SETUP_POLL_MS);
      }
      return false;
    },
    [take]
  );

  return { status, report };
}
