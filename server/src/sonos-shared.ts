// The shapes the app gets from Sonos, the calls sonos-library.ts answers (tests pass fakes), the error whose message is safe
// to show, and helpers for Sonos's own formats.

/** A Sonos room: its player id (RINCON_…) and its name. Requests name rooms by name, as the Sonos app shows them. */
interface SonosRoom {
  id: string;
  name: string;
}

/** A Sonos group on the home network: its id and its rooms, the one that leads it first. */
export interface SonosGroup {
  id: string;
  rooms: SonosRoom[];
}

/** A song in a group's Sonos queue. */
export interface SonosQueuedSong {
  name: string;
  artist?: string;
  /** The Spotify URI, when the song comes from Spotify. */
  uri?: string;
}

/** At most this many of the songs queued next are said with what a group plays. */
export const NOW_NEXT = 20;

/** What a Sonos group plays, as GET /sonos/now answers. */
interface SonosNowPlaying {
  /** Playing, or about to (TRANSITIONING); false when paused or stopped. */
  playing: boolean;
  positionMs: number;
  track: {
    name: string;
    artist?: string;
    album?: string;
    durationMs?: number;
    /** The Spotify URI, when the song comes from Spotify. */
    uri?: string;
    /** Whether GET /sonos/art has a picture for it. */
    art: boolean;
  } | null;
  /** The songs queued after it, at most NOW_NEXT; none when the group plays something other than its queue. */
  next: SonosQueuedSong[];
  /** The group's volume, 0 to 100; null when the speaker did not say. */
  volume: number | null;
  /** Whether the app may move the group to a point in the song. */
  canSeek: boolean;
}

export type SonosAction = 'play' | 'pause' | 'next' | 'previous' | 'seek';

/** A picture and its media type. */
export interface SonosArt {
  type: string;
  body: Buffer;
}

/** What the Pi can do with the household's speakers. Rooms are named as the Sonos app names them. */
export interface SonosOperations {
  groups: () => Promise<SonosGroup[]>;
  /**
   * Plays a Spotify item on the room's group: its Sonos queue becomes the item and then the songs in `next`, and it
   * plays from `positionMs` into the item.
   */
  play: (room: string, uri: string, next: readonly string[], positionMs: number) => Promise<void>;
  /** Makes the room's group play the stream at `url`, the tablet's own sound (tablet-stream.ts), and plays it. */
  stream: (room: string, url: string) => Promise<void>;
  /** The rooms of every group that plays the stream at `url` now, leading room first within each group. */
  streaming: (url: string) => Promise<string[]>;
  now: (room: string) => Promise<SonosNowPlaying>;
  /** The Spotify songs in the room's group's Sonos queue after the one it plays, at most `limit`. */
  upNext: (room: string, limit: number) => Promise<string[]>;
  /** Plays, pauses, skips or (to positionMs) seeks on the room's group. */
  control: (room: string, action: SonosAction, positionMs: number) => Promise<void>;
  /** Sets the volume of the room's whole group, 0 to 100. */
  volume: (room: string, volume: number) => Promise<void>;
  /** Adds the room to the group that `to` is in. */
  joinGroup: (room: string, to: string) => Promise<void>;
  /** Takes the room out of its group; when it led the group, Sonos hands it to another room, which keeps playing. */
  leaveGroup: (room: string) => Promise<void>;
  /**
   * Moves a song queued next on the room's group from place `from` to place `to` (counted from 0, as `next` in
   * GET /sonos/now lists them). `name` is the song's name, so a queue that changed meanwhile is not reordered wrongly.
   */
  move: (room: string, from: number, to: number, name: string) => Promise<void>;
  /** The current song's artwork from the room's group, or null. */
  art: (room: string) => Promise<SonosArt | null>;
}

/** Why a Sonos call failed, as one short line the app can show (e.g. "Sonos: no room called Attic on this network."). */
export class SonosError extends Error {}

// Sonos names a Spotify song in its own way: "spotify:track:<id>", or that URI URL-encoded after "x-sonos-spotify:".
const SPOTIFY_TRACK = /spotify(?::|%3[aA])track(?::|%3[aA])([0-9A-Za-z]{22})/;

/** The Spotify track URI that Sonos's own name for a song holds, if any. */
export function spotifyTrackUri(...names: (string | undefined)[]): string | undefined {
  const id = SPOTIFY_TRACK.exec(names.join(' '))?.[1];
  return id && `spotify:track:${id}`;
}

/** "0:03:25" as milliseconds; undefined when it is not a time (e.g. "NOT_IMPLEMENTED"). */
export function parseTime(value = ''): number | undefined {
  const match = /^(\d+):(\d{2}):(\d{2})/.exec(value);
  if (!match) return undefined;
  const [, hours = '0', minutes = '0', seconds = '0'] = match;
  return ((Number(hours) * 60 + Number(minutes)) * 60 + Number(seconds)) * 1000;
}

const pad = (value: number) => String(value).padStart(2, '0');

/** Milliseconds as the "h:mm:ss" a seek takes. */
export function formatTime(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(total / 3600)}:${pad(Math.floor(total / 60) % 60)}:${pad(total % 60)}`;
}

const MAX_ART_BYTES = 2_000_000;

/** The raster pictures served as artwork, by how their files begin. Never SVG, which can hold a script. */
const PICTURES: { type: string; matches: (head: Buffer) => boolean }[] = [
  { type: 'image/jpeg', matches: head => head.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff])) },
  {
    type: 'image/png',
    matches: head => head.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
  },
  { type: 'image/gif', matches: head => ['GIF87a', 'GIF89a'].includes(head.toString('latin1', 0, 6)) },
  {
    type: 'image/webp',
    matches: head => head.toString('latin1', 0, 4) === 'RIFF' && head.toString('latin1', 8, 12) === 'WEBP'
  }
];

/** The body, read up to `limit` bytes; null when it is longer, without reading the rest. */
async function readUpTo(response: Response, limit: number): Promise<Buffer | null> {
  if (Number(response.headers.get('content-length') ?? 0) > limit) {
    await response.body?.cancel();
    return null;
  }
  if (!response.body) return Buffer.alloc(0);
  const chunks: Uint8Array[] = [];
  let length = 0;
  for await (const chunk of response.body) {
    length += chunk.length;
    // Leaving the loop early cancels the body, which closes the connection.
    if (length > limit) return null;
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

/**
 * Fetches a song's artwork from a speaker, which serves it over plain HTTP on its own address. Only a picture from that
 * speaker (`origin`, e.g. "http://192.0.2.4:1400") is fetched, and a redirect is not followed. The picture's type is
 * taken from its first bytes, since speakers do not always name it: only JPEG, PNG, GIF and WebP are served. Anything
 * else, a URL that does not parse, a failed answer or one over 2 MB is null.
 */
export async function fetchArt(url: string, origin: string): Promise<SonosArt | null> {
  const resolved = URL.parse(url, origin);
  if (resolved?.origin !== origin) return null;
  const response = await fetch(resolved, { redirect: 'manual', signal: AbortSignal.timeout(5000) });
  if (!response.ok) {
    await response.body?.cancel();
    return null;
  }
  const body = await readUpTo(response, MAX_ART_BYTES);
  const type = body && PICTURES.find(picture => picture.matches(body))?.type;
  return body && type ? { type, body } : null;
}
