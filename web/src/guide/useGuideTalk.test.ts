import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { GuideNews, GuideReply, ToolCall } from '../../../shared/src/guide';
import { deferred } from '../test/deferred';
import { MAX_TURNS_ALONE } from './talk';
import { BUSY_MS, EVENTS_MS, STALLED_MS, useGuideTalk } from './useGuideTalk';
import type { Outcome } from './useGuideTalk';

vi.mock('../countdown/registration', () => ({ deviceSecret: () => 'a-secret' }));
vi.mock('../countdown/server', () => ({ countdownApi: () => 'https://api.countdown.build' }));

type Turn = GuideNews & { start: boolean };
const turns: Turn[] = [];
/** What she answers in each turn, null being that she can't be reached; after the last, that she is listening. */
const replies: (GuideReply | null | Promise<GuideReply>)[] = [];
const reply = (say: string | null, tools: ToolCall[] = [], chips: string[] = []): GuideReply => ({ say, chips, tools });
const LISTENING = reply('Yes?', [], ['Nothing']);
const tool = (id: string, name: 'list_stops' | 'finish_setup' = 'list_stops'): ToolCall => ({ id, name, input: {} });
const fetchMock = vi.fn<(url: string, init: { body: string }) => Promise<Response>>(async (_, { body }) => {
  turns.push(JSON.parse(body) as Turn);
  const next = await (replies.length > 0 ? replies.shift() : LISTENING);
  return next ? Response.json(next) : new Response(null, { status: 502 });
});

const run = vi.fn<(call: ToolCall) => Promise<Outcome>>();
/** The conversation, in a setup where nothing is missing that she should be told of unless `missing` says so. */
const start = ({ missing = null as string | null, isNew = false, isWindowOpen = false } = {}) =>
  renderHook(() => useGuideTalk({ isReady: true, isNew, describe: () => 'the state', run, missing, isWindowOpen }));
const STEP_MS = 50;
const wait = async (ms: number) => {
  for (let elapsed = 0; elapsed < ms; elapsed += STEP_MS) {
    // eslint-disable-next-line no-await-in-loop -- one step after another
    await act(() => vi.advanceTimersByTimeAsync(STEP_MS));
  }
};

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('fetch', fetchMock);
  turns.length = 0;
  replies.length = 0;
  run.mockReset().mockResolvedValue({ text: 'Done.' });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('useGuideTalk', () => {
  it('has her words up before her tools are done, and runs those one after another', async () => {
    const slow = deferred<Outcome>();
    run.mockReturnValueOnce(slow.promise);
    replies.push(reply('Let me look.', [tool('a'), tool('b')]));
    const { result } = start({ isNew: true });
    await wait(100);
    expect(turns[0]).toMatchObject({ start: true, state: 'the state' });
    expect(result.current.talk).toMatchObject({ phase: 'working', say: 'Let me look.' });
    expect(run).toHaveBeenCalledTimes(1);
    slow.resolve({ text: 'Three stops.', isNews: true });
    await wait(100);
    expect(turns[1]).toMatchObject({
      start: false,
      results: [
        { id: 'a', text: 'Three stops.', isRefused: false },
        { id: 'b', text: 'Done.', isRefused: false }
      ]
    });
  });

  it('gives her what came of a tool with the next thing that happens, when it is nothing she has to hear now', async () => {
    replies.push(reply('Scan it.', [tool('a')]));
    const { result } = start();
    await wait(EVENTS_MS * 3);
    expect(turns).toHaveLength(1);
    act(() => result.current.tell('one'));
    await wait(EVENTS_MS / 2);
    act(() => result.current.tell('two'));
    await wait(EVENTS_MS + 100);
    expect(turns).toHaveLength(2);
    expect(turns[1]).toMatchObject({ events: ['one', 'two'], results: [{ id: 'a' }] });
  });

  it('goes on at once when a tool was refused, broke off, or came without a word', async () => {
    run.mockResolvedValueOnce({ text: 'Not yet.', isRefused: true }).mockRejectedValueOnce(new Error('broken'));
    replies.push(reply('There.', [tool('a')]), reply('There, then.', [tool('b')]), reply(null, [tool('c')]));
    start();
    await wait(300);
    expect(turns.slice(1).map(({ results }) => results[0])).toMatchObject([
      { id: 'a', text: 'Not yet.', isRefused: true },
      { id: 'b', isRefused: true },
      { id: 'c', text: 'Done.' }
    ]);
  });

  it('stops after so many turns with nobody doing anything, and goes on once they do', async () => {
    replies.push(...Array.from({ length: 50 }, (_, index) => reply('Again.', [tool(String(index))])));
    run.mockResolvedValue({ text: 'Not yet.', isRefused: true });
    const { result } = start();
    await wait(STALLED_MS * 5);
    expect(turns).toHaveLength(MAX_TURNS_ALONE);
    expect(result.current.talk.isStuck).toBe(true);
    // What goes on by itself doesn't set her off again; what they do does.
    act(() => result.current.tell('sign_in_failed(closed)'));
    await wait(STALLED_MS);
    expect(turns).toHaveLength(MAX_TURNS_ALONE);
    replies.length = 0;
    act(() => result.current.tell('code_wanted', { isTheirs: true }));
    await wait(EVENTS_MS + 100);
    expect(turns).toHaveLength(MAX_TURNS_ALONE + 1);
    expect(turns.at(-1)).toMatchObject({ events: ['sign_in_failed(closed)', 'code_wanted'], results: [{}] });
    expect(result.current.talk.isStuck).toBe(false);
  });

  it('tells her of a thing that happens just as a turn is taken, before the page is drawn again', async () => {
    const { result } = start();
    await act(async () => {
      result.current.tell('signed_in(Max)');
      // The turn's timer fires first: the page is drawn again only as this ends.
      await vi.advanceTimersByTimeAsync(0);
    });
    await wait(EVENTS_MS * 2);
    expect(turns.flatMap(({ events }) => events)).toEqual(['signed_in(Max)']);
  });

  it('loses nothing while she can’t be reached: what was said, what happened and what came of a tool', async () => {
    replies.push(reply('Look.', [tool('a')]), null, null);
    const { result } = start();
    await wait(100);
    act(() => result.current.say('Hello?'));
    await wait(100);
    expect(result.current.talk).toMatchObject({ phase: 'lost', say: 'Look.' });
    act(() => result.current.tell('key_saved'));
    await wait(STALLED_MS * 3);
    expect(turns).toHaveLength(2);
    act(() => result.current.retry());
    await wait(100);
    expect(result.current.talk.phase).toBe('lost');
    act(() => result.current.retry());
    await wait(100);
    expect(turns).toHaveLength(4);
    const everything = { said: 'Hello?', events: ['key_saved'], results: [{ id: 'a', text: 'Done.' }] };
    expect(turns.slice(2)).toMatchObject([everything, everything]);
    expect(result.current.talk).toMatchObject({ phase: 'idle', say: 'Yes?' });
  });

  it('keeps what they can answer while something only happens, and takes what they say as she thinks next', async () => {
    const thought = deferred<GuideReply>();
    replies.push(reply('Is this yours?', [], ['Yes', 'No']), thought.promise);
    const { result } = start();
    await wait(100);
    act(() => result.current.tell('key_saved'));
    await wait(EVENTS_MS + 100);
    expect(result.current.talk).toMatchObject({ phase: 'thinking', isAnswering: false, chips: ['Yes', 'No'] });
    act(() => result.current.say('Yes'));
    expect(result.current.talk.chips).toEqual([]);
    thought.resolve(reply(null));
    await wait(100);
    expect(turns).toHaveLength(3);
    expect(turns[2]).toMatchObject({ said: 'Yes', events: [] });
  });

  it('tells her which words an answer is to when she has said something else by then', async () => {
    const thought = deferred<GuideReply>();
    replies.push(reply('Music off at night?', [], ['Yes', 'No']), thought.promise);
    const { result } = start();
    await wait(100);
    act(() => result.current.tell('phones_heard(1: Galaxy)'));
    await wait(EVENTS_MS + 100);
    act(() => result.current.say('Yes'));
    thought.resolve(reply('Is Galaxy your phone?', [], ['Yes', 'No']));
    await wait(100);
    expect(turns[2]?.said).toBe('To your earlier words, "Music off at night?": Yes');
  });

  it('is not told that something is missing while there is something to tap', async () => {
    replies.push(reply('Is this yours?', [], ['Yes', 'No']));
    start({ missing: '- location' });
    await wait(STALLED_MS * 3);
    expect(turns).toHaveLength(1);
  });

  it('looks once at Spotify’s window when nothing comes of it, and then leaves them time there', async () => {
    replies.push(...Array.from({ length: 9 }, () => reply('Tap Agree, in the window.')));
    const { result } = start({ missing: '- spotify', isWindowOpen: true });
    await wait(STALLED_MS + 500);
    expect(turns.map(({ check }) => check)).toEqual([null, '- spotify']);
    await wait(BUSY_MS - 1000);
    expect(turns).toHaveLength(2);
    // There is a way on for someone who got nowhere, too.
    await wait(BUSY_MS + 2000);
    expect(turns).toHaveLength(3);
    expect(result.current.talk.isStuck).toBe(true);
  });
});
