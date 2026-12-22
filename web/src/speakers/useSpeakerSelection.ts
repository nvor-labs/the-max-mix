import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import {
  getChosenSpeakers,
  listAudioOutputs,
  routeAudio,
  setChosenSpeakers,
  setSpeakerVolume,
  watchAudioOutputs
} from '../audio/airplay';
import type { AudioOutput } from '../audio/airplay';
import { SAFE_START_VOLUME } from '../audio/safeVolume';
import { DEFAULT_LANGUAGE } from '../i18n/language';
import type { Language } from '../i18n/language';
import { translate } from '../i18n/translate';
import {
  controlSonos,
  findSonosOnPi,
  getKioskSonosLeader,
  getSonosNow,
  getStreamingRooms,
  joinSonosGroup,
  leaveSonosGroup,
  setKioskSonosLeader,
  setSonosVolume,
  streamToSonos,
  subscribeKioskSonosLeader,
  TABLET_SINK,
  watchSonosOnPi
} from '../sonos/kiosk';
import type { PiSonosGroup } from '../sonos/kiosk';
import { getDevices } from '../spotify/api';
import { getSpotifyRetryDelay, recordSpotifyRetryAfter, screenMessage, SpotifyApiError } from '../spotify/http';
import { getKnownSpeakers } from '../spotify/knownDevices';
import type { SpotifyDevice } from '../types';
import { debugLog } from '../utils/debugLog';
import { errorMessage } from '../utils/errorMessage';
import { sameChoice, sonosChoice, tabletChoice, toggleChoice } from './selection';
import type { SpeakerChoice, SpeakerKey } from './selection';

/** After Save, where the music plays is read again this often, at most CONFIRM_READS times, until it shows the change. */
const CONFIRM_MS = 1000;
const CONFIRM_READS = 8;
/**
 * While the view shows, Spotify's device list is read again this often: Spotify drops a phone whose Spotify app sleeps
 * and lists it again once it wakes, and nothing else says so.
 */
export const DEVICES_POLL_MS = 10_000;
/** It stops after this long in view; reopening the view, or the screen waking, starts it again. */
export const DEVICES_POLL_FOR_MS = 60_000;

/** A Spotify Connect device to list: `remembered` when Spotify left it out but the app has seen it playing. */
interface ConnectDevice extends SpotifyDevice {
  remembered: boolean;
}

const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

/** The rooms in the group the room leads (or is in), as the Pi last found them; just the room before that. */
function groupRooms(leader: string, groups: readonly PiSonosGroup[] | null): string[] {
  const group = groups?.find(entry => entry.rooms.some(room => room.name === leader));
  return group?.rooms.map(room => room.name) ?? [leader];
}

/** Turns the room's group down to SAFE_START_VOLUME, unless it says it is no louder, before music starts on it. */
async function turnDownSonos(room: string): Promise<void> {
  const { volume } = await getSonosNow(room).catch(() => ({ volume: null }));
  if (volume === null || volume > SAFE_START_VOLUME) await setSonosVolume(room, SAFE_START_VOLUME);
}

/** Starts the rooms in order from a group that is not the kiosk's: the first one plays, the others join it. */
async function startSonos(rooms: readonly string[], playOnSonos: (room: string) => Promise<void>): Promise<void> {
  const [first, ...rest] = rooms;
  if (!first) return;
  await turnDownSonos(first);
  await playOnSonos(first);
  setKioskSonosLeader(first);
  for (const room of rest) {
    // eslint-disable-next-line no-await-in-loop
    await turnDownSonos(room);
    // eslint-disable-next-line no-await-in-loop
    await joinSonosGroup(room, first);
  }
}

/** Adds and takes out rooms of the kiosk's playing group. Rooms join before any leave, so the music never stops. */
async function regroupSonos(leader: string, current: readonly string[], rooms: readonly string[]): Promise<void> {
  const joining = rooms.filter(name => !current.includes(name));
  const leaving = current.filter(name => !rooms.includes(name));
  for (const room of joining) {
    // eslint-disable-next-line no-await-in-loop
    await turnDownSonos(room);
    // eslint-disable-next-line no-await-in-loop
    await joinSonosGroup(room, leader);
  }
  for (const room of leaving) {
    // eslint-disable-next-line no-await-in-loop
    await leaveSonosGroup(room);
  }
  if (!rooms.includes(leader)) setKioskSonosLeader(rooms[0] ?? null);
}

/**
 * Has the rooms play along with this tablet: the first one plays its stream (out of any group of rooms not chosen) and
 * the others join it; or, while some already do (`playing`, the leading room first), adds and takes out rooms, adding
 * first, so the music never stops; or, with no rooms left, pauses them, which lets the stream go.
 */
async function streamTo(rooms: readonly string[], playing: readonly string[], groups: readonly PiSonosGroup[] | null) {
  const [leader] = playing;
  if (leader === undefined) {
    const [first, ...rest] = rooms;
    if (first === undefined) return;
    if (groupRooms(first, groups).some(room => !rooms.includes(room))) await leaveSonosGroup(first);
    await turnDownSonos(first);
    await streamToSonos(first);
    for (const room of rest) {
      // eslint-disable-next-line no-await-in-loop
      await turnDownSonos(room);
      // eslint-disable-next-line no-await-in-loop
      await joinSonosGroup(room, first);
    }
    return;
  }
  if (rooms.length === 0) {
    await controlSonos(leader, 'pause');
    return;
  }
  const joining = rooms.filter(room => !playing.includes(room));
  const leaving = playing.filter(room => !rooms.includes(room));
  // With its leading room taken out, Sonos hands the group to another room, which keeps fetching the stream.
  const to = rooms.includes(leader) ? leader : (playing.find(room => rooms.includes(room)) ?? leader);
  for (const room of joining) {
    // eslint-disable-next-line no-await-in-loop
    await turnDownSonos(room);
    // eslint-disable-next-line no-await-in-loop
    await joinSonosGroup(room, to);
  }
  for (const room of leaving) {
    // eslint-disable-next-line no-await-in-loop
    await leaveSonosGroup(room);
  }
}

/** What plays: a speaker or Sonos group by name, this tablet itself, or this many of its speakers. */
export type PlayingOn = { name: string } | { tablet: true } | { speakers: number };

/** What the page tells the selection, and the actions it already has for each kind of speaker. */
export interface SpeakerSelectionOptions {
  /** The kiosk, whose Pi lists the speaker outputs and Sonos rooms. */
  onKiosk: boolean;
  /** The Speakers view is showing: its lists are read when it opens and kept fresh while it shows. */
  open: boolean;
  /**
   * Someone can see the open view (the screen is awake and shows it). It stays open through screen sleep and on the
   * Dashboard, and Spotify's devices are read again, and the Pi's word of Sonos changes heard, only while it is seen.
   * True when left out.
   */
  visible?: boolean;
  browserDeviceId: string | null;
  /** The Spotify Connect device that plays now, as Spotify says. */
  playingDeviceId: string | null;
  /** The playing Sonos group's name, for the label. */
  sonosName: string | null;
  /** Moves Spotify's playback to a Connect device or to this tablet. */
  transfer: (deviceId: string) => Promise<unknown>;
  /** Starts the song on screen on a Sonos room, through the Pi. */
  playOnSonos: (room: string) => Promise<void>;
  /** Pauses the kiosk's Sonos group and lets it go. */
  leaveSonos: () => Promise<void>;
  /**
   * Sets this tablet's own Spotify volume, 0 to 1. Rooms that play along take its sound after that volume, so it goes
   * to full when they start; their own volume, turned down first, is what the slider then moves. Once they are gone it
   * comes down to SAFE_START_VOLUME, before the sound goes to anything else.
   */
  setTabletVolume?: (volume: number) => Promise<unknown>;
  /**
   * The tablet's language, for the errors it says. The page passes it, as it is called above the page's own
   * LanguageContext; English when left out.
   */
  language?: Language;
}

/**
 * The Speakers view's state: the speakers to list, where the music plays now (`confirmed`, from Spotify and the Pi only),
 * the draft the selectors change, Cancel, which drops it, and Save, which carries the draft out and waits until Spotify or the Pi shows it.
 */
export function useSpeakerSelection({
  onKiosk,
  open,
  visible = true,
  browserDeviceId,
  playingDeviceId,
  sonosName,
  transfer,
  playOnSonos,
  leaveSonos,
  setTabletVolume,
  language = DEFAULT_LANGUAGE
}: SpeakerSelectionOptions) {
  const [devices, setDevices] = useState<SpotifyDevice[] | null>(null);
  const [groups, setGroups] = useState<PiSonosGroup[] | null>(null);
  // The rooms that play this tablet's sound, as the Pi last said, each group's leading room first.
  const [streaming, setStreaming] = useState<string[]>([]);
  // The room just told to play this tablet's sound, until the Pi says it does: the slider is the rooms' from the start.
  const [startingRoom, setStartingRoom] = useState<string | null>(null);
  // This tablet's own volume went to full for rooms playing along, and has not come down since.
  const isFullRef = useRef(false);
  const [outputs, setOutputs] = useState<AudioOutput[] | null>(null);
  const [legacy, setLegacy] = useState(false);
  const [draft, setDraft] = useState<SpeakerChoice | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const refreshingRef = useRef(false);
  const leader = useSyncExternalStore(subscribeKioskSonosLeader, getKioskSonosLeader);

  const readDevices = useCallback(async () => {
    try {
      const { devices: list } = await getDevices();
      setDevices(list);
    } catch (caught) {
      if (caught instanceof SpotifyApiError) recordSpotifyRetryAfter(caught);
      debugLog('warn', 'speakers', `Reading Spotify's devices failed: ${errorMessage(caught)}`);
    }
  }, []);
  const readGroups = useCallback(async () => {
    try {
      // Without an answer about the stream, the rooms that played along are taken to go on.
      const [{ groups: list }, rooms] = await Promise.all([findSonosOnPi(), getStreamingRooms().catch(() => null)]);
      setGroups(list);
      setStreaming(current => (rooms === null || current.join('\n') === rooms.join('\n') ? current : rooms));
    } catch (caught) {
      debugLog('warn', 'sonos', `Finding the Sonos rooms failed: ${errorMessage(caught)}`);
    }
  }, []);
  const readOutputs = useCallback(async () => {
    try {
      const answer = await listAudioOutputs();
      setOutputs(answer.outputs);
      setLegacy(answer.legacy);
    } catch (caught) {
      debugLog('warn', 'speakers', `Reading the speaker outputs failed: ${errorMessage(caught)}`);
    }
  }, []);

  /** Reads every list again (Spotify's devices, and on the kiosk the Sonos rooms and outputs); one read at a time. */
  const refresh = useCallback(async () => {
    if (refreshingRef.current) return;
    refreshingRef.current = true;
    setRefreshing(true);
    try {
      await Promise.all(onKiosk ? [readDevices(), readGroups(), readOutputs()] : [readDevices()]);
    } finally {
      refreshingRef.current = false;
      setRefreshing(false);
    }
  }, [onKiosk, readDevices, readGroups, readOutputs]);

  // Everything is read again each time the view opens.
  useEffect(() => {
    if (open) void refresh();
  }, [open, refresh]);
  // While the view shows, Spotify's devices are read again now and then, so a phone that just woke turns up untapped;
  // not while Spotify has asked the app to wait.
  // Only while someone can see it (the panel stays open through screen sleep and the Dashboard), and for a minute.
  useEffect(() => {
    if (!open || !visible) return;
    const until = Date.now() + DEVICES_POLL_FOR_MS;
    const timer = setInterval(() => {
      if (Date.now() > until) {
        clearInterval(timer);
        return;
      }
      if (getSpotifyRetryDelay() > 0 || refreshingRef.current || document.visibilityState === 'hidden') return;
      void readDevices();
    }, DEVICES_POLL_MS);
    return () => clearInterval(timer);
  }, [open, visible, readDevices]);
  // The outputs are kept fresh on the kiosk, since the label under the artwork says which of them play.
  useEffect(() => {
    if (!onKiosk) return;
    void readOutputs();
    return watchAudioOutputs(() => void readOutputs());
  }, [onKiosk, readOutputs]);
  // On the kiosk the rooms are read once at the start (the view, when it opens, reads them anyway), since rooms may still
  // play along with this tablet from before.
  const [openAtStart] = useState(open);
  useEffect(() => {
    if (onKiosk && !openAtStart) void readGroups();
  }, [onKiosk, openAtStart, readGroups]);
  // While the view shows, or rooms play along with this tablet (its slider moves them), rooms joining or leaving and the
  // stream starting or stopping (here or in the Sonos app) are read again as the Pi reports them: only while someone can
  // see it, and read again at once when they can again.
  const isAlong = streaming.length > 0;
  useEffect(() => {
    if (isAlong) isFullRef.current = true;
  }, [isAlong]);
  const missedRef = useRef(false);
  useEffect(() => {
    if (!onKiosk || (!open && !isAlong)) return;
    if (!visible) {
      missedRef.current = true;
      return;
    }
    if (missedRef.current) {
      missedRef.current = false;
      void readGroups();
    }
    return watchSonosOnPi(() => void readGroups());
  }, [onKiosk, open, isAlong, visible, readGroups]);

  // Where the music plays now: a Sonos group the kiosk started, else this tablet with the outputs the Pi says it sends
  // the sound to (or, from an older Pi, the ones this page last chose), else the Connect device Spotify names.
  // A Sonos room is played through Sonos itself, which streams from Spotify; its AirPlay sink is left out, since Sonos
  // takes the Pi's AirPlay and plays nothing.
  const sonosNames = new Set((groups ?? []).flatMap(group => group.rooms.map(room => room.name.toLowerCase())));
  const shownOutputs = (outputs ?? []).filter(
    output => output.kind !== 'airplay' || !sonosNames.has(output.name.toLowerCase())
  );
  let confirmed: SpeakerChoice | null = null;
  if (leader) confirmed = sonosChoice(groupRooms(leader, groups));
  else if (browserDeviceId && playingDeviceId === browserDeviceId) {
    let linked: string[] = [];
    if (onKiosk) {
      linked = legacy || !outputs ? getChosenSpeakers() : shownOutputs.filter(output => output.linked).map(o => o.id);
    }
    confirmed = tabletChoice(linked, onKiosk ? streaming : []);
  } else if (playingDeviceId) confirmed = { family: 'connect', id: playingDeviceId };
  const confirmedRef = useRef(confirmed);
  useEffect(() => {
    confirmedRef.current = confirmed;
  });

  const shown = draft ?? confirmed;
  const dirty = draft !== null && !sameChoice(draft, confirmed);
  const toggle = (key: SpeakerKey) => {
    setError(null);
    const next = toggleChoice(shown, key);
    setDraft(sameChoice(next, confirmed) ? null : next);
  };

  /** Drops the draft, back to where the music plays now. */
  const cancel = () => {
    if (saving) return;
    setDraft(null);
    setError(null);
  };

  /** Brings this tablet's own volume down from the full that rooms playing along had it at; nothing otherwise. */
  const endFullVolume = async () => {
    if (!isFullRef.current) return;
    isFullRef.current = false;
    await setTabletVolume?.(SAFE_START_VOLUME / 100);
  };

  /** Does what moving from `from` to `to` takes, without waiting for it to show. */
  const carryOut = async (from: SpeakerChoice | null, to: SpeakerChoice) => {
    const alongBefore = from?.family === 'tablet' ? from.rooms : [];
    // The tablet's outputs are handed back to the Pi's own output as soon as the music goes anywhere else.
    const outputsBefore = () => (from?.family === 'tablet' ? from.outputs.length : getChosenSpeakers().length);
    const routed = onKiosk && (alongBefore.length > 0 || outputsBefore() > 0);
    const isAlongAfter = to.family === 'tablet' && to.rooms.length > 0;
    // First, while this tablet is still the player: no speaker gets its sound at full, now or the next time it plays.
    if (!isAlongAfter && from?.family === 'tablet') await endFullVolume();
    if (routed && to.family !== 'tablet') {
      routeAudio([], legacy);
      setChosenSpeakers([]);
    }
    if (to.family === 'sonos') {
      if (to.rooms.length === 0) await leaveSonos();
      else if (leader && from?.family === 'sonos') await regroupSonos(leader, from.rooms, to.rooms);
      else await startSonos(to.rooms, playOnSonos);
      return;
    }
    if (from?.family === 'sonos') await leaveSonos();
    if (to.family === 'connect') {
      if (alongBefore.length > 0) await streamTo([], streaming, groups);
      await transfer(to.id);
      return;
    }
    if (browserDeviceId && from?.family !== 'tablet') await transfer(browserDeviceId);
    if (!isAlongAfter) await endFullVolume();
    const before = from?.family === 'tablet' ? from.outputs : [];
    // A speaker that joins is turned down first, so one left loud does not blast.
    const known = outputs ?? [];
    for (const output of known) {
      const joins = to.outputs.includes(output.id) && !before.includes(output.id);
      if (joins && output.volume !== null && output.volume > SAFE_START_VOLUME) {
        setSpeakerVolume(output, SAFE_START_VOLUME);
      }
    }
    routeAudio(to.rooms.length > 0 ? [...to.outputs, TABLET_SINK] : to.outputs, legacy);
    setChosenSpeakers(to.outputs);
    const playing = alongBefore.length > 0 ? streaming : [];
    if (to.rooms.length > 0 || playing.length > 0) await streamTo(to.rooms, playing, groups);
    if (isAlongAfter && alongBefore.length === 0) {
      setStartingRoom(to.rooms[0] ?? null);
      isFullRef.current = true;
      await setTabletVolume?.(1);
    }
  };

  /** Reads again what shows the change, until it does; whether it did. */
  const confirm = async (target: SpeakerChoice): Promise<boolean> => {
    for (let read = 0; read < CONFIRM_READS; read += 1) {
      if (sameChoice(confirmedRef.current, target)) return true;
      if (target.family === 'sonos' || (onKiosk && target.family === 'tablet')) void readGroups();
      if (onKiosk && target.family === 'tablet') void readOutputs();
      // eslint-disable-next-line no-await-in-loop
      await wait(CONFIRM_MS);
    }
    return sameChoice(confirmedRef.current, target);
  };

  /** Carries out the draft. Answers whether it was saved: false when nothing was, or the speakers refused it. */
  const save = async (): Promise<boolean> => {
    if (!draft || saving) return false;
    const target = draft;
    setSaving(true);
    setError(null);
    try {
      await carryOut(confirmedRef.current, target);
      // Taking every Sonos room out stops the music there; nothing else is left to show it.
      const stopped = target.family === 'sonos' && target.rooms.length === 0;
      if (!stopped && !(await confirm(target))) throw new Error(translate('speakers.not_confirmed', language));
      setDraft(null);
      return true;
    } catch (caught) {
      if (caught instanceof SpotifyApiError) recordSpotifyRetryAfter(caught);
      setError(screenMessage(caught));
      return false;
    } finally {
      setSaving(false);
      setStartingRoom(null);
      void readDevices();
    }
  };

  // Spotify's list leaves out some speakers (Sonos among them), even while they play; the ones seen playing are added.
  // A Connect device named like a Sonos room is that speaker, listed once, as the room.
  const listed = devices ?? [];
  const names = new Set(listed.flatMap(device => [device.id, device.name.toLowerCase()]));
  const remembered = getKnownSpeakers().filter(
    device => !names.has(device.id) && !names.has(device.name.toLowerCase())
  );
  const sonosRooms = (groups ?? [])
    .flatMap(group => group.rooms.map(room => room.name))
    .toSorted((a, b) => a.localeCompare(b));
  const roomNames = new Set(sonosRooms.map(name => name.toLowerCase()));
  const connectDevices: ConnectDevice[] = [
    ...listed.map(device => ({ ...device, remembered: false })),
    ...remembered.map(device => ({ ...device, remembered: true }))
  ].filter(device => device.id !== browserDeviceId && !roomNames.has(device.name.toLowerCase()));

  const along = confirmed?.family === 'tablet' ? confirmed.rooms : [];
  let playingOn: PlayingOn | undefined;
  if (leader) playingOn = { name: sonosName ?? 'Sonos' };
  else if (confirmed?.family === 'tablet' && confirmed.rooms.length > 0) {
    const [room] = confirmed.rooms;
    playingOn =
      room !== undefined && confirmed.rooms.length === 1 ? { name: room } : { speakers: confirmed.rooms.length };
  } else if (confirmed?.family === 'tablet') {
    const [only] = confirmed.outputs;
    if (confirmed.outputs.length === 0) playingOn = { tablet: true };
    else if (only !== undefined && confirmed.outputs.length === 1) {
      playingOn = { name: outputs?.find(output => output.id === only)?.name ?? only };
    } else playingOn = { speakers: confirmed.outputs.length };
  }
  let playingLabel: string | undefined;
  if (playingOn && 'name' in playingOn) playingLabel = playingOn.name;
  else if (playingOn && 'tablet' in playingOn) playingLabel = 'This tablet';
  else if (playingOn) playingLabel = `${playingOn.speakers} speakers`;

  return {
    connectDevices,
    sonosRooms,
    outputs: shownOutputs,
    confirmed,
    shown,
    dirty,
    saving,
    error,
    toggle,
    save,
    cancel,
    refresh,
    /** A refresh is reading the lists. */
    refreshing,
    /** This tablet plays, so its outputs (AirPlay, Bluetooth) can be chosen. */
    tabletPlaying: confirmed?.family === 'tablet',
    /** The room leading the Sonos rooms that play along with this tablet, whose group volume the slider moves; or null. */
    alongRoom: streaming.find(room => along.includes(room)) ?? startingRoom,
    /** What plays, in English for the debug console. */
    playingLabel,
    /** What plays, for the player to name in the tablet's language. */
    playingOn,
    readOutputs
  };
}

export type SpeakerSelection = ReturnType<typeof useSpeakerSelection>;
