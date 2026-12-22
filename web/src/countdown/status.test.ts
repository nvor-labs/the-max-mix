import { renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { getAppStatus, shareStatus, subscribeAppStatus, useShareStatus } from './status';
import type { AppStatus } from './status';

const STATUS: AppStatus = {
  spotify_signed_in: true,
  player_ready: true,
  player_active: false,
  active_device: 'Living Room',
  playing: true,
  sonos_group: 'Living Room',
  screen: 'dimmed',
  problem: null
};

describe('the app’s status', () => {
  afterEach(() => {
    shareStatus(null);
  });

  it('is there while the app is, and tells of a change only when something in it changed', () => {
    const changed = vi.fn();
    const stop = subscribeAppStatus(changed);
    expect(getAppStatus()).toBeNull();
    const { rerender, unmount } = renderHook(status => useShareStatus(status), { initialProps: STATUS });
    expect(getAppStatus()).toEqual(STATUS);
    expect(changed).toHaveBeenCalledTimes(1);

    // Drawn again with the same status, in a new object as each drawing makes one.
    rerender({ ...STATUS });
    expect(changed).toHaveBeenCalledTimes(1);
    rerender({ ...STATUS, screen: 'asleep' });
    expect(getAppStatus()).toEqual({ ...STATUS, screen: 'asleep' });
    expect(changed).toHaveBeenCalledTimes(2);

    unmount();
    expect(getAppStatus()).toBeNull();
    stop();
    shareStatus(STATUS);
    expect(changed).toHaveBeenCalledTimes(3);
  });
});
