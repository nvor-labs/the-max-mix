import { describe, expect, it, vi } from 'vitest';
import { attachSource, UnplayableError } from './audio';

const ERROR = 'hlsError';
const MEDIA_ERROR = 'mediaError';
const NETWORK_ERROR = 'networkError';

/**
 * Stands in for hls.js: `supported` says whether the browser has Media Source Extensions. `fail` raises an error event
 * as hls.js does.
 */
function fakeHls(supported: boolean) {
  const listeners: ((event: string, data: { type: string; fatal: boolean }) => void)[] = [];
  const instance = {
    loadSource: vi.fn(),
    attachMedia: vi.fn(),
    destroy: vi.fn(),
    recoverMediaError: vi.fn(),
    on: vi.fn((event: string, listener: (typeof listeners)[number]) => {
      if (event === ERROR) listeners.push(listener);
    })
  };
  const Hls = Object.assign(
    vi.fn(function FakeHls() {
      return instance;
    }),
    {
      isSupported: () => supported,
      Events: { ERROR },
      ErrorTypes: { MEDIA_ERROR, NETWORK_ERROR }
    }
  );
  const load = vi.fn(() => Promise.resolve({ default: Hls } as unknown as typeof import('hls.js')));
  const fail = (type: string, fatal = true) => {
    for (const listener of listeners) listener(ERROR, { type, fatal });
  };
  return { Hls, instance, load, fail };
}

const HLS = { url: 'https://nrk.example/master.m3u8', format: 'hls' } as const;

describe('attachSource', () => {
  it('plays an MP3 straight in the element, and never loads hls.js', async () => {
    const audio = new Audio();
    const { load } = fakeHls(true);
    const release = await attachSource(audio, { url: 'https://podkast.nrk.no/fil/a.mp3', format: 'mp3' }, 0, load);
    expect(audio.src).toBe('https://podkast.nrk.no/fil/a.mp3');
    expect(load).not.toHaveBeenCalled();
    release();
    expect(audio).not.toHaveAttribute('src');
  });

  it('plays an HLS playlist through hls.js, loaded only then', async () => {
    const audio = new Audio();
    const { instance, load } = fakeHls(true);
    const release = await attachSource(audio, { url: 'https://nrk.example/master.m3u8', format: 'hls' }, 0, load);
    expect(load).toHaveBeenCalledOnce();
    expect(instance.loadSource).toHaveBeenCalledWith('https://nrk.example/master.m3u8');
    expect(instance.attachMedia).toHaveBeenCalledWith(audio);
    release();
    expect(instance.destroy).toHaveBeenCalledOnce();
  });

  it('has hls.js start where the episode was left', async () => {
    const { Hls, load } = fakeHls(true);
    await attachSource(new Audio(), HLS, 1027, load);
    expect(Hls).toHaveBeenCalledWith({ startPosition: 1027 });
  });

  it('plays HLS straight in an element that can', async () => {
    const audio = new Audio();
    vi.spyOn(audio, 'canPlayType').mockReturnValue('maybe');
    const { load } = fakeHls(true);
    await attachSource(audio, { url: 'https://nrk.example/master.m3u8', format: 'hls' }, 0, load);
    expect(audio.src).toBe('https://nrk.example/master.m3u8');
    expect(load).not.toHaveBeenCalled();
  });

  it('leaves hls.js to get over an error that is not fatal', async () => {
    const audio = new Audio();
    const onError = vi.fn();
    audio.addEventListener('error', onError);
    const { instance, load, fail } = fakeHls(true);
    await attachSource(audio, HLS, 0, load);
    fail(NETWORK_ERROR, false);
    expect(instance.destroy).not.toHaveBeenCalled();
    expect(onError).not.toHaveBeenCalled();
  });

  it('tries once to recover from a fatal media error, then gives up as the element does', async () => {
    const audio = new Audio();
    const onError = vi.fn();
    audio.addEventListener('error', onError);
    const { instance, load, fail } = fakeHls(true);
    const release = await attachSource(audio, HLS, 0, load);
    fail(MEDIA_ERROR);
    expect(instance.recoverMediaError).toHaveBeenCalledOnce();
    expect(onError).not.toHaveBeenCalled();
    fail(MEDIA_ERROR);
    expect(instance.recoverMediaError).toHaveBeenCalledOnce();
    expect(instance.destroy).toHaveBeenCalledOnce();
    expect(onError).toHaveBeenCalledOnce();
    release();
    expect(instance.destroy).toHaveBeenCalledOnce();
  });

  it('gives up on any other fatal error as the element does', async () => {
    const audio = new Audio();
    const onError = vi.fn();
    audio.addEventListener('error', onError);
    const { instance, load, fail } = fakeHls(true);
    await attachSource(audio, HLS, 0, load);
    fail(NETWORK_ERROR);
    expect(instance.recoverMediaError).not.toHaveBeenCalled();
    expect(instance.destroy).toHaveBeenCalledOnce();
    expect(onError).toHaveBeenCalledOnce();
  });

  it('cannot play HLS where neither the browser nor hls.js can', async () => {
    const { load } = fakeHls(false);
    await expect(
      attachSource(new Audio(), { url: 'https://nrk.example/master.m3u8', format: 'hls' }, 0, load)
    ).rejects.toThrow(UnplayableError);
  });
});
