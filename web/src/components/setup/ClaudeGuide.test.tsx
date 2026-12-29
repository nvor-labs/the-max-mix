import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { deferred } from '../../test/deferred';
import { SETTLE_MS } from '../../hooks/useClaudeGuide';
import ClaudeGuide from './ClaudeGuide';

const fetchMock = vi.fn<typeof fetch>();
const says = (say: string, chips: string[] = []) => Promise.resolve(Response.json({ say, chips }));
/** What the kiosk's service was asked, in order. */
const turns = () => fetchMock.mock.calls.map(([, init]) => JSON.parse(init?.body as string) as unknown);
const settle = () => act(() => vi.advanceTimersByTimeAsync(SETTLE_MS));
const tap = async (name: string) => {
  fireEvent.click(screen.getByRole('button', { name }));
  await act(() => vi.advanceTimersByTimeAsync(0));
};

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('fetch', fetchMock.mockReset());
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('ClaudeGuide', () => {
  it('says what to do on each page once it has settled, and starts a conversation only once', async () => {
    fetchMock.mockImplementationOnce(() => says('Scan it.')).mockImplementationOnce(() => says('Now Spotify.'));
    const { rerender } = render(<ClaudeGuide scene="account" isNew />);
    expect(screen.getByRole('img', { name: 'Claude is thinking' })).toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
    await settle();
    expect(screen.getByRole('status')).toHaveTextContent('Scan it.');

    // A page that only waits says nothing, and one that lasts a moment is never shown to him.
    rerender(<ClaudeGuide scene={null} isNew />);
    await settle();
    rerender(<ClaudeGuide scene="passing" isNew />);
    rerender(<ClaudeGuide scene="spotify" isNew />);
    await settle();
    expect(screen.getByRole('status')).toHaveTextContent('Now Spotify.');
    expect(turns()).toEqual([{ start: true }, {}]);
  });

  it('passes on the answer that was tapped', async () => {
    fetchMock
      .mockImplementationOnce(() => says('Scan it.', ['It won’t scan', 'Help']))
      .mockImplementationOnce(() => says('Hold it closer.'));
    render(<ClaudeGuide scene="account" isNew={false} />);
    await settle();
    await tap('It won’t scan');
    expect(screen.getByRole('status')).toHaveTextContent('Hold it closer.');
    expect(screen.queryByRole('button', { name: 'Help' })).not.toBeInTheDocument();
    expect(turns()).toEqual([{}, { said: 'It won’t scan' }]);
  });

  it('drops what he says about a page that is gone', async () => {
    const late = deferred<Response>();
    fetchMock.mockReturnValueOnce(late.promise).mockImplementationOnce(() => says('New page.'));
    const { rerender } = render(<ClaudeGuide scene="account" isNew={false} />);
    await settle();
    rerender(<ClaudeGuide scene="spotify" isNew={false} />);
    await settle();
    late.resolve(Response.json({ say: 'Old page.', chips: [] }));
    await settle();
    expect(screen.getByRole('status')).toHaveTextContent('New page.');
  });

  it('puts the bubble away and back at a tap, and brings it back for the next page', async () => {
    fetchMock.mockImplementation(() => says('Scan it.'));
    const { rerender } = render(<ClaudeGuide scene="account" isNew={false} />);
    await settle();
    await tap('Hide what Claude says');
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    await tap('Show what Claude says');
    expect(screen.getByRole('status')).toBeInTheDocument();
    await tap('Hide what Claude says');
    rerender(<ClaudeGuide scene="spotify" isNew={false} />);
    await settle();
    expect(screen.getByRole('status')).toHaveTextContent('Scan it.');
  });

  it('sleeps when he can’t be reached, and a tap asks him again', async () => {
    fetchMock
      .mockRejectedValueOnce(new Error('no service'))
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockImplementationOnce(() => says('Morning.'));
    render(<ClaudeGuide scene="account" isNew />);
    await settle();
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    await tap('Wake Claude');
    await tap('Wake Claude');
    expect(screen.getByRole('status')).toHaveTextContent('Morning.');
    // The conversation starts with the first turn that got through.
    expect(turns()).toEqual([{ start: true }, { start: true }, { start: true }]);
  });
});
