// The app's side of the conversation with Claude (server/src/claude/guide.ts): what she has said, what she hasn't been
// told yet, and whether it is her turn. What she hasn't been told is kept here until a turn has got through, so nothing
// is lost when she can't be reached.
import type { GuideNews, GuideReply, ToolResult } from '../../../shared/src/guide';
import { deviceSecret } from '../countdown/registration';
import { countdownApi } from '../countdown/server';
import { KIOSK_SERVICE } from '../utils/kioskService';

/**
 * How many turns she takes before the person has to do something: the rounds of tools in one turn count, and so does a
 * thing that keeps failing. Each costs an answer, of which a kiosk has 200 a day (countdown-server).
 */
export const MAX_TURNS_ALONE = 6;
/** How often in a row she is told that something is still missing, before the screen says it itself. */
const MAX_CHECKS = 2;

/** What she is told in a turn, but for how things stand, which is read as it is taken. */
type News = Omit<GuideNews, 'state'>;

const NOTHING: News = { said: null, events: [], check: null, results: [] };

export interface Talk {
  /** `working` while the tools of her last answer run; `lost` when she could not be reached. */
  phase: 'idle' | 'thinking' | 'working' | 'lost';
  say: string | null;
  chips: readonly string[];
  /** What she hasn't been told yet, and what the turn under way tells her. */
  news: News;
  telling: News;
  /** Whether she is to have a turn even with nothing new: as the page starts, and when what came of a tool can't wait. */
  isOwed: boolean;
  /** Whether what she is thinking about is something they said, which they wait for her to answer. */
  isAnswering: boolean;
  turnsAlone: number;
  checks: number;
  /** Whether she has left it with something missing more often than she is told so, or has had all her turns alone. */
  isStuck: boolean;
}

export const START: Talk = {
  phase: 'idle',
  say: null,
  chips: [],
  news: NOTHING,
  telling: NOTHING,
  isOwed: true,
  isAnswering: false,
  turnsAlone: 0,
  checks: 0,
  isStuck: false
};

export type Happened =
  | { type: 'said'; words: string }
  /** `isTheirs` when it happened because the person did something. */
  | { type: 'event'; event: string; isTheirs: boolean }
  /** She left it with `missing`, and nothing is going on; or, with null, she has more to do but has had her turns. */
  | { type: 'stalled'; missing: string | null }
  | { type: 'asked' }
  | { type: 'answered'; reply: GuideReply }
  /** What came of her tools; `isOwed` when she has to hear it now rather than with the next thing that happens. */
  | { type: 'ran'; results: ToolResult[]; isOwed: boolean }
  | { type: 'unreachable' }
  | { type: 'retry' };

/** Two lots of news as one, the earlier first. */
const both = (earlier: News, later: News): News => ({
  said: [earlier.said, later.said].filter(said => said !== null).join('\n') || null,
  events: [...earlier.events, ...later.events],
  check: later.check ?? earlier.check,
  results: [...earlier.results, ...later.results]
});

/** The person is there: she may go on by herself again for a while. */
const THEY_ACTED = { turnsAlone: 0, checks: 0, isStuck: false };

export function follow(talk: Talk, happened: Happened): Talk {
  switch (happened.type) {
    case 'said': {
      const news = both(talk.news, { ...NOTHING, said: happened.words });
      return { ...talk, ...THEY_ACTED, chips: [], news };
    }
    case 'event': {
      const news = both(talk.news, { ...NOTHING, events: [happened.event] });
      return { ...talk, ...(happened.isTheirs && THEY_ACTED), news };
    }
    case 'stalled': {
      return talk.checks >= MAX_CHECKS || talk.turnsAlone >= MAX_TURNS_ALONE
        ? { ...talk, isStuck: true }
        : { ...talk, checks: talk.checks + 1, news: { ...talk.news, check: happened.missing } };
    }
    case 'asked': {
      return {
        ...talk,
        phase: 'thinking',
        news: NOTHING,
        telling: talk.news,
        isOwed: false,
        isAnswering: talk.news.said !== null,
        turnsAlone: talk.turnsAlone + 1,
        isStuck: false
      };
    }
    case 'answered': {
      const { say, chips, tools } = happened.reply;
      // What they said as she was thinking was to the words that were up then, and is no answer to these.
      const { said } = talk.news;
      const isToOlder = say !== null && said !== null && talk.say !== null;
      return {
        ...talk,
        ...(isToOlder && { news: { ...talk.news, said: `To your earlier words, "${talk.say ?? ''}": ${said}` } }),
        phase: tools.length > 0 ? 'working' : 'idle',
        // An answer without words leaves the last ones up, and what they can answer to them.
        say: say ?? talk.say,
        chips: say === null && chips.length === 0 ? talk.chips : chips,
        telling: NOTHING,
        isAnswering: false
      };
    }
    case 'ran': {
      const news = both({ ...NOTHING, results: happened.results }, talk.news);
      return { ...talk, phase: 'idle', news, isOwed: happened.isOwed };
    }
    case 'unreachable': {
      return { ...talk, phase: 'lost', news: both(talk.telling, talk.news), telling: NOTHING, isAnswering: false };
    }
    case 'retry': {
      return { ...talk, ...THEY_ACTED, phase: 'idle', isOwed: true };
    }
  }
}

/** Whether there is something she hasn't been told that is worth a turn. */
export const hasNews = ({ news, isOwed }: Talk): boolean =>
  isOwed || news.said !== null || news.check !== null || news.events.length > 0;

/** Whether she is to have a turn now. */
export const isHerTurn = (talk: Talk): boolean =>
  talk.phase === 'idle' && talk.turnsAlone < MAX_TURNS_ALONE && hasNews(talk);

/** Takes a turn through the kiosk's service, which asks Claude through countdown-server; null when that failed. */
export async function askGuide(news: GuideNews, start: boolean): Promise<GuideReply | null> {
  const server = countdownApi();
  if (!server) return null;
  try {
    const response = await fetch(`${KIOSK_SERVICE}/claude/turn`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ server, secret: deviceSecret(), start, ...news })
    });
    return response.ok ? ((await response.json()) as GuideReply) : null;
  } catch {
    return null;
  }
}
