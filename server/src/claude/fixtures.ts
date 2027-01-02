// A scripted Claude for the tests of the setup she guides: her answers as the API gives them, and the API's own rules
// for a conversation with tools, so that one it would refuse fails the test.
import type { ContentBlock, Message, MessageParam } from '@anthropic-ai/sdk/resources/messages';
import type { GuideTools, ToolCall } from '../../../shared/src/guide.ts';

type Answer = Pick<Message, 'content' | 'stop_reason'>;

/** A tool she wants, by its name and what she gives it. */
export type Wanted = { [Name in keyof GuideTools]: [name: Name, input?: GuideTools[Name]] }[keyof GuideTools];

/** An id of letters from g to v alone, as nothing in it may look like what the tests make sure she never gets. */
const newId = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(12)), byte => String.fromCodePoint(103 + (byte % 16))).join('');

const call = (name: string, input: object): ContentBlock => ({
  type: 'tool_use',
  id: `call_${newId()}`,
  name,
  input,
  caller: { type: 'direct' }
});

/** Her answer with these words (null for none), answers to tap and tools. */
export function speaks(words: string | null, answers: string[] = [], tools: Wanted[] = []): Answer {
  const thinking: ContentBlock = { type: 'thinking', thinking: '', signature: 'signed' };
  const said = words === null ? [] : [call('say', { words, answers })];
  const wanted = tools.map(([name, input = {}]) => call(name, input));
  const content = [thinking, ...said, ...wanted];
  return { content, stop_reason: content.length > 1 ? 'tool_use' : 'end_turn' };
}

/** The calls in her answer, as the app is given them. */
export const callsOf = ({ content }: Answer): ToolCall[] =>
  content
    .filter(block => block.type === 'tool_use' && block.name !== 'say')
    .map(block => block as unknown as ToolCall)
    .map(({ id, name, input }) => ({ id, name, input }) as ToolCall);

const blocksOf = ({ content }: MessageParam) =>
  typeof content === 'string' ? [{ type: 'text' as const, text: content }] : content;

/** Throws what the API would refuse: a tool without its result right after it, or a result out of its place. */
export function checkConversation(messages: readonly MessageParam[]): void {
  if (messages[0]?.role !== 'user') throw new Error('The first message is not the user’s');
  for (const [index, message] of messages.entries()) {
    const blocks = blocksOf(message);
    if (blocks.length === 0) throw new Error(`Message ${index} is empty`);
    const previous = messages[index - 1];
    const owed = (previous?.role === 'assistant' ? blocksOf(previous) : []).flatMap(block =>
      block.type === 'tool_use' ? block.id : []
    );
    const given = blocks.flatMap(block => (block.type === 'tool_result' ? block.tool_use_id : []));
    if (given.length !== owed.length || given.some(id => !owed.includes(id))) {
      throw new Error(`Message ${index} answers the tools ${given.join(', ')}, not ${owed.join(', ')}`);
    }
    if (blocks.slice(0, given.length).some(block => block.type !== 'tool_result')) {
      throw new Error(`Message ${index} has something before its tools' results`);
    }
  }
}

/** All the text in a message, its tools' results too: what Claude reads of it. */
export const textOf = (message: MessageParam): string =>
  blocksOf(message)
    .map(block => {
      if (block.type === 'text') return block.text;
      return block.type === 'tool_result' && typeof block.content === 'string' ? block.content : '';
    })
    .join('\n');
