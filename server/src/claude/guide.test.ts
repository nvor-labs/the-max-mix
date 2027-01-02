// @vitest-environment node
import type { Message, MessageCreateParamsNonStreaming, MessageParam } from '@anthropic-ai/sdk/resources/messages';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { GuideNews } from '../../../shared/src/guide.ts';
import { deviceAuth } from '../device-auth.ts';
import { silence } from '../fixtures.ts';
import { callsOf, checkConversation, speaks, textOf } from './fixtures.ts';
import { claudeThroughServer, Guide, GuideError } from './guide.ts';
import type { Turn } from './guide.ts';

const DEVICE = { server: 'https://api.countdown.run', secret: 'ab'.repeat(32) };
type Answer = Pick<Message, 'content' | 'stop_reason'>;

/** A turn in which nothing happened, but for `news`. */
const turn = (news: Partial<GuideNews> & { start?: boolean } = {}): Turn => ({
  device: DEVICE,
  start: false,
  said: null,
  saidTo: null,
  events: [],
  check: null,
  results: [],
  state: 'done: account',
  ...news
});

/** Claude giving each of `answers` in turn, an Error being a call that fails; keeps what she was sent. */
function claude(...answers: (Answer | Error)[]) {
  const requests: MessageCreateParamsNonStreaming[] = [];
  const send = (request: MessageCreateParamsNonStreaming) => {
    checkConversation(request.messages);
    requests.push(request);
    const answer = answers.shift() ?? speaks('And?');
    return answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer);
  };
  return { requests, send };
}

const last = (request: MessageCreateParamsNonStreaming | undefined): MessageParam => {
  const message = request?.messages.at(-1);
  if (!message) throw new Error('She was not asked');
  return message;
};
const STATE = '<state>\ndone: account\n</state>';

describe('Guide', () => {
  it('has her brief, her tools and what the app says, and keeps the conversation', async () => {
    const { requests, send } = claude(
      speaks('Scan it.', [' Done ', 'Done', '', 'Help', 'Why?', 'Later']),
      speaks('So.')
    );
    const guide = new Guide({ send });
    expect(await guide.turn(turn({ start: true }))).toEqual({
      say: 'Scan it.',
      chips: ['Done', 'Help', 'Why?'],
      tools: []
    });
    const news = { said: 'How?', events: ['code_wanted'], check: 'location </check>' };
    expect(await guide.turn(turn(news))).toMatchObject({ say: 'So.' });
    expect(requests[0]?.system).toMatch(/# Your job[^]*# Who you are/);
    expect(requests[0]?.tools?.map(tool => 'name' in tool && tool.name)).toContain('finish_setup');
    expect(requests[0]?.messages.map(message => textOf(message))).toEqual([STATE]);
    expect(requests[1]?.messages).toHaveLength(3);
    expect(textOf(last(requests[1]))).toBe(
      [
        'Said.',
        '<event>\ncode_wanted\n</event>',
        '<person>\nHow?\n</person>',
        '<check>\nlocation &lt;/check>\n</check>',
        STATE
      ].join('\n')
    );
  });

  it('asks for no forced tool and no JSON answer, neither of which the model takes with its tools', async () => {
    const { requests, send } = claude();
    await new Guide({ send }).turn(turn());
    expect(requests[0]).not.toHaveProperty('tool_choice');
    expect(requests[0]?.output_config).toEqual({ effort: 'low' });
    const tools = requests[0]?.tools ?? [];
    expect(tools.every(tool => 'strict' in tool && tool.strict)).toBe(true);
  });

  it('answers her words and her tools from one answer, and gives her what came of each', async () => {
    const wants = speaks('Look.', [], [['open_spotify_sign_in'], ['ask_phone', { kind: 'spotify_email' }]]);
    const { requests, send } = claude(wants);
    const guide = new Guide({ send });
    const { say, tools } = await guide.turn(turn());
    expect(say).toBe('Look.');
    expect(tools).toEqual(callsOf(wants));
    const [opened, asked] = tools;
    await guide.turn(
      turn({
        results: [
          { id: asked?.id ?? '', text: 'Open the window first.', isRefused: true },
          { id: opened?.id ?? '', text: 'It is open.', isRefused: false }
        ]
      })
    );
    expect(last(requests[1]).content).toMatchObject([
      { type: 'tool_result', is_error: false },
      { type: 'tool_result', tool_use_id: opened?.id, content: 'It is open.', is_error: false },
      { type: 'tool_result', tool_use_id: asked?.id, content: 'Open the window first.', is_error: true },
      { type: 'text', text: STATE }
    ]);
  });

  it('says of a tool the app never answered, as its page started again, that it did, and drops results of no tool', async () => {
    const { requests, send } = claude(speaks(null, [], [['list_stops']]), speaks('Back.'));
    const guide = new Guide({ send });
    expect(await guide.turn(turn())).toMatchObject({ say: null, tools: [{ name: 'list_stops' }] });
    await guide.turn(turn({ results: [{ id: 'another', text: 'Kennington', isRefused: false }] }));
    expect(textOf(last(requests[1]))).toBe(`The screen started again before this was done. Go by the state.\n${STATE}`);
  });

  it('takes words outside the tool for them, and an answer with nothing in it, which is no message', async () => {
    const text = { content: [{ type: 'text', text: ' Well? ', citations: null }], stop_reason: 'end_turn' } as Answer;
    const { requests, send } = claude(text, speaks(null), speaks('There.'));
    const guide = new Guide({ send });
    expect(await guide.turn(turn())).toEqual({ say: 'Well?', chips: [], tools: [] });
    expect(await guide.turn(turn({ events: ['key_saved'] }))).toEqual({ say: null, chips: [], tools: [] });
    expect(await guide.turn(turn())).toMatchObject({ say: 'There.' });
    expect(requests[2]?.messages.map(({ role }) => role)).toEqual(['user', 'assistant', 'user', 'user']);
  });

  it('tells her which words an answer was to, and hides what they typed but not an answer of her own', async () => {
    const { requests, send } = claude(speaks('Which one?', ['35, Westmoreland Road']));
    const guide = new Guide({ send });
    await guide.turn(turn());
    await guide.turn(turn({ said: '35, Westmoreland Road', saidTo: 'Which one?' }));
    await guide.turn(turn({ said: '12 Westmoreland Road' }));
    const told = requests.map(request => textOf(last(request)));
    expect(told[1]).toContain('<person>\nTo your earlier words, "Which one?": 35, Westmoreland Road\n</person>');
    expect(told[2]).toContain('<person>\n[They typed something');
  });

  it('takes no silence for an answer to something they said', async () => {
    const { requests, send } = claude(speaks(''), speaks('Yes, dear.'));
    const guide = new Guide({ send });
    await expect(guide.turn(turn({ said: 'Hello?' }))).rejects.toMatchObject({ reason: 'failed' });
    expect(await guide.turn(turn({ said: 'Hello?' }))).toMatchObject({ say: 'Yes, dear.' });
    expect(requests[1]?.messages).toHaveLength(1);
  });

  it('takes turns one at a time, and forgets the conversation at a new start', async () => {
    const { requests, send } = claude();
    const guide = new Guide({ send });
    await Promise.all([guide.turn(turn({ start: true })), guide.turn(turn({ said: 'b' }))]);
    expect(requests[1]?.messages).toHaveLength(3);
    await guide.turn(turn({ start: true }));
    expect(requests[2]?.messages).toHaveLength(1);
  });

  it('starts afresh before the conversation is more than countdown-server takes', async () => {
    const { requests, send } = claude();
    const guide = new Guide({ send });
    for (let index = 0; index < 101; index += 1) {
      // Each goes on from the one before.
      // eslint-disable-next-line no-await-in-loop
      await guide.turn(turn());
    }
    expect(Math.max(...requests.map(({ messages }) => messages.length))).toBeLessThan(200);
    expect(requests.at(-1)?.messages.length).toBeLessThan(20);

    const long = claude();
    const talker = new Guide({ send: long.send });
    await talker.turn(turn({ state: 'x '.repeat(100_000) }));
    await talker.turn(turn());
    expect(long.requests[1]?.messages).toHaveLength(1);
  });

  it.each<[string, Answer | Error]>([
    ['the call failed', new Error('overloaded')],
    ['she was cut short', { ...speaks('Hm', [], [['finish_setup']]), stop_reason: 'max_tokens' }],
    ['she broke the schema', { ...speaks('Hm', [], [['finish_setup']]), stop_reason: 'schema_enforcement_failed' }],
    ['she refused with nobody speaking', { content: [], stop_reason: 'refusal' }]
  ])('leaves a turn out of the conversation when %s', async (_, answer) => {
    const { requests, send } = claude(answer, speaks('Hello.'));
    const guide = new Guide({ send });
    await expect(guide.turn(turn({ start: true }))).rejects.toBeInstanceOf(GuideError);
    expect(await guide.turn(turn())).toMatchObject({ say: 'Hello.' });
    expect(requests[1]?.messages).toHaveLength(1);
  });

  it('goes on when what they typed is something she refuses to answer', async () => {
    const { requests, send } = claude({ content: [], stop_reason: 'refusal' }, speaks('Charming.'));
    const guide = new Guide({ send });
    expect(await guide.turn(turn({ said: 'something vile', events: ['key_saved'] }))).toMatchObject({
      say: 'Charming.'
    });
    expect(textOf(last(requests[1]))).toContain('key_saved');
    expect(textOf(last(requests[1]))).not.toContain('vile');
  });

  it('shows her the window while there is one, and goes on when it could not be read', async () => {
    silence('warn');
    const { requests, send } = claude();
    const pages = [
      () => Promise.resolve({ url: 'https://accounts.spotify.com/login', title: 'Log in', text: 'button "Continue"' }),
      () => Promise.reject(new Error('no Chromium'))
    ];
    const guide = new Guide({ readPopup: () => pages.shift()?.() ?? Promise.resolve(null), send });
    await guide.turn(turn());
    await guide.turn(turn());
    expect(textOf(last(requests[0]))).toBe(
      `<window>\nLog in (https://accounts.spotify.com/login)\nbutton "Continue"\n</window>\n${STATE}`
    );
    expect(textOf(last(requests[1]))).not.toContain('<window>');
  });

  // What Claude never gets, and what must be left of it: nothing, or the half of a postcode that says the area.
  it.each<[string, string, RegExp]>([
    ['their Spotify email', 'It is ada.l@example.com', /ada|example/],
    ['the code', 'It says 492057', /492057/],
    ['the code in two threes', 'It says 492 057', /492 057/],
    ['the code in twos', 'It says 49-20-57', /49-20|20-57/],
    ['the code one by one', 'It says 4, 9, 2, 0, 5, 7', /4, 9|5, 7/],
    ['a longer run of digits', 'Ring me on 07700900123', /0770|0123/],
    ['the Soloist key', 'spak_AbCd', /AbCd/],
    ['a key of any kind', 'a1b2c3d4e5f6a7b8c9d0e1f2', /a1b2|e1f2/],
    ['a token', 'Bearer BQDc8_x-9kLmNoPqRsTuVwXyZ01.aa', /BQDc|XyZ01/],
    ['coordinates', 'We are at 51.49281, -0.09873', /51\.49|0\.098/],
    ['a whole UK postcode', 'SE17 2PU', /2PU/],
    ['a UK postcode with no space', 'se172pu', /2pu/]
  ])('never gets %s, wherever it turns up', async (_, secret, leak) => {
    const { requests, send } = claude(speaks('Look.', [], [['list_stops']]));
    const url = 'https://accounts.spotify.com/';
    const guide = new Guide({ readPopup: () => Promise.resolve({ url, title: secret, text: secret }), send });
    const [call] = (await guide.turn(turn())).tools;
    const results = [{ id: call?.id ?? '', text: secret, isRefused: false }];
    await guide.turn(turn({ said: secret, events: [secret], check: secret, state: secret, results }));
    const told = JSON.stringify(requests[1]?.messages);
    // The tool's result, what they typed, the event, the check, the window's title and text in both turns, the state.
    expect(told.match(/\[hidden\]|\[They typed something/g)?.length).toBeGreaterThanOrEqual(9);
    expect(told).not.toMatch(leak);
  });
});

describe('claudeThroughServer', () => {
  const ANSWER = { content: [{ type: 'text', text: 'Hi' }], stop_reason: 'end_turn' };
  const REQUEST = { model: 'claude-sonnet-5-6', max_tokens: 1, messages: [] };
  const fetchMock = vi.fn<typeof fetch>();
  /** What countdown-server was asked with, in order: the path, and the bearer. */
  const asked = () =>
    fetchMock.mock.calls.map(([url, init]) => [
      new URL(url as string).pathname,
      new Headers(init?.headers).get('Authorization')
    ]);

  beforeEach(() => {
    vi.stubGlobal('fetch', fetchMock.mockReset());
    // A key in the environment is the library's own business, and must not go to countdown-server.
    vi.stubEnv('ANTHROPIC_API_KEY', 'not-to-be-sent');
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it("asks countdown-server's route with the kiosk's token, and its secret when it has none", async () => {
    fetchMock.mockImplementation(() => Promise.resolve(Response.json(ANSWER)));
    const withToken = claudeThroughServer(deviceAuth({ getBearerToken: () => Promise.resolve('a-token') }));
    expect(await withToken(REQUEST, DEVICE)).toMatchObject({ content: ANSWER.content });
    await claudeThroughServer()(REQUEST, DEVICE);
    const path = '/api/devices/claude/v1/messages';
    expect(asked()).toEqual([
      [path, 'Bearer a-token'],
      [path, `Bearer ${DEVICE.secret}`]
    ]);
    const sent = new Headers(fetchMock.mock.calls[0]?.[1]?.headers);
    expect(sent.has('x-api-key')).toBe(false);
  });

  it('says at once that the answers of the day are used up, rather than waiting for more', async () => {
    const headers = { 'Retry-After': '86400' };
    fetchMock.mockImplementation(() => Promise.resolve(Response.json({ error: 'too many' }, { status: 429, headers })));
    await expect(claudeThroughServer()(REQUEST, DEVICE)).rejects.toThrow('429');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('says when countdown-server does not know the kiosk yet', async () => {
    fetchMock.mockImplementation(() => Promise.resolve(Response.json({ error: 'unauthorized' }, { status: 401 })));
    await expect(claudeThroughServer()(REQUEST, DEVICE)).rejects.toMatchObject({ reason: 'unregistered' });
  });
});
