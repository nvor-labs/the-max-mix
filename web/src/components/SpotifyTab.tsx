import { useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import type { TabBarProps } from '../dashboard/props';
import { usePosition } from '../hooks/positionStore';
import type { PositionStore } from '../hooks/positionStore';
import type { LyricsLookup } from '../hooks/useLyrics';
import type { SidePanel } from '../hooks/useSidePanel';
import type { QueueStatus } from '../hooks/useSpotifyQueue';
import { useT } from '../i18n/translate';
import type { SpeakerSelection } from '../speakers/useSpeakerSelection';
import type { PlaybackState, PlayerControls, Track } from '../types';
import AlbumArtPlayer from './AlbumArtPlayer';
import { tabPanelId } from './AppTabs';
import TabBar from './dashboard/TabBar';
import ErrorBoundary from './ErrorBoundary';
import LyricsPanel from './LyricsPanel';
import { TabShownContext } from './Modal';
import PanelNav from './PanelNav';
import SpeakersView from './SpeakersView';
import SpotifySetup from './SpotifySetup';
import TabBackdrop from './TabBackdrop';
import TrackQueue from './TrackQueue';

/** How long the Speakers view stays after a choice is saved, before the panel goes back to the lyrics or queue. */
const SPEAKERS_SAVED_SHOWN_MS = 5000;

/**
 * `playback` moved on to where `position` is, for what shows the song's progress: only this part draws again as the song
 * moves, each second while `live` (in sight), not the whole page.
 */
function AtPosition({
  position,
  live,
  playback,
  children
}: Readonly<{
  position: PositionStore;
  live: boolean;
  playback: PlaybackState | null;
  children: (playback: PlaybackState | null, positionMs: number) => ReactNode;
}>) {
  const positionMs = usePosition(position, live);
  return children(playback && { ...playback, progress_ms: positionMs }, positionMs);
}

type SpotifyTabProps = Readonly<{
  tabBar: TabBarProps;
  asleep: boolean;
  /** What the sign-in shows; null while someone is signed in, when the player and its panel show instead. */
  setup: { offline: boolean; signInError: string | null; onDetails: () => void } | null;
  /** The music shown: the Sonos group's the kiosk plays on, or Spotify's. */
  playback: PlaybackState | null;
  /** The same with the volume the player's slider moves, which is the Sonos rooms' while they play along. */
  playerPlayback: PlaybackState | null;
  position: PositionStore;
  isPlaying: boolean;
  controls: Omit<PlayerControls, 'playback' | 'isPlaying'>;
  controlsEnabled: boolean;
  speakerLabel: string | undefined;
  /** A playback problem, said in the player. */
  problem: ReactNode;
  panel: SidePanel;
  lyrics: LyricsLookup;
  queue: {
    tracks: Track[];
    status: QueueStatus;
    error: string | null;
    retryAllowed: boolean;
    onRetry: () => void;
    onConnect: () => void;
    onSearch: () => void;
    /** Skips this many songs ahead. */
    onSkipAhead: (steps: number) => Promise<unknown>;
    /** Only a Sonos's queue can be reordered; Spotify's Web API has no way to move a queued song. */
    onMove: ((from: number, to: number) => Promise<boolean>) | undefined;
  };
  speakers: SpeakerSelection;
  onKiosk: boolean;
  browserDeviceId: string | null;
}>;

/** The Spotify tab: the player beside a panel with the queue, the lyrics or the speakers, or the sign-in to Spotify. */
export default function SpotifyTab({
  tabBar,
  asleep,
  setup,
  playback,
  playerPlayback,
  position,
  isPlaying,
  controls,
  controlsEnabled,
  speakerLabel,
  problem,
  panel,
  lyrics,
  queue,
  speakers,
  onKiosk,
  browserDeviceId
}: SpotifyTabProps) {
  const t = useT();
  const isShown = tabBar.active === 'spotify';
  const inSight = isShown && !asleep;
  const lyricsShown = panel.view === 'lyrics';
  // Out of sight (another tab, or asleep) the lyrics do not move on ten times a second.
  const lyricsInSight = lyricsShown && inSight;
  const speakersShown = panel.view === 'speakers';
  // Once a choice is saved there is nothing left to do in the Speakers view, so a moment later the panel goes back to its
  // own view. Another change, or another view tapped meanwhile, calls that off.
  const [speakersSaved, setSpeakersSaved] = useState(false);
  const showDefaultPanel = panel.showDefault;
  // Adjusted during render, like the panel's own view (usePanelView), not in an effect.
  if (speakersSaved && (!speakersShown || speakers.dirty)) setSpeakersSaved(false);
  useEffect(() => {
    if (!speakersSaved) return;
    const timer = setTimeout(() => {
      setSpeakersSaved(false);
      showDefaultPanel();
    }, SPEAKERS_SAVED_SHOWN_MS);
    return () => clearTimeout(timer);
  }, [speakersSaved, showDefaultPanel]);
  const saveSpeakers = async () => {
    if (await speakers.save()) setSpeakersSaved(true);
  };
  // While the Speakers view shows a changed choice, the buttons save or cancel it; elsewhere they switch the view.
  let speakersButton: 'speakers' | 'save' | 'saving' = 'speakers';
  if (speakersShown && speakers.saving) speakersButton = 'saving';
  else if (speakersShown && speakers.dirty) speakersButton = 'save';
  // True while a tapped queue song is being skipped to, so a second tap cannot start another jump.
  const [isJumping, setIsJumping] = useState(false);
  /** Plays the queue song at this position by skipping past the ones before it. */
  const playQueueTrack = async (index: number) => {
    setIsJumping(true);
    try {
      await queue.onSkipAhead(index + 1);
    } finally {
      setIsJumping(false);
    }
  };

  return (
    <TabShownContext value={isShown}>
      <div
        className="app-tab-panel on-photo"
        role="tabpanel"
        id={tabPanelId('spotify')}
        aria-label={t('tabs.spotify')}
        hidden={!isShown}
      >
        {isShown && <TabBackdrop now={tabBar.now} />}
        {/* Each tab's bar is drawn while its tab shows, like the photo: a hidden one would only keep measuring itself. */}
        {isShown && (
          <div className="floating-bar">
            <TabBar {...tabBar} />
          </div>
        )}
        {/* Each tab's content fails on its own (ErrorBoundary), under a tab bar that still works. */}
        <ErrorBoundary name="spotify" resetKey={tabBar.active}>
          <div className="room-frame">
            <main className={`listening-room${setup ? ' is-setup' : ''}`}>
              <section className="player-section" aria-label={t('dashboard.now_playing')}>
                {setup ? (
                  <SpotifySetup {...setup} />
                ) : (
                  <AtPosition position={position} live={inSight} playback={playerPlayback}>
                    {shown => (
                      <AlbumArtPlayer
                        {...controls}
                        playback={shown}
                        isPlaying={isPlaying}
                        controlsEnabled={controlsEnabled}
                        speakerLabel={speakerLabel}
                        speakersOpen={speakersShown}
                        onOpenSpeakers={() => panel.show('speakers')}
                        problem={problem}
                      />
                    )}
                  </AtPosition>
                )}
              </section>

              {!setup && (
                <div className="side-panel" data-showing={panel.view}>
                  {/* All three stay put and cross-fade; the hidden ones are inert, so neither a tap nor a screen reader reaches them. */}
                  <section
                    className="queue-section side-panel-view"
                    aria-label={t('spotify_tab.upcoming')}
                    inert={panel.view !== 'queue'}
                    data-view="queue"
                  >
                    <TrackQueue
                      queue={queue.tracks}
                      error={queue.error}
                      status={queue.status}
                      onRetry={queue.onRetry}
                      onConnect={queue.onConnect}
                      retryAllowed={queue.retryAllowed}
                      onPlay={playQueueTrack}
                      playDisabled={!controlsEnabled || isJumping}
                      onMove={queue.onMove}
                      onSearch={queue.onSearch}
                    />
                  </section>
                  <div className="side-panel-view" inert={!lyricsShown} data-view="lyrics">
                    <AtPosition position={position} live={lyricsInSight} playback={playback}>
                      {(_playback, positionMs) => (
                        <LyricsPanel
                          track={playback?.item}
                          lookup={lyrics}
                          shown={lyricsInSight}
                          progressMs={positionMs}
                          playing={playback?.is_playing === true}
                          syncing={panel.lyricsSyncing}
                          onSynced={panel.endSync}
                        />
                      )}
                    </AtPosition>
                  </div>
                  <section
                    className="side-panel-view"
                    aria-label={t('panel.speakers')}
                    inert={!speakersShown}
                    data-view="speakers"
                  >
                    <SpeakersView selection={speakers} onKiosk={onKiosk} browserDeviceId={browserDeviceId} />
                  </section>
                </div>
              )}
              {!setup && (
                <PanelNav
                  view={panel.view}
                  onShow={panel.show}
                  lyricsSyncing={panel.lyricsSyncing}
                  speakersButton={speakersButton}
                  onSave={() => void saveSpeakers()}
                  onCancel={speakers.cancel}
                />
              )}
            </main>
          </div>
        </ErrorBoundary>
      </div>
    </TabShownContext>
  );
}
