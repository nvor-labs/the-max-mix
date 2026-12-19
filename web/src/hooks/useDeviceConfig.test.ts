import { act, renderHook, waitFor } from '@testing-library/react';
import type { TouchscreenConfig } from 'countdown-api';
import { afterEach, describe, expect, it, vi } from 'vitest';
import fixture from '../../../vendor/countdown-api/src/countdown_api/fixtures/touchscreen.json';
import * as config from '../countdown/config';
import { deferred } from '../test/deferred';
import { CONFIG_REFRESH_MS, SAVE_DEBOUNCE_MS, useDeviceConfig } from './useDeviceConfig';

const OWNED = fixture.config as TouchscreenConfig;
const NIGHT = { ...OWNED.style, skin: 'night' } as const;
const DAY = { ...OWNED.style, skin: 'day' } as const;

/** A save the test answers when it chooses, as a slow server would. */
function heldSaves() {
  const answers: ((result: config.SaveResult) => void)[] = [];
  const save = vi.spyOn(config, 'saveConfigSection').mockImplementation(
    () =>
      new Promise(resolve => {
        answers.push(resolve);
      })
  );
  /** Answers the save at `index` (in the order they were sent). */
  const answer = async (index: number, result: config.SaveResult) => {
    await act(async () => {
      answers[index]?.(result);
      await Promise.resolve();
    });
  };
  return { save, answer };
}

async function debounce() {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(SAVE_DEBOUNCE_MS);
  });
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

async function owned() {
  vi.spyOn(config, 'loadDeviceConfig').mockResolvedValue(OWNED);
  const hook = renderHook(() => useDeviceConfig());
  await waitFor(() => {
    expect(hook.result.current.config).toEqual(OWNED);
  });
  vi.useFakeTimers();
  return hook;
}

describe('useDeviceConfig', () => {
  it('loads the config once, and again when asked; a kiosk without one is not owned', async () => {
    const load = vi.spyOn(config, 'loadDeviceConfig').mockResolvedValue(null);
    const { result, rerender } = renderHook(() => useDeviceConfig());
    await waitFor(() => {
      expect(load).toHaveBeenCalledTimes(1);
    });
    expect(result.current.config).toBeNull();
    expect(result.current.owned).toBe(false);
    rerender();
    expect(load).toHaveBeenCalledTimes(1);

    load.mockResolvedValue(OWNED);
    act(() => {
      result.current.reload();
    });
    await waitFor(() => {
      expect(result.current.owned).toBe(true);
    });
  });

  it('asks the server again every few minutes, and keeps each section that has not changed as it was', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const load = vi.spyOn(config, 'loadDeviceConfig').mockResolvedValue(OWNED);
    const { result } = renderHook(() => useDeviceConfig());
    await waitFor(() => {
      expect(result.current.config).toEqual(OWNED);
    });
    const before = result.current.config;
    load.mockResolvedValue(structuredClone(OWNED));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(CONFIG_REFRESH_MS);
    });
    expect(load).toHaveBeenCalledTimes(2);
    expect(result.current.config).toBe(before);

    const moved = { ...structuredClone(OWNED), weather: { location: 'Bergen', key: 'bergen-no-3161732' } };
    load.mockResolvedValue(moved);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(CONFIG_REFRESH_MS);
    });
    expect(result.current.config?.weather).toEqual(moved.weather);
    expect(result.current.config?.arrivals).toBe(before?.arrivals);
  });

  it('shows a change at once and saves only the last of a quick run', async () => {
    const save = vi
      .spyOn(config, 'saveConfigSection')
      .mockImplementation((section, value) => Promise.resolve({ saved: { ...OWNED, [section]: value } }));
    const { result } = await owned();

    act(() => {
      result.current.save('style', { ...OWNED.style, skin: 'day' });
      result.current.save('style', NIGHT);
    });
    expect(result.current.config?.style).toEqual(NIGHT);
    expect(save).not.toHaveBeenCalled();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(SAVE_DEBOUNCE_MS);
    });
    expect(save).toHaveBeenCalledTimes(1);
    expect(save).toHaveBeenCalledWith('style', NIGHT);
    expect(result.current.status).toBe('saved');
  });

  it('undoes a change the server refuses', async () => {
    vi.spyOn(config, 'saveConfigSection').mockResolvedValue({ error: 'failed' });
    const { result } = await owned();

    act(() => {
      result.current.save('style', NIGHT);
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(SAVE_DEBOUNCE_MS);
    });
    expect(result.current.status).toBe('failed');
    expect(result.current.config?.style).toEqual(OWNED.style);
  });

  it('loads the latest config when the server says the copy was out of date', async () => {
    vi.spyOn(config, 'saveConfigSection').mockResolvedValue({ error: 'conflict' });
    const { result } = await owned();
    const latest = { ...OWNED, display: { ...OWNED.display, sleep_minutes: 2 as const } };
    vi.mocked(config.loadDeviceConfig).mockResolvedValue(latest);

    act(() => {
      result.current.save('style', NIGHT);
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(SAVE_DEBOUNCE_MS);
    });
    expect(result.current.config).toEqual(latest);
  });

  it('keeps a newer change while the save of an older one to the same section is still out', async () => {
    const { save, answer } = heldSaves();
    const { result } = await owned();

    act(() => {
      result.current.save('style', DAY);
    });
    await debounce();
    expect(save).toHaveBeenCalledTimes(1);
    act(() => {
      result.current.save('style', NIGHT);
    });
    await answer(0, { saved: { ...OWNED, style: DAY } });
    expect(result.current.config?.style).toEqual(NIGHT);

    await debounce();
    expect(save).toHaveBeenLastCalledWith('style', NIGHT);
    await answer(1, { saved: { ...OWNED, style: NIGHT } });
    expect(result.current.config?.style).toEqual(NIGHT);
    expect(result.current.status).toBe('saved');
  });

  it('does not undo a newer change when the save of an older one fails', async () => {
    const { answer } = heldSaves();
    const { result } = await owned();

    act(() => {
      result.current.save('style', DAY);
    });
    await debounce();
    act(() => {
      result.current.save('style', NIGHT);
    });
    await answer(0, { error: 'failed' });
    expect(result.current.config?.style).toEqual(NIGHT);
  });

  it('keeps a change whose save is still out when the config is loaded again', async () => {
    const { answer } = heldSaves();
    const { result } = await owned();

    act(() => {
      result.current.save('style', NIGHT);
    });
    await debounce();
    await act(async () => {
      result.current.reload();
      await Promise.resolve();
    });
    expect(config.loadDeviceConfig).toHaveBeenCalledTimes(2);
    expect(result.current.config?.style).toEqual(NIGHT);
    await answer(0, { saved: { ...OWNED, style: NIGHT } });
    expect(result.current.config?.style).toEqual(NIGHT);
  });

  it('keeps a saved change when a load asked for before the save answers after it', async () => {
    const { answer } = heldSaves();
    const { result } = await owned();
    const load = deferred<TouchscreenConfig | null>();
    vi.mocked(config.loadDeviceConfig).mockReturnValue(load.promise);

    act(() => {
      result.current.save('style', NIGHT);
      result.current.reload();
    });
    await debounce();
    await answer(0, { saved: { ...OWNED, style: NIGHT } });
    await act(async () => {
      load.resolve(OWNED);
      await Promise.resolve();
    });
    expect(result.current.config?.style).toEqual(NIGHT);
  });

  it('undoes a refused change to what the server saved last, not to an older answer that came after it', async () => {
    const { save, answer } = heldSaves();
    const { result } = await owned();

    act(() => {
      result.current.save('style', DAY);
    });
    await debounce();
    act(() => {
      result.current.save('style', NIGHT);
    });
    await debounce();
    await answer(1, { saved: { ...OWNED, style: NIGHT } });
    await answer(0, { saved: { ...OWNED, style: DAY } });

    act(() => {
      result.current.save('style', DAY);
    });
    await debounce();
    expect(save).toHaveBeenCalledTimes(3);
    await answer(2, { error: 'failed' });
    expect(result.current.config?.style).toEqual(NIGHT);
  });

  it('undoes a refused change to what the server saved, not to a load asked for before that save', async () => {
    const { answer } = heldSaves();
    const { result } = await owned();
    const load = deferred<TouchscreenConfig | null>();
    vi.mocked(config.loadDeviceConfig).mockReturnValue(load.promise);

    act(() => {
      result.current.reload();
      result.current.save('style', NIGHT);
    });
    await debounce();
    await answer(0, { saved: { ...OWNED, style: NIGHT } });
    await act(async () => {
      load.resolve(OWNED);
      await Promise.resolve();
    });

    act(() => {
      result.current.save('style', DAY);
    });
    await debounce();
    await answer(1, { error: 'failed' });
    expect(result.current.config?.style).toEqual(NIGHT);
  });

  it('changes nothing before someone owns the kiosk', async () => {
    const save = vi.spyOn(config, 'saveConfigSection');
    const load = vi.spyOn(config, 'loadDeviceConfig').mockResolvedValue(null);
    const { result } = renderHook(() => useDeviceConfig());
    await waitFor(() => {
      expect(load).toHaveBeenCalledTimes(1);
    });
    act(() => {
      result.current.save('style', NIGHT);
    });
    expect(result.current.config).toBeNull();
    expect(save).not.toHaveBeenCalled();
  });
});
