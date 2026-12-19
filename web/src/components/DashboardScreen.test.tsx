import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, render } from '@testing-library/react';
import type { TabBarProps } from '../dashboard/props';
import { createPositionStore } from '../hooks/positionStore';
import DashboardScreen from './DashboardScreen';

// The times the boards were worked out for, one for each time the Dashboard drew.
const live = vi.hoisted(() => ({ times: [] as number[] }));
vi.mock('../dashboard/useLiveDashboard', () => ({
  useLiveDashboard: (now: Date) => {
    live.times.push(now.getTime());
    return { boards: [] };
  }
}));
const problem = vi.hoisted(() => ({ asleep: [] as (boolean | undefined)[] }));
vi.mock('../dashboard/useDashboardProblem', () => ({
  useDashboardProblem: (options?: { asleep?: boolean }) => {
    problem.asleep.push(options?.asleep);
  }
}));
// The song card's progress, each time the Dashboard drew.
const drawn = vi.hoisted(() => ({ progress: [] as (number | undefined)[] }));
vi.mock('./Dashboard', () => ({
  default: ({ tabBar }: { tabBar: TabBarProps }) => {
    drawn.progress.push(tabBar.nowPlaying?.progress);
    return null;
  }
}));

const tabBar = (active: TabBarProps['active']): TabBarProps => ({
  active,
  onSelect: () => {},
  person: null,
  onSearch: null,
  now: new Date(),
  clockFormat: '24h'
});

/** Lets `seconds` pass, a second at a time, so that each tick draws on its own. */
async function pass(seconds: number): Promise<void> {
  if (seconds <= 0) return;
  await act(() => vi.advanceTimersByTimeAsync(1000));
  await pass(seconds - 1);
}

/** How many new times the boards were worked out for while `seconds` passed (none: the timers due now ran). */
async function ticksOver(seconds: number) {
  const before = new Set(live.times).size;
  if (seconds === 0) await act(() => vi.advanceTimersByTimeAsync(0));
  else await pass(seconds);
  return new Set(live.times).size - before;
}

describe('DashboardScreen', () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: new Date('2026-01-01T12:00:00') });
    live.times = [];
  });
  afterEach(() => vi.useRealTimers());

  it("stops checking its data's age while the screen sleeps", () => {
    const { rerender } = render(<DashboardScreen tabBar={tabBar('dashboard')} asleep />);
    expect(problem.asleep.at(-1)).toBe(true);
    rerender(<DashboardScreen tabBar={tabBar('dashboard')} />);
    expect(problem.asleep.at(-1)).toBe(false);
  });

  it("moves the song card's progress on with its clock", async () => {
    const position = createPositionStore();
    const card = {
      title: 'Song',
      artist: 'Band',
      artUrl: null,
      isPlaying: true,
      progress: 0,
      controlsEnabled: true,
      onPlayPause: () => {},
      onNext: () => {}
    };
    render(
      <DashboardScreen tabBar={{ ...tabBar('dashboard'), nowPlaying: card }} song={{ position, durationMs: 100_000 }} />
    );
    position.set(25_000);
    await pass(1);
    expect(drawn.progress.at(-1)).toBe(0.25);
  });

  it('moves its clock on every second while it shows', async () => {
    render(<DashboardScreen tabBar={tabBar('dashboard')} />);
    expect(await ticksOver(5)).toBe(5);
  });

  it('stops its clock while another tab shows', async () => {
    render(<DashboardScreen tabBar={tabBar('spotify')} />);
    expect(await ticksOver(60)).toBe(0);
  });

  it('stops its clock while the screen sleeps, and moves it on at once on waking', async () => {
    const { rerender } = render(<DashboardScreen tabBar={tabBar('dashboard')} asleep />);
    expect(await ticksOver(60)).toBe(0);
    rerender(<DashboardScreen tabBar={tabBar('dashboard')} asleep={false} />);
    expect(await ticksOver(0)).toBe(1);
  });
});
