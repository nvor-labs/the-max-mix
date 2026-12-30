import { useState, useEffect, useRef, useSyncExternalStore } from 'react';
import type { CSSProperties } from 'react';
import type { StoredBikes } from 'countdown-api';
import { crossfade } from '../utils/crossfade';
import { useSpotifyPlayer } from '../hooks/useSpotifyPlayer';
import type { PlaybackProblem } from '../hooks/useSpotifyPlayer';
import { useAlongVolume } from '../hooks/useAlongVolume';
import { useSonosPlayer } from '../hooks/useSonosPlayer';
import { useTimezone } from '../hooks/useTimezone';
import { useSpotifyCooldown } from '../hooks/useSpotifyCooldown';
import { useKioskUpdate } from '../hooks/useKioskUpdate';
import { useSpotifyPolling } from '../hooks/useSpotifyPolling';
import { useDeviceConfig } from '../hooks/useDeviceConfig';
import { startNextAsleep, useScreenSleep } from '../hooks/useScreenSleep';
import { useAutoSwitch } from '../hooks/useAutoSwitch';
import { IDLE_DASHBOARD_MS, useIdle } from '../hooks/useIdle';
import { useWifiAtStart } from '../hooks/useWifiAtStart';
import { reloadApp } from '../utils/reloadApp';
import { useLyrics } from '../hooks/useLyrics';
import { useIsOffline } from '../hooks/useOnlineStatus';
import { useShareStatus } from '../countdown/status';
import type { AppStatus } from '../countdown/status';
import { peopleOnKiosk, switchPerson } from '../spotify/auth';
import { reloadSettings } from '../spotify/settings';
import { getKioskSonosLeader, playOnSonosRoom } from '../sonos/kiosk';
import { rememberSpeaker } from '../spotify/knownDevices';
import { useSpeakerSelection } from '../speakers/useSpeakerSelection';
import { isKiosk } from '../utils/kiosk';
import { debugLog } from '../utils/debugLog';
import { dimmedBrightness, quietDimmedBrightness, setBacklight, tapPassesDim } from '../utils/backlight';
import { isQuietTime } from '../utils/quietHours';
import { useLights } from '../hooks/useLights';
import { useClipInbox } from '../hooks/useClipInbox';
import { bikeMapTiles, sameTiles } from '../bikes/mapTiles';
import type { MapTiles } from '../bikes/mapTiles';
import { bikesTab } from '../bikes/tab';
import { useBikes } from '../bikes/useBikes';
import { hasCamera as askHasCamera } from '../utils/kioskCamera';
import { useLingers } from '../hooks/useLingers';
import { usePodcastPlayer } from '../hooks/usePodcastPlayer';
import { usePodcasts, usePodcastsTab } from '../hooks/usePodcasts';
import { DEFAULT_CLOCK_FORMAT } from '../utils/clockFormat';
import { DEFAULT_LANGUAGE, LanguageContext, localeOf, setCountry } from '../i18n/language';
import type { Language } from '../i18n/language';
import { translate } from '../i18n/translate';
import type { PlayingOn } from '../speakers/useSpeakerSelection';
import type { MusicChoice } from '../types';
import type { TabBarProps, TabId } from '../dashboard/props';
import { nowPlayingCard, PAUSED_SHOWN_MS } from '../dashboard/nowPlaying';
import { useReportProblem } from '../problems/problems';
import { liveDashboard } from '../dashboard/live';
import { useThemeAndDisplay } from '../hooks/useThemeAndDisplay';
import { useLogChanges } from '../hooks/useLogChanges';
import { useSidePanel } from '../hooks/useSidePanel';
import { useSpotifyQueue } from '../hooks/useSpotifyQueue';
import { TabShownContext, useIsAnySheetOpen } from './Modal';
import { describePlayback, PlayerProblem, type PlaybackNoticeState, type PlayerNotice } from './PlaybackNotice';
import BikesView from './BikesView';
import LightsView from './LightsView';
import MessagesView from './MessagesView';
import PodcastsView from './PodcastsView';
import SettingsPanel from './SettingsPanel';
import PersonWizard from './setup/PersonWizard';
import type { PersonTask } from './setup/PersonWizard';
import type { SettingsSection } from './SettingsPanel';
import RestartCountdown from './RestartCountdown';
import MusicPicker from './MusicPicker';
import DebugConsole from './DebugConsole';
import SleepLayers from './SleepScreen';
import PodcastSpeakersSheet from './PodcastSpeakersSheet';
import { tabPanelId } from './AppTabs';
import DashboardScreen from './DashboardScreen';
import ErrorBoundary from './ErrorBoundary';
import TabBackdrop from './TabBackdrop';
import TabBar from './dashboard/TabBar';
import SpotifyTab from './SpotifyTab';

/** The minute it is now; the tab bar's clock changes only when this does. */
const currentMinute = () => Math.floor(Date.now() / 60_000);

/** The screen's states as the debug console's status says them. */
const SCREEN_STATES: Record<AppStatus['screen'], string> = { awake: 'Awake', dimmed: 'Dimmed', asleep: 'Asleep' };

/** The problems of the kiosk's player itself: until it is ready, they are what the player says. */
const SOLOIST_RECOVERIES = new Set<PlaybackProblem['recovery']>(['soloist-key', 'pick-on-phone', 'reconnect']);

/** What the player names as playing, in `language`. */
function playingOnLabel(playing: PlayingOn | undefined, language: Language): string | undefined {
  if (!playing) return undefined;
  if ('name' in playing) return playing.name;
  if ('tablet' in playing) return translate('speakers.this_tablet', language);
  return translate('speakers.count', language, { count: playing.speakers });
}

export default function TabletView() {
  const {
    playbackState,
    position: spotifyPosition,
    isAuthenticated,
    isConnecting,
    browserDeviceId,
    isPlayerActive,
    queueVersion,
    describeCurrentTrack,
    kioskQueue: playerQueue,
    error: playerError,
    problem: playerProblem,
    retryPlayback,
    reconnectPlayer,
    togglePlay,
    nextTrack,
    skipAhead,
    previousTrack,
    seek,
    setVolume,
    toggleShuffle,
    cycleRepeat,
    transferPlayback,
    handOff,
    playMusic: playMusicOnSpotify
  } = useSpotifyPlayer();
  const sonos = useSonosPlayer();
  const followingSonos = sonos.active;
  // What the tablet shows: the Sonos group the kiosk plays on, or else Spotify's playback.
  const shownPlayback = followingSonos ? sonos.playback : playbackState;
  const shownPosition = followingSonos ? sonos.position : spotifyPosition;
  const error = playerError;
  const browserOffline = useIsOffline(playerError);
  // While a Sonos plays, Spotify's queue is not what plays next; the Sonos says its next song itself. Without the kiosk's
  // player nothing plays here, and nothing is read.
  const soloistReady = browserDeviceId !== null;
  const canPollQueue = isAuthenticated && soloistReady && !followingSonos;
  const spotifyRetryAt = useSpotifyCooldown();
  const waitingForSpotify = spotifyRetryAt > 0;
  const { quotaExceeded } = useSpotifyPolling();

  const [isRefreshingPlayback, setIsRefreshingPlayback] = useState(false);
  const [minute, setMinute] = useState(currentMinute);
  // The Settings tab starts on its first page; the sign-in prompts bring it up on the Spotify page.
  const [settingsSection, setSettingsSection] = useState<SettingsSection | undefined>();
  const [isMusicOpen, setIsMusicOpen] = useState(false);
  // Every start (kiosk start, reload, coming back from a sign-in) opens on the Dashboard, except after a failed sign-in,
  // whose message the Spotify tab shows.
  const [screen, setScreen] = useState<TabId>('dashboard');
  // Every change of tab fades across the whole screen, whether tapped, idle or from a prompt.
  const goToScreen = (next: TabId) => crossfade(() => setScreen(next));
  const [isDebugOpen, setIsDebugOpen] = useState(false);
  // The Spotify sign-in, in the wizard's chapters, opened from the player's "Soloist key needed".
  const [personTask, setPersonTask] = useState<PersonTask | null>(null);
  // AirPlay, Bluetooth and Sonos need the Pi's server, so they are offered on the kiosk only.
  const [onKiosk] = useState(isKiosk);

  // Music picked while a Sonos plays goes to the Sonos (a song, album or playlist; Liked Songs cannot).
  const playMusic = (choice: MusicChoice) => {
    goToScreen('spotify');
    return sonos.active ? sonos.play(choice.uri) : playMusicOnSpotify(choice);
  };

  // Spotify's device list can leave out a speaker that plays (Sonos does), so the drawer remembers each one seen playing.
  const playingDevice = playbackState?.device;
  useEffect(() => {
    rememberSpeaker(playingDevice);
    if (playingDevice) debugLog('info', 'playing device', JSON.stringify(playingDevice));
  }, [playingDevice]);
  const isPlaying = Boolean(shownPlayback?.is_playing);
  const currentTrack = shownPlayback?.item;
  // The Podcasts tab's episodes play in the page, through the same speakers as Spotify (the Pi routes Chromium's sound
  // as it routes Soloist's), so only one plays at a time: an episode starting pauses the music this tablet plays (itself
  // or its Sonos), as a person switch does, and the music starting pauses the episode.
  const pauseMusicRef = useRef<() => void>(() => {});
  const podcastPlayer = usePodcastPlayer(() => pauseMusicRef.current());
  const pausePodcast = podcastPlayer.pause;
  const musicWasPlayingRef = useRef(isPlaying);
  useEffect(() => {
    if (isPlaying && !musicWasPlayingRef.current) pausePodcast();
    musicWasPlayingRef.current = isPlaying;
  }, [isPlaying, pausePodcast]);
  // A message being recorded or played (the Messages tab) keeps the kiosk on its tab and awake, as music does.
  const [isClipBusy, setIsClipBusy] = useState(false);
  const listening = isPlaying || podcastPlayer.isPlaying || isClipBusy;
  // What the kiosk plays itself, or follows on its Sonos: only that wakes a sleeping screen, not a phone playing.
  const kioskPlaying = (isPlaying && (isPlayerActive || followingSonos)) || podcastPlayer.isPlaying || isClipBusy;

  // Left alone with nothing playing, the kiosk shows the Dashboard, which dims after a while and then sleeps the chosen
  // minutes later (see useScreenSleep). The screen stays on and bright while music plays. In quiet hours it sleeps a
  // minute after the last touch, on any tab, and a screen with a backlight fades well down five seconds after
  // the touch.
  // A kiosk that starts with no network opens on Settings › Wi-Fi, and stays there (rather than going idle to the
  // Dashboard) until it is on one, joined there or back by itself; then it goes to the Dashboard.
  // Later on, the Dashboard's feed dropping has the Pi asked whether its Wi-Fi went with it (a router off in the day),
  // which Chromium, online through Tailscale, would not say.
  const feed = liveDashboard();
  const feedDown = useSyncExternalStore(feed.subscribe, () => feed.getSnapshot().downSince !== null);
  const { needsWifi, wifiLost } = useWifiAtStart(
    onKiosk,
    {
      onNeeded: () =>
        crossfade(() => {
          setSettingsSection('wifi');
          setScreen('settings');
        }),
      // Started without a network, so the Spotify player and the Dashboard's data failed to load: start again.
      onConnected: reloadApp
    },
    feedDown
  );
  const isOffline = browserOffline || wifiLost;
  // A phone giving the kiosk its Wi-Fi (Settings › Wi-Fi › Hotspot) takes minutes with nobody touching the
  // screen, so the kiosk stays on Settings, awake, until it is done.
  const [isPhoneSetup, setIsPhoneSetup] = useState(false);
  const deviceConfig = useDeviceConfig();
  const ownedConfig = deviceConfig.owned ? deviceConfig.config : null;
  // The language everything on the tablet is in, and the page's own (lang), which Chromium's hyphenation and voices go by.
  // The country (the notice board's) picks English's locale before anything below writes a date: en-US in the US.
  const language = ownedConfig?.language ?? DEFAULT_LANGUAGE;
  const country = ownedConfig?.notice_board.country ?? null;
  setCountry(country);
  useEffect(() => {
    document.documentElement.lang = localeOf(language, country);
  }, [language, country]);
  // The Pi's time zone follows the config's (countdown-server's, from the kiosk's place), which the clock goes by.
  useTimezone(ownedConfig?.timezone ?? null);
  const {
    themeColour,
    dynamicColour,
    dynamicVars,
    screenSleepMinutes,
    quietHours,
    hasBacklight,
    brightness,
    changeThemeColour,
    changeDynamicColour,
    changeScreenSleep,
    changeQuietHours,
    changeBrightness
  } = useThemeAndDisplay({ deviceConfig, onKiosk, isPlaying, artUrl: currentTrack?.album?.images?.[0]?.url });
  // The time format applies across the tablet: the tab bar's clock and the Dashboard's times.
  const clockFormat = ownedConfig?.clock_format ?? DEFAULT_CLOCK_FORMAT;
  // The Podcasts tab, while the owner has NRK linked and hasn't switched it off; its shows are read while it is open.
  const hasPodcasts = usePodcastsTab(ownedConfig);
  // A kiosk whose Podcasts tab was taken away while it was open goes back to the Dashboard.
  if (screen === 'podcasts' && !hasPodcasts) setScreen('dashboard');
  const podcasts = usePodcasts(screen === 'podcasts');
  // The lights the owner let this kiosk switch (Home Assistant's, through the Pi's service); most kiosks have none.
  const lights = useLights(onKiosk, ownedConfig);
  const hasLights = lights.status !== null && lights.status.state !== 'off';
  // A kiosk whose lights were taken away while their tab was open goes back to the Dashboard.
  if (screen === 'lights' && !hasLights) setScreen('dashboard');
  // Video messages need the screen's camera, asked about each time the tab opens.
  const [clipCamera, setClipCamera] = useState(false);
  useEffect(() => {
    if (screen !== 'messages' || !onKiosk) return;
    const controller = new AbortController();
    void askHasCamera(controller.signal).then(found => {
      if (!controller.signal.aborted) setClipCamera(found);
    });
    return () => controller.abort();
  }, [screen, onKiosk]);
  const kioskUpdate = useKioskUpdate(onKiosk);
  // Going idle to the Dashboard waits for music, a network at start and a phone's Wi-Fi setup (above), and also for an
  // open sheet (someone is in the middle of something there) and an update someone started, whose progress shows in
  // Settings. On the Dashboard already there is nowhere to go, so nothing waits: going there again would only fade the
  // screen across to itself.
  const isSheetOpen = useIsAnySheetOpen();
  useIdle({
    enabled: onKiosk && screen !== 'dashboard',
    busy: listening || needsWifi || isPhoneSetup || isSheetOpen || kioskUpdate.isUpdating,
    idleMs: IDLE_DASHBOARD_MS,
    onIdle: () => goToScreen('dashboard')
  });
  const quiet = isQuietTime(quietHours, new Date(minute * 60_000));
  // The backlight of the dimmed screen (further in quiet hours). Bright enough to see, a tap on it presses what it lands on.
  const dimmedBacklight = quiet ? quietDimmedBrightness(brightness) : dimmedBrightness(brightness);
  const dimTapThrough = tapPassesDim(hasBacklight, dimmedBacklight);
  // Music, phone setup and an update someone is watching keep the screen awake. An open sheet and the Wi-Fi setup at
  // start do too, but not in quiet hours: left open overnight, they must not keep the screen lit until morning. The
  // restart countdown is a sheet as well, but the night's update shows it over the sleep screen, which it must not
  // light up.
  const sleep = useScreenSleep({
    enabled: onKiosk,
    keepAwake:
      listening ||
      isPhoneSetup ||
      kioskUpdate.isUpdating ||
      (!quiet && (needsWifi || (isSheetOpen && !kioskUpdate.countdown))),
    wakeFromSleep: kioskPlaying,
    onDashboard: screen === 'dashboard',
    sleepMs: screenSleepMinutes === 0 ? null : screenSleepMinutes * 60_000,
    quiet,
    backlit: hasBacklight,
    dimTapThrough
  });
  // A sleeping screen has no one watching it, so the Sonos is asked about less often.
  const setSonosSlowPolling = sonos.setSlowPolling;
  useEffect(() => {
    setSonosSlowPolling(sleep.asleep);
  }, [sleep.asleep, setSonosSlowPolling]);
  // Voice and video messages between the friends' tablets: the inbox is read every half minute for the tab's badge, on
  // the kiosk (it needs the Pi's microphone) or a build that mocks the server. The tab is there once the server has
  // answered that it has clips for this kiosk. A sleeping screen shows no badge, so it reads nothing meanwhile.
  const clips = useClipInbox(
    onKiosk || import.meta.env.VITE_COUNTDOWN_CONFIG === 'mock',
    screen === 'messages',
    sleep.asleep
  );
  const hasMessages = clips.available;
  if (screen === 'messages' && !hasMessages) setScreen('dashboard');
  // The backlight follows the setting, faded down while the screen is dimmed (further in quiet hours). Asleep,
  // the Pi turns the light off, and waking sets the backlight again, at once.
  let backlight = brightness;
  if (sleep.dimmed) backlight = dimmedBacklight;
  useEffect(() => {
    if (hasBacklight && !sleep.asleep) setBacklight(backlight, sleep.dimmed);
  }, [hasBacklight, backlight, sleep.asleep, sleep.dimmed]);
  // The bikes and scooters near the kiosk (countdown-server's, round the position in its config), read while the
  // Dashboard or the Bikes tab shows them: the scooters card follows the stops' boards while a scooter is near, and the
  // Bikes tab is there while the server has an answer (bike share on, with a position).
  const bikes = useBikes((screen === 'dashboard' || screen === 'bikes') && !sleep.asleep);
  const hasBikes = bikes !== null;
  // A kiosk whose bike share was switched off while its tab was open goes back to the Dashboard.
  if (screen === 'bikes' && !hasBikes) setScreen('dashboard');
  // The tab stays mounted once opened: the map never moves, so coming back to it shows it as it was, with the pins
  // brought up to date.
  const [bikesSeen, setBikesSeen] = useState(false);
  if (screen === 'bikes' && !bikesSeen) setBikesSeen(true);
  // The map extract the scooters card's and the Bikes tab's maps read, looked up again with each answer from the server
  // (the kiosk may have registered since), and kept while it names the same one, so neither map is drawn again.
  const [bikeTiles, setBikeTiles] = useState<MapTiles | null>(null);
  const [tilesLookedUpFor, setTilesLookedUpFor] = useState<StoredBikes | null>(null);
  if (bikes !== tilesLookedUpFor) {
    setTilesLookedUpFor(bikes);
    const tiles = bikes ? bikeMapTiles() : bikeTiles;
    if (!sameTiles(tiles, bikeTiles)) setBikeTiles(tiles);
  }
  let screenState: AppStatus['screen'] = 'awake';
  if (sleep.asleep) screenState = 'asleep';
  else if (sleep.dimmed) screenState = 'dimmed';
  // What the kiosk is doing: the debug console's status below says it, and the health report sends it
  // (countdown/health.ts), so it says whether something plays and never what.
  const status: AppStatus = {
    spotify_signed_in: isAuthenticated,
    player_ready: soloistReady,
    player_active: isPlayerActive,
    active_device: playbackState?.device?.name || null,
    playing: isPlaying || podcastPlayer.isPlaying,
    // Until the group was read, it goes by the room that leads it.
    sonos_group: followingSonos ? (sonos.name ?? getKioskSonosLeader()) : null,
    screen: screenState,
    problem: error
  };
  useShareStatus(status);
  let playerState = 'Not connected';
  if (soloistReady) playerState = `Ready (${browserDeviceId}), ${isPlayerActive ? 'active' : 'not active'}`;

  // Problems go to the debug console.
  useLogChanges(playerError, 'player');
  useLogChanges(sonos.error, 'sonos');

  // Ctrl+Shift+D opens the debug console too, for a browser with a keyboard.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.ctrlKey && event.shiftKey && event.key.toLowerCase() === 'd') {
        event.preventDefault();
        setIsDebugOpen(open => !open);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // Wakes at each minute's turn rather than every second, so the whole view isn't drawn again in between.
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const waitForNextMinute = () => {
      timer = setTimeout(
        () => {
          setMinute(currentMinute());
          waitForNextMinute();
        },
        60_000 - (Date.now() % 60_000)
      );
    };
    waitForNextMinute();
    return () => clearTimeout(timer);
  }, []);

  const showScreen = (next: TabId) => {
    crossfade(() => {
      if (next === 'settings' && screen !== 'settings') setSettingsSection(undefined);
      setScreen(next);
    });
  };
  const activePerson = peopleOnKiosk().find(person => person.active);
  const openSettingsOn = (section: SettingsSection) => {
    crossfade(() => {
      setSettingsSection(section);
      setScreen('settings');
    });
  };
  const showSettings = () => openSettingsOn('spotify');
  // A kiosk without its Soloist key signs whoever plays in again: Spotify lets them straight through, and the wizard
  // then shows the code that adds the key on the owner's phone.
  const addSoloistKey = () => setPersonTask(activePerson ? { kind: 'sign-in', person: activePerson } : { kind: 'add' });
  // Switching person: the music this tablet plays (itself, or its Sonos) belongs to the person leaving, so it pauses;
  // then the page starts again as the new person. A pause that fails or hangs does not hold the switch up.
  const switchTo = async (spotifyId: string) => {
    if (isPlaying && (followingSonos || isPlayerActive)) {
      const pause = followingSonos ? sonos.togglePlay() : togglePlay();
      await Promise.race([pause.catch(() => false), new Promise(resolve => setTimeout(resolve, 3000))]);
    }
    switchPerson(spotifyId);
    reloadSettings();
  };
  // An episode starting pauses the music this tablet plays; music on another Spotify device plays on.
  const pauseMusic = () => {
    if (!isPlaying || !(followingSonos || isPlayerActive)) return;
    void (followingSonos ? sonos.togglePlay() : togglePlay()).catch(() => false);
  };
  useEffect(() => {
    pauseMusicRef.current = pauseMusic;
  });
  // Left alone a while, the kiosk switches to whoever's phone it hears when the active person's has gone. A switch made
  // while the screen sleeps starts the new page asleep too, so nobody's screen lights up at night.
  useAutoSwitch({
    enabled: onKiosk && isAuthenticated,
    asleep: sleep.asleep,
    dimmed: sleep.dimmed,
    isPlaying: listening,
    isBusy: isMusicOpen || isSheetOpen || isPhoneSetup || kioskUpdate.isUpdating || Boolean(personTask),
    onSwitch: (spotifyId, asleep) => {
      if (asleep) startNextAsleep();
      void switchTo(spotifyId);
    }
  });
  const recoverPlayback = async (action: () => Promise<boolean>) => {
    if (isRefreshingPlayback) return;
    setIsRefreshingPlayback(true);
    try {
      await action();
    } finally {
      setIsRefreshingPlayback(false);
    }
  };
  const problem = playerProblem;
  const needsConnection = !isAuthenticated || problem?.recovery === 'sign-in';
  const restricted = Boolean(playbackState?.device?.is_restricted);
  let notice: PlaybackNoticeState | null = null;
  if (isOffline) notice = { kind: 'offline' };
  else if (!isAuthenticated) notice = { kind: 'signed-out' };
  else if (followingSonos && problem?.recovery !== 'sign-in') {
    // Spotify has let go of the music, so its own problems (no player, a restricted device) are not this screen's.
    if (sonos.error) notice = { kind: 'problem', problem: { message: sonos.error, recovery: 'refresh' } };
  } else if (restricted) notice = { kind: 'restricted' };
  // Without the kiosk's player nothing plays here, so what it lacks (its key, a pick on the phone, a start) comes before
  // anything the Web API says.
  else if (problem?.recovery === 'sign-in' || (!soloistReady && problem && SOLOIST_RECOVERIES.has(problem.recovery))) {
    notice = { kind: 'problem', problem };
  } else if (quotaExceeded) {
    notice = { kind: 'problem', problem: { message: translate('spotify_tab.quota', language), recovery: 'quota' } };
  } else if (waitingForSpotify) {
    notice = {
      kind: 'problem',
      problem: { message: playerError || translate('spotify_tab.wait', language), recovery: 'wait' }
    };
  } else if (problem) {
    const recovery = problem.recovery === 'wait' ? 'refresh' : problem.recovery;
    notice = { kind: 'problem', problem: { ...problem, recovery } };
  } else if (isConnecting) notice = { kind: 'connecting' };
  else if (!currentTrack) notice = { kind: 'idle' };
  // Only trouble needing the user's attention is said, in the player and in the warning list; idle and connecting states
  // are the player's own.
  let playerNotice: PlayerNotice | null = null;
  if (!needsConnection && notice?.kind === 'problem') playerNotice = notice;
  else if (!needsConnection && notice?.kind === 'restricted') playerNotice = { kind: 'restricted' };
  // The controls need the kiosk's player: without it the page follows nothing, and nothing could play here.
  const spotifyControlsEnabled =
    isAuthenticated && !isOffline && soloistReady && !restricted && (!waitingForSpotify || isPlayerActive);
  const controlsEnabled = followingSonos
    ? isAuthenticated && !isOffline && Boolean(sonos.playback)
    : spotifyControlsEnabled;
  const trackKey = currentTrack?.id ?? currentTrack?.uri ?? null;
  // The song's lyrics are looked up as it starts, even with the panel on the queue, so the panel can open on them.
  const lyrics = useLyrics(currentTrack, !needsConnection);
  const panel = useSidePanel(lyrics, shownPlayback?.is_playing === true, trackKey);
  const queue = useSpotifyQueue({
    canPoll: canPollQueue,
    playerQueue,
    isPlayerActive,
    version: queueVersion,
    trackId: currentTrack?.id,
    isPlaying,
    shown: panel.view === 'queue',
    asleep: sleep.asleep,
    onCurrentTrack: describeCurrentTrack
  });
  // Spotify will not move its playback to a Sonos, so on the kiosk the Pi starts the song on the speaker itself
  // (sonos-ts), with Spotify's queue after it and from where the song was. The tablet is paused first, while it is still
  // the player (afterwards Spotify has moved on and a pause fails), and its player lets go. From then on the tablet shows
  // and controls the Sonos group (useSonosPlayer), which SonosKioskList marks as the kiosk's. Picking another Sonos while
  // following one plays the Sonos's song there, from the same point. The Speakers view's Save calls it (useSpeakerSelection).
  const playOnSonos = async (room: string) => {
    const shown = sonos.active ? sonos.playback : playbackState;
    const uri = shown?.item?.uri;
    if (!uri) throw new Error(translate('spotify_tab.sonos_first', language));
    const positionMs = (sonos.active ? sonos.position : spotifyPosition).get();
    if (sonos.active) {
      // The Pi carries over the queue of the Sonos group the music moves from.
      await playOnSonosRoom(room, uri, { positionMs, queueFrom: getKioskSonosLeader() });
      return;
    }
    // The queue as it is now: the kiosk player's, every song of it, or else Spotify's (about 20 songs), as the one on
    // screen may be a few seconds old, or not read at all.
    const upcoming = await queue.readNow();
    if (playbackState?.is_playing && !(await togglePlay())) debugLog('warn', 'sonos', 'Spotify did not pause');
    const next = upcoming.map(track => track.uri).filter((song): song is string => Boolean(song));
    await playOnSonosRoom(room, uri, { next, positionMs });
    await handOff();
  };
  const speakersShown = panel.view === 'speakers';
  const chooseSpeaker = () => panel.show('speakers');
  // The Podcasts player opens the same speaker choice in a sheet of its own.
  const [podcastSpeakersOpen, setPodcastSpeakersOpen] = useState(false);
  const speakers = useSpeakerSelection({
    onKiosk,
    open: (speakersShown || podcastSpeakersOpen) && !needsConnection,
    // The Speakers panel is on the Spotify tab, the podcasts' sheet on Podcasts; neither is seen on a dimmed screen. While
    // the kiosk plays, rooms may play along whichever tab shows, and the volume and label must follow them as they change.
    visible: !sleep.asleep && (kioskPlaying || (!sleep.dimmed && (podcastSpeakersOpen || screen === 'spotify'))),
    browserDeviceId,
    playingDeviceId: playbackState?.device?.id ?? null,
    sonosName: sonos.name,
    transfer: transferPlayback,
    playOnSonos,
    leaveSonos: sonos.leave,
    setTabletVolume: setVolume
  });
  // While Sonos rooms play along with this tablet, its slider moves their volume (useAlongVolume).
  const alongRoom = onKiosk && !followingSonos ? speakers.alongRoom : null;
  const along = useAlongVolume(alongRoom);
  // As Soloist's, an episode plays at full level while Sonos rooms play along, and the slider moves their volume.
  const setPodcastFullLevel = podcastPlayer.setFullLevel;
  useEffect(() => {
    setPodcastFullLevel(alongRoom !== null);
  }, [alongRoom, setPodcastFullLevel]);
  const podcastOutput = {
    speakerLabel: playingOnLabel(speakers.playingOn, language),
    speakersOpen: podcastSpeakersOpen,
    onOpenSpeakers: () => setPodcastSpeakersOpen(true),
    volume: alongRoom === null ? podcastPlayer.volume : along.volume,
    onVolumeChange: (vol: number) => (alongRoom === null ? podcastPlayer.setVolume(vol) : along.setVolume(vol))
  };
  // Until the rooms' volume is known it is left out (null), which greys the slider: the tablet's own, at full, is not it.
  const playerPlayback =
    alongRoom !== null && shownPlayback?.device
      ? { ...shownPlayback, device: { ...shownPlayback.device, volume_percent: along.volume, supports_volume: true } }
      : shownPlayback;
  // The song playing, in a card under the Dashboard's clock: there while it plays, and a while after a pause.
  const songShown = useLingers(isPlaying, PAUSED_SHOWN_MS) && !needsConnection;
  const nowPlaying = nowPlayingCard(shownPlayback, {
    controlsEnabled,
    onPlayPause: followingSonos ? sonos.togglePlay : togglePlay,
    onNext: followingSonos ? sonos.nextTrack : nextTrack
  });

  // The Dashboard's tab bar, which floats on the Spotify and Settings tabs too. Search is the Spotify tab's alone: the
  // Dashboard and Settings bars drop it.
  const tabBar: TabBarProps = {
    active: screen,
    onSelect: showScreen,
    person: activePerson ? { name: activePerson.name, pictureUrl: activePerson.imageUrl || null } : null,
    onSearch: needsConnection ? null : () => setIsMusicOpen(true),
    now: new Date(minute * 60_000),
    clockFormat,
    // Every tab's bar shows the signed-in person's face, so tapping it switches person on every tab.
    onSwitchPerson: isAuthenticated ? spotifyId => void switchTo(spotifyId) : null,
    // Holding the clock opens the debug console, on every tab.
    onClockHold: () => setIsDebugOpen(true),
    hasPodcasts,
    hasLights,
    hasBikes,
    hasMessages,
    unreadMessages: clips.unread
  };

  // A playback problem is listed under the tab bar's warning, and one with a fix is said in the player too, in the
  // speaker's place, as is anything the kiosk's player lacks (a pick on the phone has nothing to tap here, but nothing
  // plays until it is done). Waiting or a used-up quota has nothing to tap, so the speaker stays.
  const playbackProblem =
    playerNotice &&
    describePlayback(playerNotice, (id, args) => translate(id, language, args), {
      onSettings: showSettings,
      onChooseSpeaker: chooseSpeaker,
      onRefresh: followingSonos ? sonos.refresh : () => void recoverPlayback(retryPlayback),
      onReconnect: reconnectPlayer,
      onSoloistKey: addSoloistKey
    });
  useReportProblem('playback', playbackProblem && { ...playbackProblem, busy: isRefreshingPlayback });
  const problemInPlayer =
    playbackProblem &&
    (playbackProblem.action !== undefined ||
      (!soloistReady && playerNotice?.kind === 'problem' && SOLOIST_RECOVERIES.has(playerNotice.problem.recovery))) &&
    playbackProblem;
  // No internet goes under the warning with the rest; only the kiosk has Wi-Fi settings.
  useReportProblem(
    'offline',
    isOffline
      ? {
          title: translate('offline.title', language),
          action: onKiosk
            ? { label: translate('offline.wifi', language), run: () => openSettingsOn('wifi') }
            : undefined
        }
      : null
  );

  return (
    <LanguageContext value={language}>
      <div
        className="tablet-container"
        // Asleep, nothing shows: the page's animations hold still (app-shell.css) and the roll-across texts stop.
        data-asleep={sleep.asleep ? '' : undefined}
        data-colour={themeColour}
        data-dynamic={dynamicVars ? '' : undefined}
        style={dynamicVars as CSSProperties | undefined}
      >
        <SpotifyTab
          tabBar={tabBar}
          asleep={sleep.asleep}
          setup={
            needsConnection
              ? {
                  offline: isOffline,
                  signInError: problem?.recovery === 'sign-in' ? problem.message : null,
                  onDetails: () => setIsDebugOpen(true)
                }
              : null
          }
          playback={shownPlayback}
          playerPlayback={playerPlayback}
          position={shownPosition}
          isPlaying={isPlaying}
          controls={{
            onPlayPause: followingSonos ? sonos.togglePlay : togglePlay,
            onNext: followingSonos ? sonos.nextTrack : nextTrack,
            onPrevious: followingSonos ? sonos.previousTrack : previousTrack,
            onSeek: followingSonos ? sonos.seek : seek,
            onVolumeChange: (vol: number) => {
              if (followingSonos) sonos.setVolume(vol);
              else if (alongRoom === null) void setVolume(vol / 100);
              else along.setVolume(vol);
            },
            onToggleShuffle: toggleShuffle,
            onCycleRepeat: cycleRepeat
          }}
          controlsEnabled={controlsEnabled}
          speakerLabel={playingOnLabel(speakers.playingOn, language)}
          problem={problemInPlayer && <PlayerProblem problem={problemInPlayer} busy={isRefreshingPlayback} />}
          panel={panel}
          lyrics={lyrics}
          queue={{
            // While following a Sonos, its own queue, which waits for nothing from the Web API.
            ...(followingSonos
              ? { tracks: sonos.next, status: 'ready', error: null }
              : { tracks: queue.tracks, status: queue.status, error: queue.error }),
            retryAllowed: !waitingForSpotify,
            onRetry: queue.reload,
            onConnect: showSettings,
            onSearch: () => setIsMusicOpen(true),
            onSkipAhead: followingSonos ? sonos.skipAhead : skipAhead,
            onMove: followingSonos ? sonos.moveSong : undefined
          }}
          speakers={speakers}
          onKiosk={onKiosk}
          browserDeviceId={browserDeviceId}
        />
        {hasPodcasts && (
          <TabShownContext value={screen === 'podcasts'}>
            <section
              className="app-tab-panel on-photo"
              role="tabpanel"
              id={tabPanelId('podcasts')}
              aria-label={translate('tabs.podcasts', language)}
              hidden={screen !== 'podcasts'}
            >
              {screen === 'podcasts' && <TabBackdrop now={tabBar.now} />}
              {screen === 'podcasts' && (
                <div className="floating-bar">
                  <TabBar {...tabBar} onSearch={null} />
                </div>
              )}
              <ErrorBoundary name="podcasts" resetKey={screen}>
                {screen === 'podcasts' && (
                  <PodcastsView podcasts={podcasts} player={podcastPlayer} output={podcastOutput} />
                )}
                {screen === 'podcasts' && podcastSpeakersOpen && (
                  <PodcastSpeakersSheet
                    selection={speakers}
                    onKiosk={onKiosk}
                    browserDeviceId={browserDeviceId}
                    onClose={() => setPodcastSpeakersOpen(false)}
                  />
                )}
              </ErrorBoundary>
            </section>
          </TabShownContext>
        )}
        <TabShownContext value={screen === 'dashboard'}>
          <section
            className="app-tab-panel"
            role="tabpanel"
            id={tabPanelId('dashboard')}
            aria-label={translate('tabs.dashboard', language)}
            hidden={screen !== 'dashboard'}
          >
            {/* Mounted while hidden, so its data keeps updating and it is current when the tab comes back. Its tab bar is
              its own, outside the Dashboard's own boundary round what is under it. */}
            <ErrorBoundary name="dashboard-screen" resetKey={screen}>
              <DashboardScreen
                tabBar={{ ...tabBar, onSearch: null, nowPlaying: songShown ? nowPlaying : null }}
                song={{
                  position: shownPosition,
                  durationMs: currentTrack?.duration_ms || shownPlayback?.duration || 0
                }}
                groupByRoute={ownedConfig?.arrivals.group_by_route ?? false}
                holidayDaysAhead={ownedConfig?.holidays?.days_ahead}
                bikes={bikes}
                bikeTiles={bikeTiles}
                asleep={sleep.asleep}
              />
            </ErrorBoundary>
          </section>
        </TabShownContext>
        {bikes && (
          <TabShownContext value={screen === 'bikes'}>
            <section
              className="app-tab-panel"
              role="tabpanel"
              id={tabPanelId('bikes')}
              aria-label={translate('tabs.bikes', language)}
              hidden={screen !== 'bikes'}
            >
              {screen === 'bikes' && (
                <div className="floating-bar on-map">
                  <TabBar {...tabBar} onSearch={null} />
                </div>
              )}
              <ErrorBoundary name="bikes" resetKey={screen}>
                {bikesSeen && <BikesView tab={bikesTab(bikes, tabBar.now)} tiles={bikeTiles} />}
              </ErrorBoundary>
            </section>
          </TabShownContext>
        )}
        {hasMessages && (
          <TabShownContext value={screen === 'messages'}>
            <section
              className="app-tab-panel on-photo"
              role="tabpanel"
              id={tabPanelId('messages')}
              aria-label={translate('tabs.messages', language)}
              hidden={screen !== 'messages'}
            >
              {screen === 'messages' && <TabBackdrop now={tabBar.now} />}
              {screen === 'messages' && (
                <div className="floating-bar">
                  <TabBar {...tabBar} onSearch={null} />
                </div>
              )}
              <ErrorBoundary name="messages" resetKey={screen}>
                {screen === 'messages' && (
                  <MessagesView
                    inbox={clips}
                    hasCamera={clipCamera}
                    now={minute * 60_000}
                    onBusy={setIsClipBusy}
                    onSound={() => {
                      pauseMusicRef.current();
                      pausePodcast();
                    }}
                  />
                )}
              </ErrorBoundary>
            </section>
          </TabShownContext>
        )}
        {hasLights && (
          <TabShownContext value={screen === 'lights'}>
            <section
              className="app-tab-panel on-photo"
              role="tabpanel"
              id={tabPanelId('lights')}
              aria-label={translate('tabs.lights', language)}
              hidden={screen !== 'lights'}
            >
              {screen === 'lights' && <TabBackdrop now={tabBar.now} />}
              {screen === 'lights' && (
                <div className="floating-bar">
                  <TabBar {...tabBar} onSearch={null} />
                </div>
              )}
              <ErrorBoundary name="lights" resetKey={screen}>
                {screen === 'lights' && <LightsView {...lights} />}
              </ErrorBoundary>
            </section>
          </TabShownContext>
        )}
        <TabShownContext value={screen === 'settings'}>
          <section
            className="app-tab-panel on-photo"
            role="tabpanel"
            id={tabPanelId('settings')}
            aria-label={translate('tabs.settings', language)}
            hidden={screen !== 'settings'}
          >
            {screen === 'settings' && <TabBackdrop now={tabBar.now} />}
            {screen === 'settings' && (
              <div className="floating-bar">
                <TabBar {...tabBar} onSearch={null} />
              </div>
            )}
            <ErrorBoundary name="settings" resetKey={screen}>
              {screen === 'settings' && (
                <SettingsPanel
                  initialSection={settingsSection}
                  signInError={playerProblem?.recovery === 'sign-in' ? playerProblem.message : null}
                  screenSleep={screenSleepMinutes}
                  onScreenSleepChange={changeScreenSleep}
                  brightness={hasBacklight ? brightness : undefined}
                  onBrightnessChange={changeBrightness}
                  quietHours={quietHours}
                  onQuietHoursChange={changeQuietHours}
                  themeColour={themeColour}
                  onThemeColourChange={changeThemeColour}
                  dynamicColour={dynamicColour}
                  onDynamicColourChange={changeDynamicColour}
                  kioskUpdate={kioskUpdate}
                  saveStatus={deviceConfig.status}
                  onShow={deviceConfig.reload}
                  deviceConfig={ownedConfig ?? undefined}
                  onDeviceConfigSave={deviceConfig.save}
                  onDeviceConfigReload={deviceConfig.reload}
                  onOpenDebug={() => setIsDebugOpen(true)}
                  onPhoneSetup={setIsPhoneSetup}
                />
              )}
            </ErrorBoundary>
          </section>
        </TabShownContext>

        {/* The sheets fail on their own too, in a dialog whose Close puts the sheet away; another tab drawn tries them again. */}
        <ErrorBoundary name="music" resetKey={screen} onDismiss={() => setIsMusicOpen(false)}>
          <MusicPicker
            isOpen={isMusicOpen && !needsConnection}
            onClose={() => setIsMusicOpen(false)}
            onPlay={playMusic}
            disabled={!controlsEnabled}
          />
        </ErrorBoundary>

        <ErrorBoundary name="debug" resetKey={screen} onDismiss={() => setIsDebugOpen(false)}>
          <DebugConsole
            isOpen={isDebugOpen}
            onClose={() => setIsDebugOpen(false)}
            status={{
              system: [
                ['Connection', isOffline ? 'Offline' : 'Online', isOffline],
                ['Running on', onKiosk ? 'Kiosk' : 'Browser'],
                ['Screen', onKiosk ? `${SCREEN_STATES[status.screen]}, wake lock ${sleep.wakeLock}` : 'Not managed']
              ],
              playback: [
                ['Current problem', status.problem ?? 'None', status.problem !== null],
                ['Signed in', status.spotify_signed_in ? 'Yes' : 'No', !status.spotify_signed_in],
                [
                  'Now playing',
                  currentTrack ? (currentTrack.name ?? currentTrack.title ?? currentTrack.id ?? '?') : 'Nothing'
                ],
                ['Playing on', speakers.playingLabel ?? playbackState?.device?.name ?? 'Nothing'],
                ['Active device', status.active_device ?? 'None'],
                ['Kiosk player', playerState, onKiosk && !status.player_ready],
                ['Sonos', status.sonos_group === null ? 'Not following' : `Following ${status.sonos_group}`]
              ]
            }}
          />
        </ErrorBoundary>

        {personTask && (
          <ErrorBoundary name="person" resetKey={screen} onDismiss={() => setPersonTask(null)}>
            <PersonWizard task={personTask} onClose={() => setPersonTask(null)} onDone={reloadSettings} />
          </ErrorBoundary>
        )}

        {/* The restart into an update installed in the background (the nightly one, or one started in Settings): it counts
          down over whatever shows, the sleep screen too, so the night's update starts with no one there. */}
        {kioskUpdate.countdown && (
          <ErrorBoundary name="update" resetKey={screen} onDismiss={kioskUpdate.notNow}>
            <RestartCountdown onRestart={kioskUpdate.restartNow} onNotNow={kioskUpdate.notNow} />
          </ErrorBoundary>
        )}

        {/* Dimmed but bright enough to see, a tap goes through to the page: only a panel without a backlight shows a
          layer, half black, and it takes no taps. Darker, or asleep, the sleep screen catches the tap that wakes it. */}
        <SleepLayers
          asleep={sleep.asleep}
          dimmed={sleep.dimmed}
          backlit={hasBacklight}
          dimTapThrough={dimTapThrough}
          onWake={sleep.wake}
        />
      </div>
    </LanguageContext>
  );
}
