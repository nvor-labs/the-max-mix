import { useCallback, useEffect, useRef, useState } from 'react';
import type { GuideReply } from '../../../shared/src/guide';
import { deviceSecret } from '../countdown/registration';
import { countdownApi } from '../countdown/server';
import { KIOSK_SERVICE } from '../utils/kioskService';

/** How long a new page of the setup gets to settle before Claude is shown it: some last only a moment. */
export const SETTLE_MS = 700;

/** How long to wait, and how often, while countdown-server doesn't know the kiosk yet (useRegistration). */
export const UNREGISTERED_RETRY_MS = 2000;
const UNREGISTERED_TRIES = 6;

/** Asks the kiosk's service for a turn, which asks Claude through countdown-server; null when he could not be reached. */
async function takeTurn(
  turn: { start?: boolean; said?: string },
  isCurrent: () => boolean,
  triesLeft = UNREGISTERED_TRIES
): Promise<GuideReply | null> {
  const server = countdownApi();
  if (!server) return null;
  try {
    const response = await fetch(`${KIOSK_SERVICE}/claude/turn`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ server, secret: deviceSecret(), ...turn })
    });
    if (response.ok) return (await response.json()) as GuideReply;
    if (response.status !== 409 || triesLeft <= 1) return null;
  } catch {
    return null;
  }
  await new Promise(resolve => setTimeout(resolve, UNREGISTERED_RETRY_MS));
  return isCurrent() ? takeTurn(turn, isCurrent, triesLeft - 1) : null;
}

/**
 * Claude's side of the setup (server/src/claude/): he is shown the screen each time the setup comes to a new `scene`,
 * and answers with what to do there. `scene` names the page the setup is on, or is null while there is nothing for him
 * to say anything about. `isNew` starts a new conversation, for a kiosk nobody owns yet. `answer` passes on the answer
 * that was tapped, and `wake` asks him again.
 */
export function useClaudeGuide(scene: string | null, isNew: boolean) {
  const [reply, setReply] = useState<GuideReply | null>(null);
  // Asleep when he could not be reached; the setup goes on without him.
  const [state, setState] = useState<'thinking' | 'talking' | 'asleep'>('thinking');
  // The last turn asked for: what an earlier one says is about a page that is gone.
  const turnRef = useRef(0);
  const shouldStartRef = useRef(isNew);

  const ask = useCallback(async (said?: string) => {
    turnRef.current += 1;
    const turn = turnRef.current;
    setState('thinking');
    const next = await takeTurn(
      { ...(shouldStartRef.current && { start: true }), ...(said && { said }) },
      () => turn === turnRef.current
    );
    if (next) shouldStartRef.current = false;
    if (turn !== turnRef.current) return;
    if (next) setReply(next);
    setState(next ? 'talking' : 'asleep');
  }, []);

  useEffect(() => {
    if (scene === null) return;
    const timer = setTimeout(() => void ask(), SETTLE_MS);
    return () => clearTimeout(timer);
  }, [scene, ask]);

  const answer = useCallback((said: string) => void ask(said), [ask]);
  const wake = useCallback(() => void ask(), [ask]);
  return { reply, state, answer, wake };
}
