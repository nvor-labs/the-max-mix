import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ComponentProps } from 'react';
import SleepLayers, { SLEEP_FADE_MS, WAKE_FADE_MS } from './SleepScreen';

const layers = (props: Partial<ComponentProps<typeof SleepLayers>>) => (
  <SleepLayers asleep={false} dimmed={false} backlit={false} dimTapThrough={false} onWake={vi.fn()} {...props} />
);
const pass = (ms: number) => {
  act(() => {
    vi.advanceTimersByTime(ms);
  });
};

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('SleepLayers', () => {
  it('wakes on a tap and keeps the tap from the page behind it', () => {
    const onWake = vi.fn();
    const behind = vi.fn();
    document.addEventListener('click', behind);
    render(layers({ asleep: true, onWake }));
    fireEvent.click(screen.getByRole('button', { name: 'Wake the screen' }));
    document.removeEventListener('click', behind);
    expect(onWake).toHaveBeenCalledTimes(1);
    expect(behind).not.toHaveBeenCalled();
  });

  it('darkens the page to dim a panel with no backlight, and leaves a backlit one clear', () => {
    const { rerender } = render(layers({ dimmed: true }));
    const dialog = screen.getByRole('dialog', { name: 'Dimmed screen' });
    expect(dialog).toHaveClass('sleep-screen-dimmed');
    rerender(layers({ dimmed: true, backlit: true }));
    expect(dialog).toHaveClass('sleep-screen-clear');
    expect(dialog).not.toHaveClass('sleep-screen-dimmed');
    // Asleep is black on any panel, which it turns from here.
    rerender(layers({ asleep: true, backlit: true }));
    expect(dialog).toHaveClass('sleep-screen', { exact: true });
  });

  it('dims with a half-black layer that takes no taps, hidden from assistive tech', () => {
    render(layers({ dimmed: true, dimTapThrough: true }));
    expect(screen.getByTestId('dim-layer')).toHaveAttribute('aria-hidden', 'true');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('fades to black from the page, or on from the dim layer, and out of it again at the tap that wakes it', () => {
    const { rerender } = render(layers({ dimmed: true, dimTapThrough: true }));
    rerender(layers({ asleep: true, dimTapThrough: true }));
    expect(screen.getByRole('dialog')).toHaveClass('sleep-screen-fades-on');
    pass(SLEEP_FADE_MS);
    rerender(layers({}));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.getByTestId('wake-layer')).toBeInTheDocument();
    pass(WAKE_FADE_MS);
    expect(screen.queryByTestId('wake-layer')).not.toBeInTheDocument();
    rerender(layers({ asleep: true, backlit: true }));
    expect(screen.getByRole('dialog')).toHaveClass('sleep-screen-fades');
  });

  it('gives the page straight back to a tap while it still fades', () => {
    const { rerender } = render(layers({}));
    rerender(layers({ asleep: true }));
    pass(SLEEP_FADE_MS - 1);
    rerender(layers({}));
    expect(screen.queryByTestId('wake-layer')).not.toBeInTheDocument();
  });

  it('is black at once on a page that loads asleep, and only then', () => {
    const { rerender } = render(layers({ asleep: true }));
    expect(screen.getByRole('dialog')).toHaveClass('sleep-screen', { exact: true });
    rerender(layers({}));
    expect(screen.getByTestId('wake-layer')).toBeInTheDocument();
    rerender(layers({ asleep: true }));
    expect(screen.getByRole('dialog')).toHaveClass('sleep-screen-fades-on');
  });
});
