import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { airdropStatus, readAirdropPicture, startAirdrop, stopAirdrop } from './kioskAirdrop';
import { decodeQr } from './qrDecode';

vi.mock('./qrDecode', () => ({ decodeQr: vi.fn() }));

const URL = 'http://127.0.0.1:7341/airdrop';

function answer(status: number, body: unknown) {
  const fetchMock = vi.fn(() => Promise.resolve(Response.json(body, { status })));
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

function fail() {
  vi.stubGlobal(
    'fetch',
    vi.fn(() => Promise.reject(new TypeError('Failed to fetch')))
  );
}

afterEach(() => vi.unstubAllGlobals());

describe('airdropStatus', () => {
  it('says whether the kiosk takes AirDrop, where its window is, its name and why it failed', async () => {
    const fetchMock = answer(200, { available: true, state: 'failed', name: 'The Max Mix', reason: 'radio' });
    await expect(airdropStatus()).resolves.toEqual({
      available: true,
      state: 'failed',
      name: 'The Max Mix',
      reason: 'radio'
    });
    expect(fetchMock).toHaveBeenCalledWith(URL, { signal: null });
  });

  it('drops a name or a reason it does not know', async () => {
    answer(200, { available: true, state: 'waiting', name: '', reason: 'moon' });
    await expect(airdropStatus()).resolves.toEqual({ available: true, state: 'waiting' });
  });

  it.each([
    ['an older service', 404, ''],
    ['an answer that is not a status', 200, { available: 'yes', state: 'idle' }],
    ['a state it does not know', 200, { available: true, state: 'sleeping' }],
    ['no object at all', 200, null]
  ])('says nothing for %s', async (_what, status, body) => {
    answer(status, body);
    await expect(airdropStatus()).resolves.toBeUndefined();
  });

  it('says nothing when the service does not answer', async () => {
    fail();
    await expect(airdropStatus()).resolves.toBeUndefined();
  });
});

describe('starting and stopping a window', () => {
  it('posts, answering the status the start left, or nothing when the kiosk could not', async () => {
    const fetchMock = answer(200, { available: true, state: 'starting' });
    await expect(startAirdrop()).resolves.toEqual({ available: true, state: 'starting' });
    expect(fetchMock).toHaveBeenCalledWith(`${URL}/start`, { method: 'POST' });
    await stopAirdrop();
    expect(fetchMock).toHaveBeenLastCalledWith(`${URL}/stop`, { method: 'POST' });
    answer(409, { available: false, state: 'idle' });
    await expect(startAirdrop()).resolves.toBeUndefined();
    fail();
    await expect(startAirdrop()).resolves.toBeUndefined();
    await expect(stopAirdrop()).resolves.toBeUndefined();
  });

  it('sends a stop only once the start before it is answered, so they arrive in order', async () => {
    let answerStart = () => {};
    const fetchMock = vi.fn((url: string) =>
      url.endsWith('/start')
        ? new Promise<Response>(resolve => {
            answerStart = () => resolve(Response.json({ available: true, state: 'starting' }));
          })
        : Promise.resolve(Response.json({ available: true, state: 'idle' }))
    );
    vi.stubGlobal('fetch', fetchMock);
    const started = startAirdrop();
    const stopped = stopAirdrop();
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    answerStart();
    await Promise.all([started, stopped]);
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([`${URL}/start`, `${URL}/stop`]);
  });
});

describe('readAirdropPicture', () => {
  const pixels = { width: 2, height: 2 };
  const close = vi.fn();
  const bitmap = { width: 2, height: 2, close };

  beforeEach(() => {
    vi.stubGlobal(
      'createImageBitmap',
      vi.fn(() => Promise.resolve(bitmap))
    );
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      drawImage: vi.fn(),
      getImageData: () => pixels
    } as unknown as CanvasRenderingContext2D);
  });

  const picture = () => {
    const fetchMock = vi.fn(() => Promise.resolve(new Response('png', { headers: { 'Content-Type': 'image/png' } })));
    vi.stubGlobal('fetch', fetchMock);
    return fetchMock;
  };

  it('reads the network from the picture, past any cache, and lets go of the picture', async () => {
    const fetchMock = picture();
    vi.mocked(decodeQr).mockResolvedValue('WIFI:T:WPA;S:Attic;P:battery staple;;');
    await expect(readAirdropPicture()).resolves.toEqual({
      kind: 'network',
      network: { ssid: 'Attic', password: 'battery staple', hidden: false, security: 'psk' }
    });
    expect(fetchMock).toHaveBeenCalledWith(`${URL}/picture`, { signal: null, cache: 'no-store' });
    expect(decodeQr).toHaveBeenCalledWith(pixels);
    expect(close).toHaveBeenCalled();
  });

  it.each([
    ['not-wifi', null],
    ['not-wifi', 'https://example.com'],
    ['unsupported', 'WIFI:T:WEP;S:Attic;P:abc;;']
  ])('says %s for a picture showing %s', async (kind, text) => {
    picture();
    vi.mocked(decodeQr).mockResolvedValue(text);
    await expect(readAirdropPicture()).resolves.toEqual({ kind });
  });

  it('finds no Wi-Fi code in a picture that cannot be opened', async () => {
    picture();
    vi.stubGlobal(
      'createImageBitmap',
      vi.fn(() => Promise.reject(new Error('broken')))
    );
    await expect(readAirdropPicture()).resolves.toEqual({ kind: 'not-wifi' });
  });

  it('says nothing when there is no picture to fetch', async () => {
    answer(404, {});
    await expect(readAirdropPicture()).resolves.toBeUndefined();
    fail();
    await expect(readAirdropPicture()).resolves.toBeUndefined();
  });
});
