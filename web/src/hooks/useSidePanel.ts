import { useState } from 'react';
import type { LyricsLookup } from './useLyrics';
import { usePanelView } from './usePanelView';
import type { LyricsAvailability, PanelView } from './usePanelView';

/** Whether the song has lyrics to open the panel on; an instrumental, a failed lookup or no song counts as none. */
function lyricsAvailability({ status, lyrics }: LyricsLookup): LyricsAvailability {
  if (status === 'loading') return 'unknown';
  return status === 'ready' && lyrics?.kind !== 'instrumental' ? 'found' : 'none';
}

/**
 * The Spotify tab's middle panel: which view it shows (usePanelView), and whether the lyrics are being synced. Tapping
 * Lyrics while the lyrics show starts sync mode for the song playing; it ends with a tap on a line, another tap on
 * Lyrics, another view or another song.
 */
export function useSidePanel(lyrics: LyricsLookup, playing: boolean, track: string | null) {
  const { view, show: showView, showDefault } = usePanelView(lyricsAvailability(lyrics), playing, track);
  const [syncingTrack, setSyncingTrack] = useState<string | null>(null);
  const lyricsSyncing = view === 'lyrics' && track !== null && syncingTrack === track;
  const show = (next: PanelView) => {
    if (next === 'lyrics' && view === 'lyrics') {
      setSyncingTrack(lyricsSyncing ? null : track);
      return;
    }
    setSyncingTrack(null);
    showView(next);
  };
  return { view, show, showDefault, lyricsSyncing, endSync: () => setSyncingTrack(null) };
}

export type SidePanel = ReturnType<typeof useSidePanel>;
