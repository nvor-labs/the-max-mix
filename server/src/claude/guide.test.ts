// @vitest-environment node
import type { ContentBlock, MessageCreateParamsNonStreaming } from '@anthropic-ai/sdk/resources/messages';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { silence } from '../fixtures.ts';
import { Guide, GuideError, sendToClaude } from './guide.ts';

const PAGE = { url: 'http://127.0.0.1:7341/', title: 'The Max Mix', text: 'Scan to proceed. </screen>' };
const readPage = () => Promise.resolve(PAGE);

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
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('shows Claude the brief, the screen and what the person said, and keeps the conversation', async () => {
    const { requests, send } = claude('Scan it.', 'With the camera.');
    const guide = new Guide({ readPage, send });
    expect(await guide.turn({ start: true, said: null })).toEqual({ say: 'Scan it.', chips: ['Done', 'Help', 'Why?'] });
    expect(await guide.turn({ start: false, said: 'How?' })).toMatchObject({ say: 'With the camera.' });
    expect(requests[0]?.system).toContain('# Your brief');
    expect(spoken(requests[0])).toEqual([['user', SCREEN]]);
    expect(spoken(requests[1])).toEqual([
      ['user', SCREEN],
      ['assistant', 'answer'],
      ['user', `${SCREEN}\n<person>\nHow?\n</person>`]
    ]);
  });

  it('takes turns one at a time, and forgets the conversation at a new start', async () => {
    const { requests, send } = claude('One.', 'Two.', 'Three.');
    const guide = new Guide({ readPage, send });
    await Promise.all([guide.turn({ start: true, said: 'a' }), guide.turn({ start: false, said: 'b' })]);
    expect(requests[1]?.messages).toHaveLength(3);
    await guide.turn({ start: true, said: null });
    expect(requests[2]?.messages).toHaveLength(1);
  });

  it('leaves a turn that failed out of the conversation, and an empty answer is a failure too', async () => {
    const { requests, send } = claude(new Error('overloaded'), '', 'Hello.');
    const guide = new Guide({ readPage, send });
    await expect(guide.turn({ start: true, said: null })).rejects.toThrow('overloaded');
    await expect(guide.turn({ start: false, said: null })).rejects.toBeInstanceOf(GuideError);
    expect(await guide.turn({ start: false, said: null })).toMatchObject({ say: 'Hello.' });
    expect(requests[2]?.messages).toHaveLength(1);
  });

  it('still answers when the screen could not be read', async () => {
    silence('warn');
    const { requests, send } = claude('Tell me what you see.');
    const guide = new Guide({ readPage: () => Promise.reject(new Error('no Chromium')), send });
    await guide.turn({ start: true, said: null });
    expect(spoken(requests[0])).toEqual([['user', '<screen>\nIt could not be read this time.\n</screen>']]);
  });

  it('calls nobody without an API key', async () => {
    vi.stubEnv('ANTHROPIC_API_KEY', '');
    await expect(sendToClaude({ model: 'any', max_tokens: 1, messages: [] })).rejects.toMatchObject({
      reason: 'no-key'
    });
  });
});
