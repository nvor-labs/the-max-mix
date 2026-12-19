import { Profiler } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { clearLyricsCache } from '../hooks/useLyrics';
import type { Lyrics, LyricsProvider } from '../lyrics/types';
import { DEFAULT_LYRICS_STYLE, setLyricsStyle } from '../utils/lyricsStyle';
import LyricsPanel from './LyricsPanel';

const track = { id: 't1', name: 'Placeholder Song', artists: [{ name: 'Placeholder Artist' }], duration_ms: 200_000 };
const synced: Lyrics = {
  kind: 'synced',
  lines: [
    { timeMs: 1000, text: 'First placeholder' },
    { timeMs: 2000, text: '' },
    { timeMs: 3000, text: 'Second placeholder' },
    { timeMs: 4000, text: 'Second placeholder' }
  ],
  source: 'Test'
};

const NO_BREAK_SPACE = '\u{A0}';
const flush = () => act(async () => {});
const providerOf = (result: Lyrics | null) => vi.fn<LyricsProvider>().mockResolvedValue(result);

function renderPanel(props: Partial<Parameters<typeof LyricsPanel>[0]> = {}) {
  return render(<LyricsPanel track={track} progressMs={0} {...props} />);
}

beforeEach(() => clearLyricsCache());
afterEach(() => vi.useRealTimers());

describe('LyricsPanel', () => {
  it('asks the provider for the current track and lights up each line half a second early', async () => {
    const provider = providerOf(synced);
    const { rerender } = renderPanel({ provider, progressMs: 2500 });
    expect(screen.getByRole('status')).toHaveTextContent('Looking for the lyrics');
    await flush();
    expect(provider).toHaveBeenCalledWith(
      { title: 'Placeholder Song', artist: 'Placeholder Artist', durationMs: 200_000 },
      expect.any(AbortSignal)
    );
    const list = screen.getByRole('list', { name: 'Lyrics of Placeholder Song' });
    expect(list).toHaveClass('is-synced');
    const lines = screen.getAllByRole('listitem');
    expect(lines.map(line => line.textContent)).toEqual([
      'First placeholder',
      '♪',
      'Second placeholder',
      'Second placeholder'
    ]);
    // The third line starts at 3s, so it is current from 2.5s; the lines before it stay lit, the ones after it do not.
    expect(lines[2]).toHaveAttribute('aria-current', 'true');
    expect(lines.map(line => line.classList.contains('is-reached'))).toEqual([true, true, true, false]);

    rerender(<LyricsPanel track={track} progressMs={3500} provider={provider} />);
    expect(screen.getAllByRole('listitem')[3]).toHaveAttribute('aria-current', 'true');
    expect(provider).toHaveBeenCalledTimes(1);
  });

  it('takes its type size and alignment from the Synced Lyrics settings, as soon as they change', async () => {
    renderPanel({ provider: providerOf(synced) });
    await flush();
    const list = screen.getByRole('list', { name: 'Lyrics of Placeholder Song' });
    expect(list.style.getPropertyValue('--lyrics-scale')).toBe('0.7');
    expect(list).toHaveStyle({ textAlign: 'left' });

    act(() => setLyricsStyle({ size: 'x-large', align: 'center' }));
    expect(list.style.getPropertyValue('--lyrics-scale')).toBe('1');
    expect(list).toHaveStyle({ textAlign: 'center' });
    act(() => setLyricsStyle(DEFAULT_LYRICS_STYLE));
  });

  it('lights up the line being sung word by word when its source times each word', async () => {
    const worded: Lyrics = {
      kind: 'synced',
      lines: [
        { timeMs: 1000, text: 'Earlier line' },
        {
          timeMs: 3000,
          text: 'Placeholder words here',
          words: [
            { timeMs: 3000, text: 'Placeholder ' },
            { timeMs: 3500, text: 'words ' },
            { timeMs: 4000, text: 'here' }
          ]
        },
        { timeMs: 6000, text: 'Later line' }
      ],
      source: 'Test'
    };
    // Half a second early: at 3.1s the second word (3.5s) is lit, the third (4s) is not.
    renderPanel({ provider: providerOf(worded), progressMs: 3100 });
    await flush();
    const [earlier, current, later] = screen.getAllByRole('listitem');
    expect(current).toHaveTextContent('Placeholder words here');
    expect(current).toHaveAttribute('aria-current', 'true');
    expect(current).not.toHaveClass('is-reached');
    expect(earlier).toHaveClass('is-reached');
    expect(later).not.toHaveClass('is-reached');
    const words = current?.querySelectorAll('.lyrics-word') ?? [];
    expect([...words].map(word => word.classList.contains('is-reached'))).toEqual([true, true, false]);
  });

  it('moves on between position updates while the song plays', async () => {
    vi.useFakeTimers();
    renderPanel({ provider: providerOf(synced), progressMs: 2600, playing: true });
    await flush();
    expect(screen.getAllByRole('listitem')[2]).toHaveAttribute('aria-current', 'true');
    // No new position arrives, but a second later the next line (4s) is lit, half a second early.
    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(screen.getAllByRole('listitem')[3]).toHaveAttribute('aria-current', 'true');
  });

  it('draws again only when the line being sung changes, not at each step between position updates', async () => {
    vi.useFakeTimers();
    let commits = 0;
    render(
      <Profiler id="lyrics" onRender={() => (commits += 1)}>
        <LyricsPanel track={track} progressMs={1000} playing provider={providerOf(synced)} />
      </Profiler>
    );
    await flush();
    expect(screen.getAllByRole('listitem')[0]).toHaveAttribute('aria-current', 'true');
    const drawn = commits;
    // 1.5s, lit half a second early, to 2.4s: the second line (2s) lights up once on the way.
    for (let step = 0; step < 9; step++) {
      act(() => {
        vi.advanceTimersByTime(100);
      });
    }
    expect(screen.getAllByRole('listitem')[1]).toHaveAttribute('aria-current', 'true');
    expect(commits - drawn).toBe(1);
  });

  it('in sync mode, takes the tapped line as the one being sung now and says so', async () => {
    const onSynced = vi.fn();
    const provider = providerOf(synced);
    const { rerender } = renderPanel({ provider, progressMs: 0 });
    await flush();
    expect(screen.queryByRole('button', { name: 'Second placeholder' })).not.toBeInTheDocument();
    rerender(<LyricsPanel track={track} progressMs={0} provider={provider} syncing onSynced={onSynced} />);
    const [line] = screen.getAllByRole('button', { name: 'Second placeholder' });
    if (!line) throw new Error('Expected the line to be a button');
    fireEvent.click(line);
    expect(onSynced).toHaveBeenCalledTimes(1);
    rerender(<LyricsPanel track={track} progressMs={0} provider={provider} />);
    expect(screen.getAllByRole('listitem')[2]).toHaveAttribute('aria-current', 'true');
    expect(screen.queryByRole('button', { name: 'Second placeholder' })).not.toBeInTheDocument();
  });

  it('caps how far one tap moves the timing', async () => {
    const long: Lyrics = {
      kind: 'synced',
      lines: [
        { timeMs: 1000, text: 'Opening placeholder' },
        { timeMs: 30_000, text: 'Much later placeholder' }
      ],
      source: 'Test'
    };
    renderPanel({ provider: providerOf(long), progressMs: 2000, syncing: true });
    await flush();
    fireEvent.click(screen.getByRole('button', { name: 'Much later placeholder' }));
    expect(screen.getAllByRole('listitem')[0]).toHaveAttribute('aria-current', 'true');
  });

  it('has nothing to tap for plain lyrics', async () => {
    renderPanel({
      provider: providerOf({ kind: 'plain', lines: ['Plain placeholder'], source: 'Test' }),
      syncing: true
    });
    await flush();
    expect(screen.queryByRole('button', { name: 'Plain placeholder' })).not.toBeInTheDocument();
  });

  it('remembers lyrics, so reopening the panel makes no new request', async () => {
    const provider = providerOf(synced);
    const { unmount } = renderPanel({ provider });
    await flush();
    unmount();
    renderPanel({ provider });
    expect(screen.getAllByRole('listitem')).toHaveLength(4);
    expect(provider).toHaveBeenCalledTimes(1);
  });

  it.each(['wheel', 'touch', 'scrollbar', 'ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' '])(
    'pauses following on %s input and resumes at the current line',
    async input => {
      vi.useFakeTimers();
      const provider = providerOf(synced);
      const { rerender } = renderPanel({ provider, progressMs: 500 });
      await flush();
      const list = screen.getByRole('list');
      Object.defineProperty(list, 'clientHeight', { value: 100 });
      for (const [index, line] of screen.getAllByRole('listitem').entries()) {
        Object.defineProperties(line, { offsetTop: { value: index * 100 }, clientHeight: { value: 20 } });
      }
      rerender(<LyricsPanel track={track} progressMs={2500} provider={provider} />);
      expect(list.scrollTop).toBe(140);
      expect(list).toHaveAttribute('tabindex', '0');
      if (input === 'wheel') fireEvent.wheel(list, { deltaY: -100 });
      else if (input === 'touch' || input === 'scrollbar') {
        fireEvent.pointerDown(list, { pointerType: input === 'touch' ? 'touch' : 'mouse' });
      } else fireEvent.keyDown(list, { key: input });
      list.scrollTop = 17;
      rerender(<LyricsPanel track={track} progressMs={3500} provider={provider} />);
      expect(list.scrollTop).toBe(17);
      expect(screen.getAllByRole('listitem')[3]).toHaveAttribute('aria-current', 'true');
      expect(list).toHaveAttribute('data-following', 'false');

      // Left alone for a few seconds, the lyrics follow the song again.
      act(() => {
        vi.advanceTimersByTime(8000);
      });
      expect(list).toHaveAttribute('data-following', 'true');
      expect(list.scrollTop).toBe(240);
    }
  );

  it('does not interpret automatic scroll events or Tab as manual reading', async () => {
    renderPanel({ provider: providerOf(synced) });
    await flush();
    fireEvent.scroll(screen.getByRole('list'));
    fireEvent.keyDown(screen.getByRole('list'), { key: 'Tab' });
    expect(screen.getByRole('list')).toHaveAttribute('data-following', 'true');
  });

  it.each([
    [{ ...track, id: 't2' }, track],
    [
      { title: 'Next song', artist: 'Next artist' },
      { title: 'Previous song', artist: 'Previous artist' }
    ]
  ])('resets reading mode on track changes, including returning to an earlier track', async (next, previous) => {
    const provider = providerOf(synced);
    const { rerender } = renderPanel({ provider, track: previous });
    await flush();
    fireEvent.wheel(screen.getByRole('list'), { deltaY: 100 });
    expect(screen.getByRole('list')).toHaveAttribute('data-following', 'false');
    rerender(<LyricsPanel track={next} progressMs={0} provider={provider} />);
    await flush();
    expect(screen.getByRole('list')).toHaveAttribute('data-following', 'true');
    rerender(<LyricsPanel track={previous} progressMs={0} provider={provider} />);
    await flush();
    expect(screen.getByRole('list')).toHaveAttribute('data-following', 'true');
  });

  it('shows plain lyrics without following the song', async () => {
    const provider = providerOf({ kind: 'plain', lines: ['Plain placeholder', ''], source: 'Test' });
    const { rerender } = renderPanel({ provider });
    await flush();
    const lines = screen.getAllByRole('listitem');
    expect(lines.map(line => line.textContent)).toEqual(['Plain placeholder', NO_BREAK_SPACE]);
    expect(lines[0]).not.toHaveAttribute('aria-current');
    const list = screen.getByRole('list');
    list.scrollTop = 17;
    fireEvent.wheel(list, { deltaY: 100 });
    rerender(<LyricsPanel track={track} progressMs={4200} provider={provider} />);
    expect(list.scrollTop).toBe(17);
  });

  it.each([
    ['missing', null, 'No lyrics for this one.'],
    ['instrumental', { kind: 'instrumental', source: 'Test' } as const, 'Instrumental.']
  ])('says when the lyrics are %s', async (_, result, message) => {
    renderPanel({ provider: providerOf(result) });
    await flush();
    expect(screen.getByRole('heading', { name: message })).toBeInTheDocument();
  });

  it('asks for something to play when there is no track', () => {
    const provider = providerOf(synced);
    renderPanel({ provider, track: undefined });
    expect(screen.getByRole('heading', { name: 'Nothing to sing along to yet.' })).toBeInTheDocument();
    expect(provider).not.toHaveBeenCalled();
  });

  it('looks a track without an id up by title and artist', async () => {
    const provider = providerOf(synced);
    renderPanel({ provider, track: { title: 'Demo title', artist: 'Demo artist' } });
    await flush();
    expect(provider).toHaveBeenCalledWith({ title: 'Demo title', artist: 'Demo artist' }, expect.any(AbortSignal));
  });

  it('shows a failure and tries again on request', async () => {
    const provider = vi
      .fn<LyricsProvider>()
      .mockRejectedValueOnce(new Error('Could not reach the lyrics service.'))
      .mockResolvedValueOnce(synced);
    renderPanel({ provider });
    await flush();
    expect(screen.getByRole('alert')).toHaveTextContent('Could not reach the lyrics service.');
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await flush();
    expect(provider).toHaveBeenCalledTimes(2);
    expect(screen.getAllByRole('listitem')).toHaveLength(4);
  });

  it('says it is looking while looking up lyrics', () => {
    const provider = vi.fn<LyricsProvider>().mockImplementation(() => new Promise(() => {}));
    renderPanel({ provider });
    expect(screen.getByText('Looking for the lyrics...')).toBeInTheDocument();
  });

  it('drops the answer for a track that is no longer playing', async () => {
    let resolveFirst: (lyrics: Lyrics | null) => void = () => {};
    const provider = vi
      .fn<LyricsProvider>()
      .mockImplementationOnce(() => new Promise(resolve => (resolveFirst = resolve)))
      .mockResolvedValueOnce(null);
    const { rerender } = renderPanel({ provider });
    const next = { id: 't2', name: 'Next placeholder', artists: [{ name: 'Someone' }] };
    rerender(<LyricsPanel track={next} progressMs={0} provider={provider} />);
    expect(provider.mock.calls[0]?.[1].aborted).toBe(true);
    await flush();
    resolveFirst(synced);
    await flush();
    expect(screen.getByRole('heading', { name: 'No lyrics for this one.' })).toBeInTheDocument();
  });
});
