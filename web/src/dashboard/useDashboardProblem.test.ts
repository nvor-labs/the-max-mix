import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DeviceArrivals } from 'countdown-api';
import { clearProblems, getProblems } from '../problems/problems';
import { DEPARTURES_STALE_MS, STALE_AFTER_MS } from './dashboardProps';
import { EMPTY_SNAPSHOT } from './live';
import type { LiveDashboard, LiveSnapshot } from './live';
import { dashboardTrouble, useDashboardProblem } from './useDashboardProblem';

const NOW = Date.parse('2026-11-20T12:00:00Z');

function withDepartures(readAt: number): LiveSnapshot {
  const arrivals = {
    stops: [{ source: 'tfl', id: 'stop', departures: { fetched_at: new Date(readAt).toISOString() } }]
  } as unknown as DeviceArrivals;
  return { ...EMPTY_SNAPSHOT, arrivals };
}

describe('what is wrong with the Dashboard', () => {
  it('is nothing with fresh departures, or none at all', () => {
    expect(dashboardTrouble(EMPTY_SNAPSHOT, NOW)).toBeNull();
    expect(dashboardTrouble(withDepartures(NOW - 30_000), NOW)).toBeNull();
  });

  it('is the feed once it has been down long enough, not for a blip', () => {
    const down = { ...withDepartures(NOW), downSince: NOW - STALE_AFTER_MS + 1000 };
    expect(dashboardTrouble(down, NOW)).toBeNull();
    expect(dashboardTrouble(down, NOW + 1000)).toBe('feed');
  });

  it('is the departures when a stop is held from before or was read too long ago', () => {
    expect(dashboardTrouble({ ...withDepartures(NOW), heldStops: new Set(['stop']) }, NOW)).toBe('departures');
    expect(dashboardTrouble(withDepartures(NOW - DEPARTURES_STALE_MS - 1000), NOW)).toBe('departures');
  });
});

describe('useDashboardProblem', () => {
  const source = (snapshot: LiveSnapshot) =>
    ({ subscribe: () => () => {}, getSnapshot: () => snapshot }) as unknown as LiveDashboard;
  const run = (ms: number) =>
    act(() => {
      vi.advanceTimersByTime(ms);
    });
  const reported = () => getProblems().find(problem => problem.id === 'dashboard')?.title;

  beforeEach(() => {
    vi.useFakeTimers({ now: NOW });
    clearProblems();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('says when the departures grow old, drawing nothing again while they stay as they were', () => {
    let renders = 0;
    const fresh = source(withDepartures(NOW));
    renderHook(() => {
      renders += 1;
      useDashboardProblem({ source: fresh });
    });
    const drawn = renders;
    run(DEPARTURES_STALE_MS - 15_000);
    expect(reported()).toBeUndefined();
    expect(renders).toBe(drawn);
    run(30_000);
    expect(reported()).toBe('Departures not updating');
  });

  it('stops checking while the screen sleeps, and checks at once on waking', () => {
    const fresh = source(withDepartures(NOW));
    const { rerender } = renderHook(({ asleep }) => useDashboardProblem({ source: fresh, asleep }), {
      initialProps: { asleep: true }
    });
    run(DEPARTURES_STALE_MS * 2);
    expect(reported()).toBeUndefined();
    expect(vi.getTimerCount()).toBe(0);
    rerender({ asleep: false });
    run(0);
    expect(reported()).toBe('Departures not updating');
  });
});
