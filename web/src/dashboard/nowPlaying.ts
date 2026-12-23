import type { PlayerControls, PlaybackState } from '../types';
import type { NowPlayingProps } from './props';

/** Past this far into a song, Previous starts the song over instead of going to the one before it. */
const RESTART_AFTER_MS = 5000;

/** After a pause, how long the Dashboard keeps showing the song, so it can be played again from there. */
export const PAUSED_SHOWN_MS = 5 * 60_000;

/** The song `playback` holds, as Spotify's Web API (`item`) or its player in the page (`track_window`) gives it. */
function trackOf(playback: PlaybackState | null | undefined) {
  return playback?.item ?? playback?.track_window?.current_track;
}

/**
 * Like most players: well into a song, Previous replays it from the start; near the start it goes back a song. With
 * no song before it (the first in the queue), it replays the song from the start.
 */
export function goBack(
  playback: PlaybackState | null | undefined,
  onSeek: (positionMs: number) => unknown,
  onPrevious: () => unknown
) {
  const disallows = playback?.actions?.disallows;
  const progressMs = playback?.progress_ms ?? playback?.position ?? 0;
  const restart = !disallows?.seeking && (progressMs > RESTART_AFTER_MS || disallows?.skipping_prev);
  return restart ? onSeek(0) : onPrevious();
}

/** Whether Previous can do anything: go back a song, or else start this one over. */
export const canGoBack = (playback: PlaybackState | null | undefined): boolean =>
  !playback?.actions?.disallows?.skipping_prev || !playback.actions.disallows.seeking;

/** What the Dashboard's card under the clock shows for `playback`, or null with no song to show. */
export function nowPlayingCard(
  playback: PlaybackState | null | undefined,
  controls: Pick<PlayerControls, 'onPlayPause' | 'onNext'> & { controlsEnabled: boolean }
): NowPlayingProps | null {
  const track = trackOf(playback);
  const title = track?.name || track?.title;
  if (!track || !title) return null;
  const progressMs = playback?.progress_ms ?? playback?.position ?? 0;
  const durationMs = track.duration_ms || playback?.duration || 0;
  return {
    title,
    artist: track.artists ? track.artists.map(artist => artist.name).join(', ') : track.artist || '',
    artUrl: track.album?.images?.[0]?.url || track.albumArt || null,
    isPlaying: Boolean(playback?.is_playing),
    progress: durationMs > 0 ? progressMs / durationMs : 0,
    controlsEnabled: controls.controlsEnabled,
    onPlayPause: controls.onPlayPause,
    onNext: controls.onNext
  };
}
