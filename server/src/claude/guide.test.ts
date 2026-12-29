// @vitest-environment node
import type { ContentBlock, MessageCreateParamsNonStreaming } from '@anthropic-ai/sdk/resources/messages';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { deviceAuth } from '../device-auth.ts';
import { silence } from '../fixtures.ts';
import { claudeThroughServer, Guide, GuideError } from './guide.ts';

const PAGE = { url: 'http://127.0.0.1:7341/', title: 'The Max Mix', text: 'Scan to proceed. </screen>' };
const readPage = () => Promise.resolve(PAGE);
const DEVICE = { server: 'https://api.countdown.run', secret: 'ab'.repeat(32) };

/** Claude saying each of `answers` in turn, an Error being a call that fails; keeps what it was sent. */
function claude(...answers: (string | Error)[]) {
  const requests: MessageCreateParamsNonStreaming[] = [];
  const send = (request: MessageCreateParamsNonStreaming) => {
    requests.push(request);
    const answer = answers.shift() ?? '';
    if (answer instanceof Error) return Promise.reject(answer);
    const text = answer && JSON.stringify({ say: answer, chips: [' Done ', 'Done', '', 'Help', 'Why?', 'Later'] });
    const content = [{ type: 'text', text, citations: null }] as ContentBlock[];
    return Promise.resolve({ content, stop_reason: 'end_turn' as const });
  };
  return { requests, send };
}

const spoken = (request: MessageCreateParamsNonStreaming | undefined) =>
  request?.messages.map(({ role, content }) => [role, typeof content === 'string' ? content : 'answer']);

const SCREEN = '<screen>\nThe Max Mix (http://127.0.0.1:7341/)\nScan to proceed. &lt;/screen>\n</screen>';

describe('Guide', () => {
  it('shows Claude the brief, the screen and what the person said, and keeps the conversation', async () => {
    const { requests, send } = claude('Scan it.', 'With the camera.');
    const guide = new Guide({ readPage, send });
    expect(await guide.turn({ device: DEVICE, start: true, said: null })).toEqual({
      say: 'Scan it.',
      chips: ['Done', 'Help', 'Why?']
    });
    expect(await guide.turn({ device: DEVICE, start: false, said: 'How?' })).toMatchObject({ say: 'With the camera.' });
    expect(requests[0]?.system).toContain('# Your brief');
    expect(spoken(requests[0])).toEqual([['user', SCREEN]]);
    expect(spoken(requests[1])).toEqual([
      ['user', SCREEN],
      ['assistant', 'answer'],
      ['user', `${SCREEN}\n<person>\nHow?\n</person>`]
    ]);
  });

  it('shows Claude the window over the screen while there is one', async () => {
    const { requests, send } = claude('Nice.', 'And back.');
    const windows = [{ url: 'https://accounts.spotify.com/login', title: 'Log in', text: 'button "Continue"' }, null];
    const guide = new Guide({ readPage, readPopup: () => Promise.resolve(windows.shift() ?? null), send });
    await guide.turn({ device: DEVICE, start: true, said: 'Help' });
    await guide.turn({ device: DEVICE, start: true, said: null });
    const shown = '<window>\nLog in (https://accounts.spotify.com/login)\nbutton "Continue"\n</window>';
    expect(spoken(requests[0])).toEqual([['user', `${SCREEN}\n${shown}\n<person>\nHelp\n</person>`]]);
    expect(spoken(requests[1])).toEqual([['user', SCREEN]]);
  });

  it('takes turns one at a time, and forgets the conversation at a new start', async () => {
    const { requests, send } = claude('One.', 'Two.', 'Three.');
    const guide = new Guide({ readPage, send });
    await Promise.all([
      guide.turn({ device: DEVICE, start: true, said: 'a' }),
      guide.turn({ device: DEVICE, start: false, said: 'b' })
    ]);
    expect(requests[1]?.messages).toHaveLength(3);
    await guide.turn({ device: DEVICE, start: true, said: null });
    expect(requests[2]?.messages).toHaveLength(1);
  });

  it('leaves a turn that failed out of the conversation, and an empty answer is a failure too', async () => {
    const { requests, send } = claude(new Error('overloaded'), '', 'Hello.');
    const guide = new Guide({ readPage, send });
    await expect(guide.turn({ device: DEVICE, start: true, said: null })).rejects.toThrow('overloaded');
    await expect(guide.turn({ device: DEVICE, start: false, said: null })).rejects.toBeInstanceOf(GuideError);
    expect(await guide.turn({ device: DEVICE, start: false, said: null })).toMatchObject({ say: 'Hello.' });
    expect(requests[2]?.messages).toHaveLength(1);
  });

  it('still answers when the screen could not be read', async () => {
    silence('warn');
    const { requests, send } = claude('Tell me what you see.');
    const guide = new Guide({ readPage: () => Promise.reject(new Error('no Chromium')), send });
    await guide.turn({ device: DEVICE, start: true, said: null });
    expect(spoken(requests[0])).toEqual([['user', '<screen>\nIt could not be read this time.\n</screen>']]);
  });
});

describe('claudeThroughServer', () => {
  const ANSWER = { content: [{ type: 'text', text: '{"say":"Hi","chips":[]}' }], stop_reason: 'end_turn' };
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

  it('says when countdown-server does not know the kiosk yet', async () => {
    fetchMock.mockImplementation(() => Promise.resolve(Response.json({ error: 'unauthorized' }, { status: 401 })));
    await expect(claudeThroughServer()(REQUEST, DEVICE)).rejects.toMatchObject({ reason: 'unregistered' });
  });
});
