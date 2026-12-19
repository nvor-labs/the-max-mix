// cspell:ignore mpegurl
// An episode's audio into an audio element: an MP3 file (what NRK's podcasts are) straight in, an HLS playlist through
// hls.js, which is loaded only then. On the kiosk Chromium's sound goes to the chosen speakers, as Soloist's does
// (server/src/pipewire.ts).

import type { PodcastPlayback } from 'countdown-api';

type HlsModule = typeof import('hls.js');

const loadHlsJs = (): Promise<HlsModule> => import('hls.js');

/** The audio could not be played: an HLS playlist where neither the browser nor hls.js can play one. */
export class UnplayableError extends Error {
  override name = 'UnplayableError';
}

/**
 * Gives `audio` the episode's audio, which hls.js starts `from` seconds in. Returns what lets it go again. `loadHls` is
 * for the tests. When hls.js cannot go
 * on (a fatal error it could not get over), the element gets an `error` event, as it does when it fails to play an
 * MP3, rather than stalling.
 */
export async function attachSource(
  audio: HTMLAudioElement,
  source: Pick<PodcastPlayback, 'url' | 'format'>,
  from: number,
  loadHls: () => Promise<HlsModule> = loadHlsJs
): Promise<() => void> {
  const release = () => {
    audio.removeAttribute('src');
    audio.load();
  };
  if (source.format === 'mp3' || audio.canPlayType('application/vnd.apple.mpegurl') !== '') {
    audio.src = source.url;
    return release;
  }
  const { default: Hls } = await loadHls();
  if (!Hls.isSupported()) throw new UnplayableError('this browser cannot play HLS');
  const hls = new Hls({ startPosition: from });
  let isDestroyed = false;
  const destroy = () => {
    if (isDestroyed) return;
    isDestroyed = true;
    hls.destroy();
  };
  let hasRecovered = false;
  hls.on(Hls.Events.ERROR, (_event, data) => {
    if (!data.fatal) return;
    // A broken media buffer can often be rebuilt: tried once, as hls.js suggests.
    if (!hasRecovered && data.type === Hls.ErrorTypes.MEDIA_ERROR) {
      hasRecovered = true;
      hls.recoverMediaError();
      return;
    }
    destroy();
    audio.dispatchEvent(new Event('error'));
  });
  hls.loadSource(source.url);
  hls.attachMedia(audio);
  return () => {
    destroy();
    release();
  };
}
