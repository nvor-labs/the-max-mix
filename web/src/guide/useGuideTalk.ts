import { useCallback, useEffect, useEffectEvent, useRef, useState } from 'react';
import type { ToolCall, ToolResult } from '../../../shared/src/guide';
import { askGuide, follow, hasNews, isHerTurn, START } from './talk';
import type { Happened, Talk } from './talk';

/** How long things that happen wait for each other, so that she hears of them in one turn. */
export const EVENTS_MS = 1000;
/** How long she may leave it with something missing: time to read what she said, and for what is on its way to come. */
export const STALLED_MS = 6000;
/** The same once she has been told of it with Spotify's window open: they may be reading or typing there. */
export const BUSY_MS = 60_000;

/** What came of a tool she wanted. */
export interface Outcome {
  /** What is true now, or what has to happen first. */
  text: string;
  isRefused?: boolean;
  /** Whether it tells her something she can't have known as she spoke, so that she has to hear it now. */
  isNews?: boolean;
}

/** What she is told of a tool that broke off, so that the conversation goes on. */
const BROKEN: Outcome = { text: 'That did not work, and nobody knows why. Go by the state.', isRefused: true };

/** The setup, as the conversation goes by it. */
interface Setup {
  /** Whether enough is known to begin. */
  isReady: boolean;
  /** Whether this is a new setup, and so a new conversation. */
  isNew: boolean;
  /** Says how things stand, as she is told it in the turn being taken. */
  describe: () => string;
  run: (call: ToolCall) => Promise<Outcome>;
  /** What is missing while nothing is going on that would bring it; null otherwise. */
  missing: string | null;
  /** Whether Spotify's window is in front of them. */
  isWindowOpen: boolean;
}

/** The conversation with Claude: what she says now, and how she is told things. */
export interface GuideTalk {
  talk: Talk;
  say: (words: string) => void;
  tell: (event: string, options?: { isTheirs?: boolean }) => void;
  retry: () => void;
}

/**
 * Talks with Claude for as long as the setup is on the screen: she has a turn as the page starts, when the person says
 * something, when something happens (`tell`), and when she left it with something missing. Her words are up before her
 * tools run, and what comes of those goes back with the next turn: at once when she has to know it, as she does of one that
 * was refused, and otherwise with whatever happens next, which saves an answer each time.
 */
export function useGuideTalk(setup: Setup): GuideTalk {
  const [talk, setTalk] = useState(START);
  // Where it stands before the page is drawn again too: a turn takes all that has happened until then, and no more.
  const talkRef = useRef(START);
  const dispatch = useCallback((happened: Happened) => {
    talkRef.current = follow(talkRef.current, happened);
    setTalk(talkRef.current);
  }, []);
  const isNewRef = useRef(setup.isNew);
  const isGoneRef = useRef(false);
  useEffect(() => {
    isGoneRef.current = false;
    return () => {
      isGoneRef.current = true;
    };
  }, []);

  // Read through a call, so each step of a turn sees whether the page has gone while it waited.
  const isGone = () => isGoneRef.current;

  // What a turn goes by is what is so as it is taken, not as it was set off.
  const tellAll = useEffectEvent(() => ({ ...talkRef.current.news, state: setup.describe() }));
  const run = useEffectEvent((call: ToolCall) => setup.run(call));
  const take = useEffectEvent(async () => {
    if (!isHerTurn(talkRef.current)) return;
    const news = tellAll();
    dispatch({ type: 'asked' });
    const reply = await askGuide(news, isNewRef.current);
    if (isGone()) return;
    if (!reply) {
      dispatch({ type: 'unreachable' });
      return;
    }
    isNewRef.current = false;
    dispatch({ type: 'answered', reply });
    if (reply.tools.length === 0) return;
    const results: ToolResult[] = [];
    let isOwed = reply.say === null;
    for (const call of reply.tools) {
      // In her order: a sign-in is opened before its email is asked for.
      // eslint-disable-next-line no-await-in-loop
      const { text, isRefused = false, isNews = false } = await run(call).catch(() => BROKEN);
      if (isGone()) return;
      results.push({ id: call.id, text, isRefused });
      isOwed ||= isRefused || isNews;
    }
    dispatch({ type: 'ran', results, isOwed });
  });

  const isDue = setup.isReady && isHerTurn(talk);
  const canWait = !talk.isOwed && talk.news.said === null && talk.news.check === null;
  const { events } = talk.news;
  useEffect(() => {
    if (!isDue) return;
    const timer = setTimeout(() => void take(), canWait ? EVENTS_MS : 0);
    return () => clearTimeout(timer);
  }, [isDue, canWait, events]);

  const { missing, isWindowOpen } = setup;
  const isLeft = talk.chips.length === 0 && (missing !== null || hasNews(talk));
  const isStalled = setup.isReady && !isDue && !talk.isStuck && talk.phase === 'idle' && isLeft;
  const patience = isWindowOpen && talk.checks > 0 ? BUSY_MS : STALLED_MS;
  useEffect(() => {
    if (!isStalled) return;
    const timer = setTimeout(() => dispatch({ type: 'stalled', missing }), patience);
    return () => clearTimeout(timer);
  }, [isStalled, missing, patience, dispatch]);

  const say = useCallback((words: string) => dispatch({ type: 'said', words }), [dispatch]);
  const tell = useCallback(
    (event: string, { isTheirs = false } = {}) => dispatch({ type: 'event', event, isTheirs }),
    [dispatch]
  );
  const retry = useCallback(() => dispatch({ type: 'retry' }), [dispatch]);
  return { talk, say, tell, retry };
}
