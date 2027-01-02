// Claude as the guide through the kiosk's setup: a conversation in which the app tells her what happened and how things
// stand, and she answers with what to say and which tools to run (tools.ts). The app runs those and says what came of
// them in the next turn. What she has to get done is in job.md and who she is in character.md. The Claude API is called
// through countdown-server, which has the key: no kiosk has one.
// The conversation is kept here rather than in the app, whose page reloads on the way through the setup. It only ever
// grows: Claude's thinking is bound to what came before it, so nothing already sent may change.
import { readFile } from 'node:fs/promises';
import type {
  ContentBlock,
  ContentBlockParam,
  Message,
  MessageCreateParamsNonStreaming,
  MessageParam
} from '@anthropic-ai/sdk/resources/messages';
import { MAX_CHIPS } from '../../../shared/src/guide.ts';
import type { GuideNews, GuideReply, ToolCall, ToolResult } from '../../../shared/src/guide.ts';
import { deviceAuth } from '../device-auth.ts';
import type { SendAsDevice } from '../device-auth.ts';
import { describeError } from '../http.ts';
import { hideSecrets } from './page.ts';
import type { PageView } from './page.ts';
import { isAppTool, SAY, TOOLS } from './tools.ts';
import { hideTyped } from './typed.ts';

/** Quick enough to talk to; at low effort it answers in a few seconds. */
const MODEL = 'claude-sonnet-5-6';
/** Room for a short answer and for the thinking before it, which counts too: as much as countdown-server passes on. */
const MAX_TOKENS = 4096;
const TIMEOUT_MS = 30_000;
const BRIEF = ['job.md', 'character.md'].map(name => new URL(name, import.meta.url));
/**
 * What countdown-server takes in one request (countdown-api's ClaudeRequest), with room for the brief, the tools and one
 * more turn. A conversation past it starts afresh, as the state in each turn says all that has to be known.
 */
const MAX_MESSAGES = 190;
const MAX_CONVERSATION = 180_000;

/** What her words come to. Not that they were read: the page may have gone before they were up. */
const SAID = 'Said.';
/** What a tool comes to when the app's page went before it could say. */
const RESTARTED = 'The screen started again before this was done. Go by the state.';
/** What she is told in place of words she would not answer. */
const UNANSWERABLE = '[something you would not answer]';

/** The kiosk on countdown-server: the API's origin (oauth-client.ts's knownApi) and the device secret there. */
interface GuideDevice {
  server: string;
  secret: string;
}

/** One turn, as the app asks for it. */
export interface Turn extends GuideNews {
  device: GuideDevice;
  /** Forget what was said before: a new setup. */
  start: boolean;
}

/**
 * Why Claude said nothing: countdown-server doesn't know the kiosk, which it registers with as the setup's first page
 * after Wi-Fi opens, or the call failed.
 */
export class GuideError extends Error {
  readonly reason: 'unregistered' | 'failed';

  constructor(reason: 'unregistered' | 'failed', message: string) {
    super(message);
    this.reason = reason;
  }
}

type Send = (
  request: MessageCreateParamsNonStreaming,
  device: GuideDevice
) => Promise<Pick<Message, 'content' | 'stop_reason'>>;

/** The kiosk has had all the answers countdown-server gives it in a day. */
const TOO_MANY = 429;

/** The same answer, which the library doesn't ask again for: it would wait as long as Retry-After says, up to a day. */
function withoutRetry({ body, status, headers }: Response): Response {
  const told = new Headers(headers);
  told.set('x-should-retry', 'false');
  return new Response(body, { status, headers: told });
}

/**
 * Sends the request to Claude through countdown-server (POST /api/devices/claude/v1/messages, sendClaudeMessage), as
 * `sendAsDevice` sends it. The path is Anthropic's own under another base, so Anthropic's library makes the call.
 */
export function claudeThroughServer(sendAsDevice: SendAsDevice = deviceAuth()): Send {
  return async (request, { server, secret }) => {
    // Loaded here because the library takes 30 MB of memory, which a kiosk that never asks Claude keeps.
    const { default: Anthropic, APIError } = await import('@anthropic-ai/sdk');
    const client = new Anthropic({
      baseURL: `${server}/api/devices/claude`,
      // What the library wants to be given; each call goes with the bearer sendAsDevice has for it.
      authToken: secret,
      apiKey: null,
      timeout: TIMEOUT_MS,
      maxRetries: 1,
      fetch: async (url, init) => {
        const response = await sendAsDevice(server, secret, bearer => {
          const headers = new Headers(init?.headers);
          headers.set('Authorization', `Bearer ${bearer}`);
          return fetch(url, { ...init, headers, redirect: 'error' });
        });
        return response.status === TOO_MANY ? withoutRetry(response) : response;
      }
    });
    try {
      return await client.messages.create(request);
    } catch (error) {
      if (error instanceof APIError && error.status === 401) {
        throw new GuideError('unregistered', `${server} does not know this kiosk`);
      }
      throw error;
    }
  };
}

/** Text from outside the brief: without what is secret, and unable to end the tags it is put in. */
const safe = (text: string) => hideSecrets(text).replaceAll('<', '&lt;');

/** What they said, and to which of her words when those aren't her last. */
function describeSaid({ said, saidTo }: GuideNews, offered: ReadonlySet<string>): string | null {
  if (said === null) return null;
  const words = hideTyped(said, offered);
  return saidTo === null ? words : `To your earlier words, "${saidTo}": ${words}`;
}

/** What the app says of this turn, and the window over its page, as Claude reads them. */
function describeNews(news: GuideNews, offered: ReadonlySet<string>, popup: PageView | null): string {
  const { events, check, state } = news;
  const parts: [tag: string, text: string | null][] = [
    ...events.map((event): [string, string] => ['event', event]),
    ['person', describeSaid(news, offered)],
    ['check', check],
    ['window', popup && `${popup.title} (${popup.url})\n${popup.text}`],
    ['state', state]
  ];
  return parts
    .filter((part): part is [string, string] => part[1] !== null)
    .map(([tag, text]) => `<${tag}>\n${safe(text)}\n</${tag}>`)
    .join('\n');
}

const callsIn = (content: readonly ContentBlock[]) => content.filter(block => block.type === 'tool_use');

/** A result for each tool she wanted last, which the API has to have before anything else is said. */
function answerCalls(last: MessageParam | undefined, results: readonly ToolResult[]): ContentBlockParam[] {
  if (last?.role !== 'assistant') return [];
  return callsIn(last.content as ContentBlock[]).map(({ id, name }) => {
    const result = results.find(known => known.id === id);
    const text = name === SAY ? SAID : (result?.text ?? RESTARTED);
    return { type: 'tool_result', tool_use_id: id, content: safe(text), is_error: result?.isRefused ?? false };
  });
}

/** What she says and does. Words outside the tool for them count too, as nothing makes her use it. */
function readAnswer(content: readonly ContentBlock[]): GuideReply {
  const calls = callsIn(content);
  const said = calls
    .filter(({ name }) => name === SAY)
    .map(({ input }) => input as { words: string; answers: string[] });
  const words =
    said.length > 0 ? said.map(one => one.words) : content.map(block => (block.type === 'text' ? block.text : ''));
  const chips = said.flatMap(one => one.answers).map(chip => chip.trim());
  return {
    say: words.join(' ').trim() || null,
    chips: [...new Set(chips.filter(Boolean))].slice(0, MAX_CHIPS),
    // The API keeps each call to its tool's schema (strict).
    tools: calls.filter(({ name }) => isAppTool(name)).map(({ id, name, input }) => ({ id, name, input }) as ToolCall)
  };
}

const isTooLong = (messages: readonly MessageParam[]) =>
  messages.length >= MAX_MESSAGES || JSON.stringify(messages).length > MAX_CONVERSATION;

const readBrief = async () => (await Promise.all(BRIEF.map(part => readFile(part, 'utf8')))).join('\n');

export class Guide {
  readonly #readPopup: () => Promise<PageView | null>;
  readonly #send: Send;
  #messages: MessageParam[] = [];
  // The turn under way, which the next one waits for: each goes on from what the last one said.
  #last: Promise<unknown> = Promise.resolve();

  constructor(options: {
    /** The window over the page (popup.ts), or null when there is none. */
    readPopup?: () => Promise<PageView | null>;
    send?: Send;
  }) {
    this.#readPopup = options.readPopup ?? (() => Promise.resolve(null));
    this.#send = options.send ?? claudeThroughServer();
  }

  async #popup(): Promise<PageView | null> {
    try {
      return await this.#readPopup();
    } catch (error) {
      console.warn(`Claude: could not read the window: ${describeError(error)}`);
      return null;
    }
  }

  async #take(turn: Turn): Promise<GuideReply> {
    if (turn.start || isTooLong(this.#messages)) this.#messages = [];
    const offered = this.#messages.flatMap(({ role, content }) =>
      role === 'assistant' ? readAnswer(content as ContentBlock[]).chips : []
    );
    const news = describeNews(turn, new Set(offered), await this.#popup());
    const messages: MessageParam[] = [
      ...this.#messages,
      { role: 'user', content: [...answerCalls(this.#messages.at(-1), turn.results), { type: 'text', text: news }] }
    ];
    let answer: Awaited<ReturnType<Send>>;
    try {
      answer = await this.#send(
        {
          model: MODEL,
          max_tokens: MAX_TOKENS,
          output_config: { effort: 'low' },
          // The brief, the tools and the conversation so far are the same on every turn, so only the new turn is paid
          // for in full.
          cache_control: { type: 'ephemeral' },
          system: await readBrief(),
          tools: TOOLS,
          messages
        },
        turn.device
      );
    } catch (error) {
      throw error instanceof GuideError ? error : new GuideError('failed', describeError(error));
    }
    const { content, stop_reason: stopReason } = answer;
    // What they typed can be something she won't answer. It must not stop the setup, so she hears only that they spoke.
    if (stopReason === 'refusal' && turn.said !== null && turn.said !== UNANSWERABLE) {
      return this.#take({ ...turn, start: false, said: UNANSWERABLE });
    }
    // Cut short or not to the schema, none of its tools may be run.
    if (stopReason !== 'end_turn' && stopReason !== 'tool_use') {
      throw new GuideError('failed', `Claude did not finish (${String(stopReason)})`);
    }
    const reply = readAnswer(content);
    // What they said can't go unanswered. It is kept for the next try.
    if (turn.said !== null && reply.say === null && reply.tools.length === 0) {
      throw new GuideError('failed', 'Claude said nothing');
    }
    // Nothing at all is an answer too, but no message: the API takes none that is empty.
    const isEmpty = reply.say === null && callsIn(content).length === 0;
    this.#messages = isEmpty ? messages : [...messages, { role: 'assistant', content }];
    return reply;
  }

  /** Resolves with what she says and wants done; rejects with a GuideError. A turn that failed is left out of the conversation. */
  async turn(turn: Turn): Promise<GuideReply> {
    const previous = this.#last;
    const next = (async () => {
      await previous;
      return this.#take(turn);
    })();
    this.#last = Promise.allSettled([next]);
    return next;
  }
}
