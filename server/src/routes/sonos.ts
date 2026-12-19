// The Sonos requests (sonos.ts), with rooms by name; a failure answers 502 {"error"}: why, safe to show. The app's
// origin only, since each makes the Pi talk to the speakers:
//   GET  /sonos/groups      {"groups": [{"id", "rooms": [{"id", "name"}, …]}, …], "ms"}: the groups on the home network,
//                           the leading room first, and how long finding them took
//   GET  /sonos/now?room=   {"playing", "positionMs", "track": {"name", "artist", "album", "durationMs", "uri", "art"} or
//                           null, "next": [{"name", "artist", "uri"}, …] (at most 20 songs queued after it), "volume",
//                           "canSeek"}: what the room's group plays
//   GET  /sonos/art?room=   the current song's artwork from the room's group (the speaker serves it over plain HTTP), or 404
//   POST /sonos/play        {"room", "uri": "spotify:track:…", "next"?: ["spotify:track:…", …], "positionMs"?}   play it
//                           on the room's group, the songs in `next` (at most 50) queued after it, from positionMs into it;
//                           "queueFrom"?: a room, whose group's songs still to come are queued instead of `next`
//   POST /sonos/control     {"room", "action": "play" | "pause" | "next" | "previous" | "seek", "positionMs"?}
//   POST /sonos/volume      {"room", "volume": 0-100}   the room's whole group
//   POST /sonos/stream      {"room"}   the room's group plays the tablet's own sound (tablet-stream.ts), so it plays along
//                           with the tablet, which stays Spotify's player
//   GET  /sonos/stream      {"rooms": [name, …]}: the rooms whose group plays the tablet's sound now
//   POST /sonos/join        {"room", "to"}   add the room to the group `to` is in      POST /sonos/leave  {"room"}
//   POST /sonos/move        {"room", "from", "to", "name"}   move the song at place `from` in "next" (from 0) to place
//                           `to` in the group's Sonos queue, if it is still the song called `name`
//   GET  /sonos/events      server-sent events while the app listens: data {"kind": "groups"} when rooms join or leave,
//                           {"kind": "now"} when what a group plays (or its volume) changes (sonos-events.ts)
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Deps } from '../deps.ts';
import { KEEP_ALIVE_MS, LOCAL_ORIGIN, parseJsonBody, sendJson, writeOpen } from '../http.ts';
import { parseRoom, parseSonosRequest, SonosError } from '../sonos.ts';

/** A Sonos failure as 502 {"error"}: its safe message, or a plain one. */
function sendSonosError(response: ServerResponse, error: unknown): void {
  sendJson(response, 502, { error: error instanceof SonosError ? error.message : 'Sonos did not do that.' });
}

/** POST /sonos/<kind>: carries out the request on the room, or says why not. */
export async function postSonos(request: IncomingMessage, response: ServerResponse, deps: Deps): Promise<void> {
  const value = await parseJsonBody(request);
  const sonosRequest = parseSonosRequest((request.url ?? '').slice('/sonos/'.length), value);
  if (!sonosRequest) {
    response.writeHead(400).end();
    return;
  }
  try {
    await deps.sonos(sonosRequest);
    response.writeHead(204).end();
  } catch (error) {
    sendSonosError(response, error);
  }
}

/** GET /sonos/events: sends each Sonos change as a server-sent event until the app goes away. */
export function streamSonosEvents(response: ServerResponse, deps: Deps): void {
  response.writeHead(200, { 'Content-Type': 'text/event-stream' });
  response.write(': listening\n\n');
  const stop = deps.sonosEvents.add(change => {
    writeOpen(response, `data: ${JSON.stringify({ kind: change })}\n\n`);
  });
  const keepAlive = setInterval(() => {
    writeOpen(response, ': still here\n\n');
  }, KEEP_ALIVE_MS);
  response.once('close', () => {
    clearInterval(keepAlive);
    stop();
  });
}

/** What GET /sonos/art sends with the artwork, which comes from a speaker on the home network. */
const ART_HEADERS = { 'Content-Security-Policy': "default-src 'none'; sandbox" };

/** GET /sonos/groups, /sonos/now and /sonos/art. */
export async function getSonos(request: IncomingMessage, response: ServerResponse, deps: Deps): Promise<void> {
  const url = new URL(request.url ?? '', LOCAL_ORIGIN);
  if (url.pathname === '/sonos/stream') {
    await getStreaming(response, deps);
    return;
  }
  const room = parseRoom(url.searchParams.get('room'));
  const isGroups = url.pathname === '/sonos/groups';
  if (!isGroups && !room) {
    response.writeHead(400).end();
    return;
  }
  const way = deps.sonosCalls;
  const now = deps.now ?? (() => performance.now());
  try {
    if (isGroups) {
      const started = now();
      const groups = await way.groups();
      sendJson(response, 200, { groups, ms: Math.round(now() - started) });
    } else if (url.pathname === '/sonos/now') {
      sendJson(response, 200, await way.now(room ?? ''));
    } else {
      const art = await way.art(room ?? '');
      // The speaker's bytes go out as the image type sonos-shared.ts checked and nothing else: never sniffed, and never
      // run as a page should one be opened by itself.
      if (art) response.writeHead(200, { 'Content-Type': art.type, ...ART_HEADERS }).end(art.body);
      else response.writeHead(404).end();
    }
  } catch (error) {
    sendSonosError(response, error);
  }
}

/** GET /sonos/stream: the rooms that play the tablet's stream. */
async function getStreaming(response: ServerResponse, deps: Deps): Promise<void> {
  const url = deps.streamUrl?.() ?? null;
  try {
    sendJson(response, 200, { rooms: url ? await deps.sonosCalls.streaming(url) : [] });
  } catch (error) {
    sendSonosError(response, error);
  }
}
