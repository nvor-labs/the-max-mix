// cspell:ignore Nane
// Sonos through the @svrooij/sonos library (https://sonos-ts.svrooij.io), the way sonos.ts talks to the speakers. It
// finds a speaker on the home network (SSDP) once, then asks that speaker for the household's groups each time, searching
// again only when it stops answering. Commands go to the coordinator of the group a room is in. The speakers' events
// (sonos-events.ts) come in through sonos-listener.ts on SONOS_LISTENER_PORT, which hands them to the library.
import { MetaDataHelper, ServiceEvents, SonosDevice, SonosDeviceDiscovery, SonosEventListener } from '@svrooij/sonos';
import { KIOSK_NAME } from './kiosk-name.ts';
import { canSearchNetwork } from './multicast.ts';
import type { SonosEventSource, SonosService, SonosSpeaker } from './sonos-events.ts';
import { DEFAULT_LISTENER_PORT, SonosEventServer } from './sonos-listener.ts';
import { fetchArt, formatTime, NOW_NEXT, parseTime, SonosError, spotifyTrackUri } from './sonos-shared.ts';
import type { SonosGroup, SonosOperations, SonosQueuedSong } from './sonos-shared.ts';

const DISCOVERY_SECONDS = 5;
/** After a search for followed speakers' new addresses, failed subscriptions start no other for this long. */
const SEARCH_COOLDOWN_MS = 5000;

type ZoneGroups = Awaited<ReturnType<SonosDevice['GetZoneGroupState']>>;
type ZoneGroup = ZoneGroups[number];
type ZoneMember = ZoneGroup['coordinator'];

/** The speaker last found answering, so the next call need not search the network again. */
const known: { speaker: { host: string; port: number } | null } = { speaker: null };

/** Forgets the speaker found and the last search for new addresses (for tests). */
export function forgetSpeaker(): void {
  known.speaker = null;
  searching.until = 0;
}

/** The household's groups, read from the speaker found before or, when that one does not answer, a newly found one. */
async function readZoneGroups(): Promise<ZoneGroups> {
  if (known.speaker) {
    try {
      return await new SonosDevice(known.speaker.host, known.speaker.port).GetZoneGroupState();
    } catch {
      known.speaker = null;
    }
  }
  // Without a network the library's search would throw where nothing catches it, and end the service.
  if (!(await canSearchNetwork())) throw new SonosError('The Pi is not on the home network.');
  const found = await new SonosDeviceDiscovery().SearchOne(DISCOVERY_SECONDS);
  const groups = await new SonosDevice(found.host, found.port).GetZoneGroupState();
  known.speaker = { host: found.host, port: found.port };
  return groups;
}

/**
 * The household's groups. Each read also moves the events of a speaker followed at an address it no longer has to the
 * one it has now, so a speaker the router gave another address (DHCP) is not followed at the old one for good.
 */
async function zoneGroups(): Promise<ZoneGroups> {
  const groups = await readZoneGroups();
  for (const group of groups) for (const member of group.members) followAtNewAddress(member);
  return groups;
}

/** The group's id and its visible rooms (not e.g. surrounds), the leading room first. */
const roomsOf = (group: ZoneGroup): SonosGroup => ({
  id: group.groupId,
  rooms: [group.coordinator, ...group.members.filter(member => member.uuid !== group.coordinator.uuid)]
    .filter(member => !member.Invisible)
    .map(member => ({ id: member.uuid, name: member.name }))
});

const deviceOf = ({ host, port, uuid, name }: SonosSpeaker) => new SonosDevice(host, port, uuid, name);

/** The group a room is in (by its name, ignoring case), and the room itself. */
async function groupOf(room: string): Promise<{ group: ZoneGroup; member: ZoneMember }> {
  const wanted = room.toLowerCase();
  const groups = await zoneGroups();
  for (const group of groups) {
    const member = group.members.find(entry => entry.name.toLowerCase() === wanted);
    if (member) return { group, member };
  }
  throw new Error(`no room called ${room} on this network.`);
}

/** The group that plays the room: its coordinator, as a device to send commands to. */
async function coordinatorFor(room: string): Promise<SonosDevice> {
  return deviceOf((await groupOf(room)).group.coordinator);
}

/** Sonos takes at most this many songs in one AddMultipleURIsToQueue. */
const URIS_PER_CALL = 16;

const XML_ENTITIES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' };
const encodeXml = (text: string) => text.replaceAll(/[&<>"']/g, character => XML_ENTITIES[character] ?? character);

/**
 * Sonos's own URI for a Spotify song and its metadata, each encoded for the request: AddMultipleURIsToQueue takes them as
 * plain text, which the library does not encode (it does for AddUriToQueue). The URI is encoded the way the library
 * encodes a single one.
 */
function sonosSong(uri: string): { uri: string; metadata: string } {
  const guessed = MetaDataHelper.GuessMetaDataAndTrackUri(uri);
  const metadata =
    typeof guessed.metadata === 'string' ? guessed.metadata : MetaDataHelper.TrackToMetaData(guessed.metadata);
  const scheme = guessed.trackUri.indexOf(':') + 1;
  return {
    uri: guessed.trackUri.slice(0, scheme) + encodeXml(guessed.trackUri.slice(scheme)).replaceAll(':', '%3a'),
    metadata: encodeXml(metadata)
  };
}

/** Queues the songs after Sonos's queue position `from`, in order, a batch at a time. */
async function queueAfter(device: SonosDevice, from: number, uris: readonly string[]): Promise<void> {
  const batch = uris.slice(0, URIS_PER_CALL);
  if (batch.length === 0) return;
  const songs = batch.map(uri => sonosSong(uri));
  const added = await device.AVTransportService.AddMultipleURIsToQueue({
    InstanceID: 0,
    UpdateID: 0,
    NumberOfURIs: songs.length,
    EnqueuedURIs: songs.map(song => song.uri).join(' '),
    EnqueuedURIsMetaData: songs.map(song => song.metadata).join(' '),
    ContainerURI: '',
    ContainerMetaData: '',
    DesiredFirstTrackNumberEnqueued: from,
    EnqueueAsNext: false
  });
  await queueAfter(device, added.FirstTrackNumberEnqueued + added.NumTracksAdded, uris.slice(URIS_PER_CALL));
}

/**
 * Plays a Spotify item: replaces the group's Sonos queue with it and the songs that come next on Spotify after it, makes
 * the queue what the group plays, goes to the added song and the point in it the tablet was at, and plays. The queue is
 * emptied first, as Spotify's own "play" does, so the Sonos queue is the tablet's and not the songs played before.
 */
async function play(room: string, uri: string, next: readonly string[], positionMs: number): Promise<void> {
  const device = await coordinatorFor(room);
  await device.AVTransportService.RemoveAllTracksFromQueue({ InstanceID: 0 });
  const added = await device.AddUriToQueue(uri, 0, false);
  try {
    await queueAfter(device, added.FirstTrackNumberEnqueued + added.NumTracksAdded, next);
  } catch (error) {
    // The song itself is queued: play it even when the songs after it could not be.
    console.warn(`sonos: queueing the next songs failed: ${error instanceof Error ? error.message : String(error)}`);
  }
  await device.SwitchToQueue();
  await device.SeekTrack(added.FirstTrackNumberEnqueued);
  if (positionMs > 0) await device.SeekPosition(formatTime(positionMs));
  await device.Play();
}

/** The songs in the group's queue after track `track` (Sonos counts the tracks from 1, the queue from 0). */
async function queuedAfter(device: SonosDevice, track: number, limit: number) {
  const queue = await device.ContentDirectoryService.BrowseParsed({
    ObjectID: 'Q:0',
    BrowseFlag: 'BrowseDirectChildren',
    Filter: '*',
    StartingIndex: track,
    RequestedCount: limit,
    SortCriteria: ''
  });
  return Array.isArray(queue.Result) ? queue.Result : [];
}

/** The Spotify songs in the group's queue after the one it plays. */
async function upNext(room: string, limit: number): Promise<string[]> {
  const device = await coordinatorFor(room);
  const position = await device.AVTransportService.GetPositionInfo();
  const songs = await queuedAfter(device, position.Track, limit);
  return songs.flatMap(song => spotifyTrackUri(song.TrackUri) ?? []);
}

/** The songs the group plays next: its queue after the current song, when the queue is what it plays. */
async function playsNext(device: SonosDevice, track: number): Promise<SonosQueuedSong[]> {
  try {
    const media = await device.AVTransportService.GetMediaInfo();
    if (!media.CurrentURI.startsWith('x-rincon-queue:')) return [];
    const songs = await queuedAfter(device, track, NOW_NEXT);
    return songs
      .filter((song): song is typeof song & { Title: string } => Boolean(song.Title))
      .map(song => {
        const uri = spotifyTrackUri(song.TrackUri);
        return { name: song.Title, ...(song.Artist && { artist: song.Artist }), ...(uri && { uri }) };
      });
  } catch {
    return [];
  }
}

/**
 * Moves the song at place `from` among those queued after the current one to place `to`, if it is still the song called
 * `name` (the queue may have moved on since the app read it). Sonos numbers the queue's songs from 1 and puts the moved
 * song before the one numbered InsertBefore, counted before the move.
 */
async function move(room: string, from: number, to: number, name: string): Promise<void> {
  const device = await coordinatorFor(room);
  const { Track: current } = await device.AVTransportService.GetPositionInfo();
  const [song] = await queuedAfter(device, current + from, 1);
  if (song?.Title !== name) throw new SonosError('Sonos: the queue changed meanwhile. Try again.');
  const track = current + 1 + from;
  const target = current + 1 + to;
  await device.AVTransportService.ReorderTracksInQueue({
    InstanceID: 0,
    StartingIndex: track,
    NumberOfTracks: 1,
    InsertBefore: to > from ? target + 1 : target,
    UpdateID: 0
  });
}

async function readVolume(device: SonosDevice): Promise<number | null> {
  try {
    return (await device.GroupRenderingControlService.GetGroupVolume({ InstanceID: 0 })).CurrentVolume;
  } catch {
    return null;
  }
}

/** What the tablet's stream says it is, as Sonos shows it: a live stream, FLAC, from `url`. */
const tabletMetadata = (url: string) =>
  encodeXml(
    '<DIDL-Lite xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:upnp="urn:schemas-upnp-org:metadata-1-0/upnp/" ' +
      'xmlns:r="urn:schemas-rinconnetworks-com:metadata-1-0/" xmlns="urn:schemas-upnp-org:metadata-1-0/DIDL-Lite/">' +
      `<item id="the-max-mix" parentID="0" restricted="true"><dc:title>${encodeXml(KIOSK_NAME)}</dc:title>` +
      '<upnp:class>object.item.audioItem.audioBroadcast</upnp:class>' +
      `<res protocolInfo="http-get:*:audio/flac:*">${encodeXml(url)}</res></item></DIDL-Lite>`
  );

/** Makes the room's group play the stream at `url` (the tablet's sound) and plays it. */
async function stream(room: string, url: string): Promise<void> {
  const device = await coordinatorFor(room);
  await device.AVTransportService.SetAVTransportURI({
    InstanceID: 0,
    CurrentURI: url,
    CurrentURIMetaData: tabletMetadata(url)
  });
  await device.Play();
}

/**
 * The rooms of every group whose leading room plays the stream at `url`, not paused or stopped (a group paused on it is
 * one the app let go of; while the tablet itself is paused the stream carries silence and the group still plays).
 */
async function streaming(url: string): Promise<string[]> {
  const groups = await zoneGroups();
  const playing = await Promise.all(
    groups.map(async group => {
      try {
        const device = deviceOf(group.coordinator);
        const [media, transport] = await Promise.all([
          device.AVTransportService.GetMediaInfo(),
          device.AVTransportService.GetTransportInfo()
        ]);
        return media.CurrentURI === url && ['PLAYING', 'TRANSITIONING'].includes(transport.CurrentTransportState);
      } catch {
        return false;
      }
    })
  );
  return groups.filter((_, index) => playing[index]).flatMap(group => roomsOf(group).rooms.map(entry => entry.name));
}

export const library: SonosOperations = {
  groups: async () => (await zoneGroups()).map(group => roomsOf(group)),
  play,
  stream,
  streaming,
  upNext,
  now: async room => {
    const device = await coordinatorFor(room);
    const [transport, position, volume] = await Promise.all([
      device.AVTransportService.GetTransportInfo(),
      device.AVTransportService.GetPositionInfo(),
      readVolume(device)
    ]);
    const next = await playsNext(device, position.Track);
    const meta = typeof position.TrackMetaData === 'object' ? position.TrackMetaData : null;
    const durationMs = parseTime(position.TrackDuration);
    const uri = spotifyTrackUri(meta?.TrackUri, position.TrackURI);
    return {
      playing: ['PLAYING', 'TRANSITIONING'].includes(transport.CurrentTransportState),
      positionMs: parseTime(position.RelTime) ?? 0,
      track: meta?.Title
        ? {
            name: meta.Title,
            ...(meta.Artist && { artist: meta.Artist }),
            ...(meta.Album && { album: meta.Album }),
            ...(durationMs && { durationMs }),
            ...(uri && { uri }),
            art: Boolean(meta.AlbumArtUri)
          }
        : null,
      next,
      volume,
      canSeek: true
    };
  },
  control: async (room, action, positionMs) => {
    const device = await coordinatorFor(room);
    switch (action) {
      case 'play': {
        await device.Play();
        break;
      }
      case 'pause': {
        await device.Pause();
        break;
      }
      case 'next': {
        await device.Next();
        break;
      }
      case 'previous': {
        await device.Previous();
        break;
      }
      default: {
        await device.SeekPosition(formatTime(positionMs));
      }
    }
  },
  volume: async (room, volume) => {
    const device = await coordinatorFor(room);
    await device.GroupRenderingControlService.SetGroupVolume({ InstanceID: 0, DesiredVolume: volume });
  },
  joinGroup: async (room, to) => {
    const [{ member }, { group }] = await Promise.all([groupOf(room), groupOf(to)]);
    if (group.members.some(entry => entry.uuid === member.uuid)) return;
    await deviceOf(member).AVTransportService.SetAVTransportURI({
      InstanceID: 0,
      CurrentURI: `x-rincon:${group.coordinator.uuid}`,
      CurrentURIMetaData: ''
    });
  },
  leaveGroup: async room => {
    const { group, member } = await groupOf(room);
    if (group.members.every(entry => entry.uuid === member.uuid)) return;
    await deviceOf(member).AVTransportService.BecomeCoordinatorOfStandaloneGroup({ InstanceID: 0 });
  },
  move,
  art: async room => {
    const { coordinator } = (await groupOf(room)).group;
    const position = await deviceOf(coordinator).AVTransportService.GetPositionInfo();
    const url = typeof position.TrackMetaData === 'object' ? position.TrackMetaData.AlbumArtUri : undefined;
    return url ? fetchArt(url, `http://${coordinator.host}:${coordinator.port}`) : null;
  }
};

function serviceOf(device: SonosDevice, service: SonosService) {
  switch (service) {
    case 'topology': {
      return device.ZoneGroupTopologyService;
    }
    case 'transport': {
      return device.AVTransportService;
    }
    default: {
      return device.GroupRenderingControlService;
    }
  }
}

/** What one listen() hands on: a kind of event, and what to call for each event and each failed subscription. */
interface Listener {
  service: SonosService;
  onEvent: () => void;
  onError: (error: unknown) => void;
}

/**
 * A speaker followed for events: the device that holds its subscriptions (the library subscribes when a service's first
 * listener comes and ends that with its last), and the listeners on it.
 */
interface Followed {
  speaker: SonosSpeaker;
  device: SonosDevice;
  listeners: Set<Listener>;
}

/** The speakers followed for events, by id, kept so each event subscription stays with the device that holds it. */
const followed = new Map<string, Followed>();

function attach(device: SonosDevice, { service, onEvent, onError }: Listener): void {
  const events = serviceOf(device, service).Events;
  events.on(ServiceEvents.SubscriptionError, onError);
  events.on(ServiceEvents.ServiceEvent, onEvent);
}

function detach(device: SonosDevice, { service, onEvent, onError }: Listener): void {
  const events = serviceOf(device, service).Events;
  events.off(ServiceEvents.ServiceEvent, onEvent);
  events.off(ServiceEvents.SubscriptionError, onError);
}

/**
 * Moves a followed speaker's listeners to a new device for it at `speaker`'s address. The old device loses its last
 * listeners, which ends its subscriptions; the new one subscribes afresh, sending its events where the Pi listens now.
 */
function moveTo(entry: Followed, speaker: SonosSpeaker): void {
  const device = deviceOf(speaker);
  for (const listener of entry.listeners) {
    detach(entry.device, listener);
    attach(device, listener);
  }
  entry.speaker = speaker;
  entry.device = device;
}

/** Moves a followed speaker's events to its address now, when the router gave it another one (DHCP). */
function followAtNewAddress(speaker: SonosSpeaker): void {
  const entry = followed.get(speaker.uuid);
  if (entry && (entry.speaker.host !== speaker.host || entry.speaker.port !== speaker.port)) moveTo(entry, speaker);
}

/** The search for new addresses under way, and until when failed subscriptions start no other. */
const searching: { running: Promise<void> | null; until: number } = { running: null, until: 0 };

/**
 * Reads the groups only to move followed speakers to the addresses they have now; a failed read waits for the next.
 * One search serves every subscription that fails meanwhile or within SEARCH_COOLDOWN_MS of it.
 */
function findNewAddresses(): Promise<void> {
  if (searching.running) return searching.running;
  if (Date.now() < searching.until) return Promise.resolve();
  searching.running = (async () => {
    try {
      await zoneGroups();
    } catch {
      // No speaker answered: the next read, or the next failed subscription, tries again.
    } finally {
      searching.running = null;
      searching.until = Date.now() + SEARCH_COOLDOWN_MS;
    }
  })();
  return searching.running;
}

const SERVICES: readonly SonosService[] = ['topology', 'transport', 'volume'];

/** What reads the events of subscription `sid`: the service of a followed speaker, at the address followed. */
function subscriptionFor(sid: string): ((body: string) => void) | null {
  const held = SonosEventListener.DefaultInstance.GetSubscriptions().find(entry => entry.sid === sid);
  if (!held) return null;
  const entry = followed.get(held.uuid);
  if (entry?.speaker.host !== held.host) return null;
  const service = SERVICES.map(kind => serviceOf(entry.device, kind)).find(
    candidate => candidate.serviceNane === held.service
  );
  return service
    ? body => {
        service.ParseEvent(body);
      }
    : null;
}

/** Where the speakers send their events now, as the library was last told it. */
const callback: { host: string | null } = { host: null };

/** Has the speakers send their events to `address`, where the Pi listens now: new subscriptions, and those held. */
function subscribeAt(address: string): void {
  if (address === callback.host) return;
  callback.host = address;
  SonosEventListener.DefaultInstance.UpdateSettings({ host: address });
  for (const entry of followed.values()) moveTo(entry, entry.speaker);
}

const listener: { server: SonosEventServer | null } = { server: null };

/** Starts the Pi's own events listener, the first time a speaker is followed. */
function listenForEvents(): void {
  if (listener.server) return;
  // The library's own listener would listen on every address the Pi has.
  process.env['SONOS_DISABLE_LISTENER'] = '1';
  listener.server = new SonosEventServer(
    Number(process.env['SONOS_LISTENER_PORT']) || DEFAULT_LISTENER_PORT,
    subscriptionFor,
    subscribeAt
  );
}

/** The speakers' events through the library: it subscribes on the first listener and ends that with the last. */
export const libraryEvents: SonosEventSource = {
  coordinators: async () =>
    (await zoneGroups()).map(({ coordinator: { uuid, name, host, port } }): SonosSpeaker => ({
      uuid,
      name,
      host,
      port
    })),
  listen: (speaker, service, onEvent) => {
    listenForEvents();
    followAtNewAddress(speaker);
    const entry = followed.get(speaker.uuid) ?? { speaker, device: deviceOf(speaker), listeners: new Set<Listener>() };
    followed.set(speaker.uuid, entry);
    const added: Listener = {
      service,
      onEvent: () => {
        onEvent();
      },
      onError: (error: unknown) => {
        console.warn(
          `sonos: ${service} events from ${speaker.name} failed: ${error instanceof Error ? error.message : String(error)}`
        );
        // The speaker may have another address now: reading the groups finds it, and moves the subscriptions there.
        void findNewAddresses();
      }
    };
    entry.listeners.add(added);
    attach(entry.device, added);
    return () => {
      detach(entry.device, added);
      entry.listeners.delete(added);
      if (entry.listeners.size === 0 && followed.get(speaker.uuid) === entry) followed.delete(speaker.uuid);
    };
  }
};
