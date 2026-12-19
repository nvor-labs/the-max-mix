import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as kiosk from '../lights/kiosk';
import type { Light, LightsStatus } from '../lights/kiosk';
import { useLights } from './useLights';

const KITCHEN: Light = {
  id: 'light.kitchen',
  name: 'Worktop',
  on: true,
  brightness: 40,
  dimmable: true,
  colour: null,
  colourful: true,
  available: true
};
const READY: LightsStatus = { state: 'ready', lights: [KITCHEN] };
// The config's lights section, which is all the service reads from it.
const LIGHTS = { home_assistant_url: 'http://homeassistant.local:8123', entities: [{ entity_id: 'light.kitchen' }] };

let send: (status: LightsStatus) => void;
const stopWatching = vi.fn();

beforeEach(() => {
  vi.spyOn(kiosk, 'configureLights').mockResolvedValue(READY);
  vi.spyOn(kiosk, 'watchLights').mockImplementation(onStatus => {
    send = onStatus;
    return stopWatching;
  });
  vi.spyOn(kiosk, 'setLight').mockImplementation(() => {});
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  stopWatching.mockClear();
});

describe('useLights', () => {
  it('has no lights off the kiosk, and asks nothing', () => {
    const { result } = renderHook(() => useLights(false, null));
    expect(result.current.status).toBeNull();
    expect(kiosk.configureLights).not.toHaveBeenCalled();
  });

  it('follows the lights while the config has any', async () => {
    const { result, unmount } = renderHook(() => useLights(true, null));
    await waitFor(() => {
      expect(result.current.status).toEqual(READY);
    });
    act(() => {
      send({ state: 'ready', lights: [{ ...KITCHEN, on: false, brightness: null }] });
    });
    expect(result.current.status?.lights[0]?.on).toBe(false);
    unmount();
    expect(stopWatching).toHaveBeenCalledTimes(1);
  });

  it('does not follow lights the config does not have, and asks again when the config changes its lights', async () => {
    vi.mocked(kiosk.configureLights).mockResolvedValue({ state: 'off', lights: [] });
    const initialProps: { config: object } = { config: { style: 'day' } };
    const { result, rerender } = renderHook(({ config }) => useLights(true, config), { initialProps });
    await waitFor(() => {
      expect(result.current.status?.state).toBe('off');
    });
    expect(kiosk.watchLights).not.toHaveBeenCalled();
    vi.mocked(kiosk.configureLights).mockResolvedValue(READY);
    rerender({ config: { style: 'day', lights: LIGHTS } });
    await waitFor(() => {
      expect(kiosk.watchLights).toHaveBeenCalledTimes(1);
    });
  });

  it('keeps following the lights while the rest of the config changes', async () => {
    const { result, rerender } = renderHook(({ config }) => useLights(true, config), {
      initialProps: { config: { style: 'day', display: { brightness: 40 }, lights: LIGHTS } }
    });
    await waitFor(() => {
      expect(result.current.status).toEqual(READY);
    });
    rerender({ config: { style: 'night', display: { brightness: 70 }, lights: structuredClone(LIGHTS) } });
    await act(async () => {
      await Promise.resolve();
    });
    expect(kiosk.configureLights).toHaveBeenCalledTimes(1);
    expect(kiosk.watchLights).toHaveBeenCalledTimes(1);
    expect(stopWatching).not.toHaveBeenCalled();
  });

  it('switches a light at once, and shows it switched until the service has caught up', async () => {
    const { result } = renderHook(() => useLights(true, null));
    await waitFor(() => {
      expect(result.current.status).toEqual(READY);
    });
    vi.useFakeTimers();
    act(() => {
      result.current.change(KITCHEN, { on: false });
    });
    expect(kiosk.setLight).toHaveBeenCalledWith('light.kitchen', false, {});
    expect(result.current.status?.lights[0]).toMatchObject({ on: false, brightness: null });
    act(() => {
      vi.advanceTimersByTime(2500);
    });
    expect(result.current.status?.lights[0]).toMatchObject({ on: true, brightness: 40 });
  });

  it('goes to the login page the service gives, and stays when it gives none', async () => {
    const assign = vi.spyOn(kiosk, 'leaveFor').mockImplementation(() => {});
    const start = vi.spyOn(kiosk, 'startLightsSignIn').mockResolvedValue(null);
    const { result } = renderHook(() => useLights(true, null));
    result.current.signIn();
    await waitFor(() => {
      expect(start).toHaveBeenCalledTimes(1);
    });
    expect(assign).not.toHaveBeenCalled();
    start.mockResolvedValue('https://home.example/auth/authorize?state=s1');
    result.current.signIn();
    await waitFor(() => {
      expect(assign).toHaveBeenCalledWith('https://home.example/auth/authorize?state=s1');
    });
  });

  it('sends a dragged brightness once it rests, and turns the light off at nothing', async () => {
    const { result } = renderHook(() => useLights(true, null));
    await waitFor(() => {
      expect(result.current.status).toEqual(READY);
    });
    vi.useFakeTimers();
    act(() => {
      result.current.change(KITCHEN, { brightness: 55 });
      result.current.change(KITCHEN, { brightness: 70 });
    });
    expect(kiosk.setLight).not.toHaveBeenCalled();
    expect(result.current.status?.lights[0]?.brightness).toBe(70);
    act(() => {
      vi.advanceTimersByTime(150);
    });
    expect(kiosk.setLight).toHaveBeenCalledExactlyOnceWith('light.kitchen', true, { brightness: 70 });
    act(() => {
      result.current.change(KITCHEN, { brightness: 0 });
      vi.advanceTimersByTime(150);
    });
    expect(kiosk.setLight).toHaveBeenLastCalledWith('light.kitchen', false, {});
  });

  it('turns a light on in a colour at once, and shows the colour', async () => {
    const { result } = renderHook(() => useLights(true, {}));
    await waitFor(() => {
      expect(result.current.status).toEqual(READY);
    });
    act(() => {
      result.current.change({ ...KITCHEN, on: false }, { colour: { hue: 120, saturation: 100 } });
    });
    expect(kiosk.setLight).toHaveBeenCalledExactlyOnceWith('light.kitchen', true, {
      colour: { hue: 120, saturation: 100 }
    });
    expect(result.current.status?.lights[0]).toMatchObject({ on: true, colour: { hue: 120, saturation: 100 } });
  });

  it('keeps showing a colour just asked for while the brightness is dragged after it', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { result } = renderHook(() => useLights(true, {}));
    await waitFor(() => {
      expect(result.current.status).toEqual(READY);
    });
    act(() => {
      result.current.change(KITCHEN, { colour: { hue: 120, saturation: 100 } });
    });
    act(() => {
      result.current.change(KITCHEN, { brightness: 70 });
    });
    expect(result.current.status?.lights[0]).toMatchObject({
      on: true,
      brightness: 70,
      colour: { hue: 120, saturation: 100 }
    });
  });

  it('sends a brightness still being dragged along with a colour tapped right after it, but not with a light turned off', async () => {
    const { result } = renderHook(() => useLights(true, {}));
    await waitFor(() => {
      expect(result.current.status).toEqual(READY);
    });
    vi.useFakeTimers();
    act(() => {
      result.current.change(KITCHEN, { brightness: 70 });
      result.current.change(KITCHEN, { colour: { hue: 120, saturation: 100 } });
      vi.advanceTimersByTime(150);
    });
    expect(kiosk.setLight).toHaveBeenCalledExactlyOnceWith('light.kitchen', true, {
      brightness: 70,
      colour: { hue: 120, saturation: 100 }
    });
    act(() => {
      result.current.change(KITCHEN, { brightness: 30 });
      result.current.change(KITCHEN, { on: false });
      result.current.change(KITCHEN, { on: true });
      vi.advanceTimersByTime(150);
    });
    expect(kiosk.setLight).toHaveBeenCalledTimes(3);
    expect(kiosk.setLight).toHaveBeenNthCalledWith(2, 'light.kitchen', false, {});
    expect(kiosk.setLight).toHaveBeenNthCalledWith(3, 'light.kitchen', true, {});
  });
});
