import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { currentWifi } from '../utils/kiosk';
import { useWifiAtStart } from './useWifiAtStart';

vi.mock('../utils/kiosk', () => ({ currentWifi: vi.fn() }));

// eslint-disable-next-line sonarjs/no-hardcoded-ip -- a made-up address of the Pi on a home network
const ON_WIFI = { ssid: 'Home', address: '192.168.1.20' };
const NO_WIFI = { ssid: null, address: null };

const seconds = (count: number) => act(() => vi.advanceTimersByTimeAsync(count * 1000));

function renderWifi(feedDown: boolean) {
  const handlers = { onNeeded: vi.fn(), onConnected: vi.fn() };
  const hook = renderHook((down: boolean) => useWifiAtStart(true, handlers, down), { initialProps: feedDown });
  return { ...hook, handlers };
}

describe('useWifiAtStart', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.mocked(currentWifi).mockReset();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('asks for a network when the kiosk starts without one', async () => {
    vi.mocked(currentWifi).mockResolvedValue(NO_WIFI);
    const { result, handlers } = renderWifi(false);
    await seconds(21);
    expect(result.current.needsWifi).toBe(true);
    expect(handlers.onNeeded).toHaveBeenCalledOnce();
  });

  it('says the Wi-Fi is lost when the Dashboard feed goes down with the network, until the network is back', async () => {
    vi.mocked(currentWifi).mockResolvedValue(ON_WIFI);
    const { result, rerender, handlers } = renderWifi(false);
    await seconds(1);
    const atStart = vi.mocked(currentWifi).mock.calls.length;
    // On a network with nothing down, nothing more is asked.
    await seconds(60);
    expect(currentWifi).toHaveBeenCalledTimes(atStart);

    vi.mocked(currentWifi).mockResolvedValue(NO_WIFI);
    rerender(true);
    await seconds(0);
    expect(result.current.wifiLost).toBe(true);
    expect(result.current.needsWifi).toBe(false);

    vi.mocked(currentWifi).mockResolvedValue(ON_WIFI);
    await seconds(3);
    expect(result.current.wifiLost).toBe(false);
    // Back on the network the page carries on: only a start without one loads the app again.
    expect(handlers.onConnected).not.toHaveBeenCalled();
    const back = vi.mocked(currentWifi).mock.calls.length;
    await seconds(60);
    expect(currentWifi).toHaveBeenCalledTimes(back);
  });

  it('asks nothing more while the feed is down but the Wi-Fi is fine', async () => {
    vi.mocked(currentWifi).mockResolvedValue(ON_WIFI);
    const { result, rerender } = renderWifi(false);
    await seconds(1);
    rerender(true);
    await seconds(0);
    const asked = vi.mocked(currentWifi).mock.calls.length;
    await seconds(60);
    expect(currentWifi).toHaveBeenCalledTimes(asked);
    expect(result.current.wifiLost).toBe(false);
  });

  it('asks nothing while the feed is down off the kiosk', async () => {
    renderHook(() => useWifiAtStart(false, { onNeeded: vi.fn(), onConnected: vi.fn() }, true));
    await seconds(10);
    expect(currentWifi).not.toHaveBeenCalled();
  });
});
