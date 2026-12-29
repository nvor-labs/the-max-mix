import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  askForOAuthClient,
  giveOAuthClient,
  kioskScreen,
  pairingState,
  registerScreen,
  sendSetupReport,
  setupStart
} from '../../countdown/registration';
import type { OAuthClientAnswer } from '../../countdown/registration';
import { PAIRING_POLL_MS, REGISTER_RETRY_MS, UNAVAILABLE_RETRY_MAX_MS, useRegistration } from './useRegistration';

vi.mock('../../countdown/registration', async importOriginal => ({
  ...(await importOriginal<typeof import('../../countdown/registration')>()),
  kioskScreen: vi.fn(),
  registerScreen: vi.fn(),
  askForOAuthClient: vi.fn(),
  giveOAuthClient: vi.fn(),
  pairingState: vi.fn(),
  sendSetupReport: vi.fn(),
  setupStart: vi.fn()
}));

const START = { spotify: { client_id: 'an-app', code_challenge: 'a-challenge', scope: 'a-scope' } };

const PI_SCREEN = { width: 1280, height: 800, brightness_control: false };
const API = 'https://api.countdown.build';
const WAITING: OAuthClientAnswer = { state: 'waiting' };
const CREATED: OAuthClientAnswer = { state: 'created', api: API, clientId: 'screen-0a1b2c3d4e5f' };
// The wizard's own is the same function at every render; a new one each time would start the hook again.
const onPaired = vi.fn<() => void>();
const advance = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
/** Waits until the server has been asked for the client `times` times. */
const asked = (times: number) =>
  waitFor(() => {
    expect(askForOAuthClient).toHaveBeenCalledTimes(times);
  });

beforeEach(() => {
  localStorage.clear();
  onPaired.mockReset();
  vi.mocked(kioskScreen).mockReset().mockResolvedValue(PI_SCREEN);
  vi.mocked(registerScreen).mockReset().mockResolvedValue('0a1b2c3d4e5f');
  vi.mocked(askForOAuthClient).mockReset().mockResolvedValue(WAITING);
  vi.mocked(giveOAuthClient).mockReset().mockResolvedValue('ready');
  vi.mocked(pairingState).mockReset().mockResolvedValue('waiting');
  vi.mocked(setupStart).mockReset().mockResolvedValue(START);
  vi.mocked(sendSetupReport).mockReset().mockResolvedValue({ step: 'account' });
  vi.useFakeTimers({ shouldAdvanceTime: true });
});

afterEach(() => {
  vi.useRealTimers();
  localStorage.clear();
});

describe('useRegistration', () => {
  it('registers the screen, asks for its client until it has an owner, hands it to the Pi, then keeps the device ID', async () => {
    vi.mocked(askForOAuthClient).mockResolvedValueOnce(WAITING).mockResolvedValueOnce(CREATED);
    const { result } = renderHook(() => useRegistration(true, onPaired));

    await asked(1);
    expect(onPaired).not.toHaveBeenCalled();
    expect(giveOAuthClient).not.toHaveBeenCalled();
    expect(localStorage.getItem('maxmix.deviceId')).toBeNull();

    await advance(PAIRING_POLL_MS);
    await waitFor(() => {
      expect(onPaired).toHaveBeenCalled();
    });
    const secret = localStorage.getItem('maxmix.deviceSecret');
    expect(localStorage.getItem('maxmix.deviceId')).toBe('0a1b2c3d4e5f');
    expect(registerScreen).toHaveBeenCalledWith(secret, PI_SCREEN);
    expect(askForOAuthClient).toHaveBeenCalledWith(secret);
    expect(giveOAuthClient).toHaveBeenCalledExactlyOnceWith({
      api: API,
      deviceId: '0a1b2c3d4e5f',
      clientId: 'screen-0a1b2c3d4e5f',
      secret
    });
    // The Pi had the client, and a token, before the device ID was kept.
    expect(vi.mocked(giveOAuthClient).mock.invocationCallOrder[0]).toBeLessThan(
      onPaired.mock.invocationCallOrder[0] ?? 0
    );
    // A server with clients is never asked the way before them.
    expect(pairingState).not.toHaveBeenCalled();
    expect(result.current).toBe(false);
  });

  it('sends its first setup report once it is registered, before anyone owns it, and only once', async () => {
    renderHook(() => useRegistration(true, onPaired));
    await asked(1);
    expect(sendSetupReport).toHaveBeenCalledExactlyOnceWith(START);
    expect(vi.mocked(sendSetupReport).mock.invocationCallOrder[0]).toBeGreaterThan(
      vi.mocked(registerScreen).mock.invocationCallOrder[0] ?? Infinity
    );
    await advance(PAIRING_POLL_MS);
    await asked(2);
    expect(sendSetupReport).toHaveBeenCalledTimes(1);
  });

  it('sends the report again while it gets no answer, and once more for a screen registered again', async () => {
    vi.mocked(sendSetupReport).mockResolvedValueOnce(null);
    vi.mocked(askForOAuthClient)
      .mockResolvedValueOnce(WAITING)
      .mockResolvedValueOnce({ state: 'unregistered' })
      .mockResolvedValue(WAITING);
    renderHook(() => useRegistration(true, onPaired));
    await asked(1);
    expect(sendSetupReport).toHaveBeenCalledTimes(1);
    await advance(PAIRING_POLL_MS);
    await asked(2);
    // Answered now, so not sent again until the screen is registered anew.
    expect(sendSetupReport).toHaveBeenCalledTimes(2);
    await advance(PAIRING_POLL_MS);
    await asked(3);
    expect(sendSetupReport).toHaveBeenCalledTimes(3);
  });

  it('registers again when the Pi or the server cannot be reached, or the server has forgotten the screen', async () => {
    vi.mocked(kioskScreen).mockResolvedValueOnce(null);
    vi.mocked(registerScreen).mockReset().mockResolvedValueOnce(null).mockResolvedValue('0a1b2c3d4e5f');
    vi.mocked(askForOAuthClient).mockResolvedValueOnce({ state: 'unregistered' });
    renderHook(() => useRegistration(true, onPaired));

    await waitFor(() => {
      expect(kioskScreen).toHaveBeenCalledTimes(1);
    });
    expect(registerScreen).not.toHaveBeenCalled();
    await advance(REGISTER_RETRY_MS);
    await waitFor(() => {
      expect(registerScreen).toHaveBeenCalledTimes(1);
    });
    await advance(REGISTER_RETRY_MS);
    await asked(1);
    await advance(PAIRING_POLL_MS);
    await waitFor(() => {
      expect(registerScreen).toHaveBeenCalledTimes(3);
    });
  });

  it('does nothing until it runs, and stops asking once it stops', async () => {
    const { rerender, unmount } = renderHook(({ isRunning }) => useRegistration(isRunning, onPaired), {
      initialProps: { isRunning: false }
    });
    await advance(REGISTER_RETRY_MS);
    expect(kioskScreen).not.toHaveBeenCalled();

    rerender({ isRunning: true });
    await asked(1);
    unmount();
    await advance(PAIRING_POLL_MS * 3);
    expect(askForOAuthClient).toHaveBeenCalledTimes(1);
  });

  it('pairs as before on a server that makes no clients, which it asks for one only once', async () => {
    vi.mocked(askForOAuthClient).mockResolvedValue({ state: 'no-oauth' });
    vi.mocked(pairingState)
      .mockResolvedValueOnce('waiting')
      .mockResolvedValueOnce('unknown')
      .mockResolvedValueOnce('paired');
    const { result } = renderHook(() => useRegistration(true, onPaired));

    await waitFor(() => {
      expect(pairingState).toHaveBeenCalledTimes(1);
    });
    expect(pairingState).toHaveBeenCalledWith(localStorage.getItem('maxmix.deviceSecret'));
    await advance(PAIRING_POLL_MS);
    await waitFor(() => {
      expect(pairingState).toHaveBeenCalledTimes(2);
    });
    expect(onPaired).not.toHaveBeenCalled();
    await advance(PAIRING_POLL_MS);
    await waitFor(() => {
      expect(onPaired).toHaveBeenCalled();
    });
    expect(localStorage.getItem('maxmix.deviceId')).toBe('0a1b2c3d4e5f');
    expect(askForOAuthClient).toHaveBeenCalledTimes(1);
    // The kiosk carries on with its secret: the Pi is handed nothing.
    expect(giveOAuthClient).not.toHaveBeenCalled();
    expect(result.current).toBe(false);
  });

  it('registers again when a server with no clients has forgotten the screen', async () => {
    vi.mocked(askForOAuthClient).mockResolvedValue({ state: 'no-oauth' });
    vi.mocked(pairingState).mockResolvedValueOnce('unregistered').mockResolvedValue('waiting');
    renderHook(() => useRegistration(true, onPaired));
    await waitFor(() => {
      expect(pairingState).toHaveBeenCalledTimes(1);
    });
    await advance(PAIRING_POLL_MS);
    await waitFor(() => {
      expect(registerScreen).toHaveBeenCalledTimes(2);
    });
  });

  it('asks as before when the server cannot be asked for a client, and for the client again the next time', async () => {
    // What a server from before the clients looks like to the page: the browser fails the request's preflight.
    vi.mocked(askForOAuthClient).mockResolvedValue({ state: 'unknown' });
    vi.mocked(pairingState).mockResolvedValueOnce('waiting').mockResolvedValueOnce('paired');
    renderHook(() => useRegistration(true, onPaired));

    await waitFor(() => {
      expect(pairingState).toHaveBeenCalledTimes(1);
    });
    expect(onPaired).not.toHaveBeenCalled();
    await advance(PAIRING_POLL_MS);
    await waitFor(() => {
      expect(onPaired).toHaveBeenCalled();
    });
    expect(askForOAuthClient).toHaveBeenCalledTimes(2);
    expect(giveOAuthClient).not.toHaveBeenCalled();
  });

  it('says pairing could not finish while the client cannot be made, and keeps asking until it is', async () => {
    vi.mocked(askForOAuthClient)
      .mockResolvedValueOnce({ state: 'unavailable', retryAfterMs: null })
      .mockResolvedValueOnce({ state: 'unavailable', retryAfterMs: 5000 })
      .mockResolvedValueOnce(CREATED);
    const { result } = renderHook(() => useRegistration(true, onPaired));

    await asked(1);
    await waitFor(() => {
      expect(result.current).toBe(true);
    });
    expect(onPaired).not.toHaveBeenCalled();
    // With no word from the server on how long to wait, it asks again as often as it asks for an owner.
    await advance(PAIRING_POLL_MS);
    await asked(2);
    expect(result.current).toBe(true);
    // The server said five seconds.
    await advance(4000);
    expect(askForOAuthClient).toHaveBeenCalledTimes(2);
    await advance(1000);
    await waitFor(() => {
      expect(onPaired).toHaveBeenCalled();
    });
    expect(localStorage.getItem('maxmix.deviceId')).toBe('0a1b2c3d4e5f');
  });

  it("waits no longer than a minute at the server's word, and no shorter than between its asks", async () => {
    vi.mocked(askForOAuthClient)
      .mockResolvedValueOnce({ state: 'unavailable', retryAfterMs: 3_600_000 })
      .mockResolvedValueOnce({ state: 'unavailable', retryAfterMs: 1 })
      .mockResolvedValue(WAITING);
    const { result } = renderHook(() => useRegistration(true, onPaired));
    await asked(1);
    await advance(UNAVAILABLE_RETRY_MAX_MS - 1000);
    expect(askForOAuthClient).toHaveBeenCalledTimes(1);
    await advance(1000);
    await asked(2);
    await advance(PAIRING_POLL_MS - 500);
    expect(askForOAuthClient).toHaveBeenCalledTimes(2);
    await advance(500);
    await asked(3);
    // Nobody owns it after all (they were removed, say): there is nothing left to say.
    await waitFor(() => {
      expect(result.current).toBe(false);
    });
  });

  it('says pairing could not finish while the Pi cannot take the client or get a token, and tries again', async () => {
    vi.mocked(askForOAuthClient).mockResolvedValue(CREATED);
    vi.mocked(giveOAuthClient).mockResolvedValueOnce('failed').mockResolvedValueOnce('ready');
    const { result } = renderHook(() => useRegistration(true, onPaired));

    await waitFor(() => {
      expect(result.current).toBe(true);
    });
    expect(onPaired).not.toHaveBeenCalled();
    expect(localStorage.getItem('maxmix.deviceId')).toBeNull();
    await advance(REGISTER_RETRY_MS - 1000);
    expect(giveOAuthClient).toHaveBeenCalledTimes(1);
    await advance(1000);
    await waitFor(() => {
      expect(onPaired).toHaveBeenCalled();
    });
    expect(giveOAuthClient).toHaveBeenCalledTimes(2);
  });

  it('goes on with the secret when the Pi keeps no client for this server', async () => {
    vi.mocked(askForOAuthClient).mockResolvedValue(CREATED);
    vi.mocked(giveOAuthClient).mockResolvedValue('unwanted');
    const { result } = renderHook(() => useRegistration(true, onPaired));
    await waitFor(() => {
      expect(onPaired).toHaveBeenCalled();
    });
    expect(localStorage.getItem('maxmix.deviceId')).toBe('0a1b2c3d4e5f');
    expect(result.current).toBe(false);
  });

  it('no longer says pairing could not finish once it stops', async () => {
    vi.mocked(askForOAuthClient).mockResolvedValue({ state: 'unavailable', retryAfterMs: null });
    const { result, rerender } = renderHook(({ isRunning }) => useRegistration(isRunning, onPaired), {
      initialProps: { isRunning: true }
    });
    await waitFor(() => {
      expect(result.current).toBe(true);
    });
    rerender({ isRunning: false });
    expect(result.current).toBe(false);
  });
});
