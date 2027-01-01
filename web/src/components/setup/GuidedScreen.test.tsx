import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { deferred } from '../../test/deferred';
import userEvent from '../../test/user';
import GuidedScreen from './GuidedScreen';
import type { GuidedScreenProps } from './GuidedScreen';

const onAnswer = vi.fn();
const onRetry = vi.fn();
const onDone = vi.fn();
const show = (props: Partial<GuidedScreenProps> = {}) => (
  <GuidedScreen
    say="Scan it."
    chips={['It won’t scan', 'Help']}
    mood="talking"
    stage={{ kind: 'none' }}
    isUnreachable={false}
    onAnswer={onAnswer}
    onRetry={onRetry}
    onDone={onDone}
    {...props}
  />
);
const box = () => screen.queryByRole('textbox', { name: 'Write to Motherboard. Never a password or a code.' });
const buttons = () => screen.queryAllByRole('button').map(button => button.textContent);

beforeEach(() => {
  vi.clearAllMocks();
});

describe('GuidedScreen', () => {
  it('says what it is given, and passes on the answer that is tapped', async () => {
    const { rerender } = render(show());
    expect(screen.getByRole('status')).toHaveTextContent('Scan it.');
    await userEvent.click(screen.getByRole('button', { name: 'It won’t scan' }));
    expect(onAnswer).toHaveBeenCalledExactlyOnceWith('It won’t scan');
    rerender(show({ say: null, chips: [], mood: 'thinking' }));
    expect(screen.getByRole('img', { name: 'Motherboard is thinking' })).toBeInTheDocument();
  });

  it('passes on what is typed once it is sent, and empties the box', async () => {
    render(show());
    const field = screen.getByRole('textbox');
    expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled();
    await userEvent.type(field, '  Where is the camera? ');
    expect(onAnswer).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: 'Send' }));
    expect(onAnswer).toHaveBeenCalledExactlyOnceWith('Where is the camera?');
    expect(field).toHaveValue('');
    // The keyboard goes with the focus.
    expect(field).not.toHaveFocus();
    await userEvent.type(field, '   {Enter}');
    expect(onAnswer).toHaveBeenCalledTimes(1);
  });

  it('has no box beside Spotify’s window, nor beside the number keys', () => {
    const { rerender } = render(show());
    expect(box()).toBeInTheDocument();
    rerender(show({ stage: { kind: 'window' } }));
    expect(box()).not.toBeInTheDocument();
    rerender(show({ stage: { kind: 'number_pad' } }));
    expect(box()).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Help' })).toBeInTheDocument();
  });

  it('says that the guide can’t be reached, with only Try again to tap', async () => {
    render(show({ isUnreachable: true, mood: 'asleep' }));
    expect(screen.getByRole('status')).toHaveTextContent(
      'Motherboard can’t be reached right now. Nothing you’ve done is lost.'
    );
    expect(box()).not.toBeInTheDocument();
    expect(buttons()).toEqual(['Try again']);
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it('ends on one button, which is there even when the guide can’t be reached', async () => {
    const { rerender } = render(show({ stage: { kind: 'complete' } }));
    expect(buttons()).toEqual(['Done']);
    expect(box()).not.toBeInTheDocument();
    rerender(show({ stage: { kind: 'complete' }, isUnreachable: true }));
    expect(screen.getByRole('status')).toHaveTextContent('Setup complete');
    expect(buttons()).toEqual(['Done']);
    await userEvent.click(screen.getByRole('button', { name: 'Done' }));
    expect(onDone).toHaveBeenCalledTimes(1);
  });

  it('names the pictures, which have no words beside them, for a screen reader', () => {
    const { rerender } = render(show({ stage: { kind: 'setup_code', address: 'https://countdown.build/pair' } }));
    expect(screen.getByRole('img', { name: 'QR code to set up this screen on your phone' })).toBeInTheDocument();
    rerender(show({ stage: { kind: 'pick_in_spotify', device: 'The Max Mix' } }));
    expect(screen.getByRole('img', { name: 'How to pick The Max Mix in Spotify on your phone' })).toBeInTheDocument();
    rerender(show({ stage: { kind: 'pairing', name: 'Max’s iPhone', code: 42_917 } }));
    expect(screen.getByText('Max’s iPhone')).toBeInTheDocument();
    expect(screen.getByRole('group', { name: '042917' })).toBeInTheDocument();
  });
});

describe('GuidedScreen, the number keys', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('presses each in Spotify’s window in turn, and keeps none of it', async () => {
    const first = deferred<Response>();
    const fetchMock = vi.fn<typeof fetch>().mockReturnValueOnce(first.promise);
    fetchMock.mockImplementation(() => Promise.resolve(new Response(null, { status: 204 })));
    vi.stubGlobal('fetch', fetchMock);
    render(show({ stage: { kind: 'number_pad' } }));
    for (const name of ['4', '0', 'Delete', 'OK']) fireEvent.click(screen.getByRole('button', { name }));
    await act(() => Promise.resolve());
    expect(fetchMock).toHaveBeenCalledTimes(1);
    first.resolve(new Response(null, { status: 409 }));
    await vi.waitFor(() => {
      expect(fetchMock).toHaveBeenCalledTimes(4);
    });
    expect(
      fetchMock.mock.calls.map(([url, init]) => [
        new URL(url as string).pathname,
        JSON.parse(init?.body as string) as object
      ])
    ).toEqual(['4', '0', 'Backspace', 'Enter'].map(key => ['/popup/spotify-login/key', { key }]));
    expect(screen.getByRole('group', { name: 'Number keys' })).not.toHaveTextContent('40');
  });
});
