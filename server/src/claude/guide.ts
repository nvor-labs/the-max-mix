// Claude as the guide through the kiosk's setup: a conversation in which every turn shows Claude what is on the screen
// (page.ts) and what the person said, and answers what Claude says to them, with a few answers to tap. What Claude is
// told to do is in brief.md. The Claude API is called through countdown-server, which has the key: no kiosk has one.
// The conversation is kept here rather than in the app, whose page reloads several times on the way through the setup.
import { readFile } from 'node:fs/promises';
import type { Message, MessageCreateParamsNonStreaming, MessageParam } from '@anthropic-ai/sdk/resources/messages';
import { MAX_CHIPS } from '../../../shared/src/guide.ts';
import type { GuideReply } from '../../../shared/src/guide.ts';
import { deviceAuth } from '../device-auth.ts';
import type { SendAsDevice } from '../device-auth.ts';
import { describeError } from '../http.ts';
import type { PageView } from './page.ts';

/** Quick enough to talk to; at low effort it answers in a few seconds. */
const MODEL = 'claude-sonnet-5-6';
/** Room for a short answer and for the thinking before it, which counts too. */
const MAX_TOKENS = 2048;
const TIMEOUT_MS = 30_000;
const BRIEF = new URL('brief.md', import.meta.url);
/** A GuideReply. The API enforces its shape, but not how long the list is. */
const REPLY_SCHEMA = {
  type: 'object',
  properties: {
    say: { type: 'string', description: 'What you say, for the speech bubble.' },
    chips: {
      type: 'array',
      items: { type: 'string' },
      description: `Up to ${MAX_CHIPS} short answers they can tap, in their words.`
    }
  },
  required: ['say', 'chips'],
  additionalProperties: false
};

/** The kiosk on countdown-server: the API's origin (oauth-client.ts's knownApi) and the device secret there. */
interface GuideDevice {
  server: string;
  secret: string;
}

/** One turn, as the app asks for it. */
export interface Turn {
  device: GuideDevice;
  /** Forget what was said before: a new setup. */
  start: boolean;
  /** What the person said, or null when only the screen changed. */
  said: string | null;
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
      fetch: (url, init) =>
        sendAsDevice(server, secret, bearer => {
          const headers = new Headers(init?.headers);
          headers.set('Authorization', `Bearer ${bearer}`);
          return fetch(url, { ...init, headers, redirect: 'error' });
        })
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

/** The page's words can't end the tags they are put in. */
const escape = (text: string) => text.replaceAll('<', '&lt;');

const describePage = (page: PageView) => [`${page.title} (${page.url})`, page.text].join('\n');

/** The kiosk's page, the window over it when there is one, and what the person said. */
function describeTurn(page: PageView | null, popup: PageView | null, said: string | null): string {
  const parts: [tag: string, text: string | null][] = [
    ['screen', page ? describePage(page) : 'It could not be read this time.'],
    ['window', popup && describePage(popup)],
    ['person', said]
  ];
  return parts
    .filter((part): part is [string, string] => part[1] !== null)
    .map(([tag, text]) => `<${tag}>\n${escape(text)}\n</${tag}>`)
    .join('\n');
}

/** What Claude answered, or null for anything but a reply with something to say. */
function parseReply(text: string): GuideReply | null {
  try {
    const { say, chips } = JSON.parse(text) as { say?: unknown; chips?: unknown };
    if (typeof say !== 'string' || !say.trim() || !Array.isArray(chips)) return null;
    const words = chips.filter(chip => typeof chip === 'string').map(chip => chip.trim());
    return { say: say.trim(), chips: [...new Set(words.filter(Boolean))].slice(0, MAX_CHIPS) };
  } catch {
    return null;
  }
}

export class Guide {
  readonly #readPage: () => Promise<PageView>;
  readonly #readPopup: () => Promise<PageView | null>;
  readonly #send: Send;
  #messages: MessageParam[] = [];
  // The turn under way, which the next one waits for: each goes on from what the last one said.
  #last: Promise<unknown> = Promise.resolve();

  constructor(options: {
    readPage: () => Promise<PageView>;
    /** The window over the page (popup.ts), or null when there is none. */
    readPopup?: () => Promise<PageView | null>;
    send?: Send;
  }) {
    this.#readPage = options.readPage;
    this.#readPopup = options.readPopup ?? (() => Promise.resolve(null));
    this.#send = options.send ?? claudeThroughServer();
  }

  async #read(read: () => Promise<PageView | null>): Promise<PageView | null> {
    try {
      return await read();
    } catch (error) {
      console.warn(`Claude: could not read the screen: ${describeError(error)}`);
      return null;
    }
  }

  async #take({ start, said, device }: Turn): Promise<GuideReply> {
    if (start) this.#messages = [];
    const [page, popup] = await Promise.all([this.#read(this.#readPage), this.#read(this.#readPopup)]);
    const messages: MessageParam[] = [...this.#messages, { role: 'user', content: describeTurn(page, popup, said) }];
    let answer: Awaited<ReturnType<Send>>;
    try {
      answer = await this.#send(
        {
          model: MODEL,
          max_tokens: MAX_TOKENS,
          output_config: { effort: 'low', format: { type: 'json_schema', schema: REPLY_SCHEMA } },
          // The brief and the conversation so far are the same on every turn, so only the new turn is paid for in full.
          cache_control: { type: 'ephemeral' },
          system: await readFile(BRIEF, 'utf8'),
          messages
        },
        device
      );
    } catch (error) {
      throw error instanceof GuideError ? error : new GuideError('failed', describeError(error));
    }
    const reply = parseReply(answer.content.map(block => (block.type === 'text' ? block.text : '')).join(''));
    if (!reply) throw new GuideError('failed', `Claude said nothing (${String(answer.stop_reason)})`);
    this.#messages = [...messages, { role: 'assistant', content: answer.content }];
    return reply;
  }

  /** Resolves with what Claude says; rejects with a GuideError. A turn that failed is left out of the conversation. */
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
