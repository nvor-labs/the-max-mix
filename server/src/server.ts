// The kiosk's local service for the app, on 127.0.0.1 only:
//   GET  /speakers          {"speakers": ["Kitchen", …]}   the AirPlay and Bluetooth sinks PipeWire made, by name,
//                           plus {"volumes": {"Kitchen": 40, …}}, each speaker's volume in percent, and
//                           {"outputs": [{"id", "name", "kind", "address"?, "volume", "linked"}, …]}: each sink by its
//                           PipeWire node name, "airplay" or "bluetooth", a Bluetooth speaker's address, its volume in
//                           percent or null, and whether the music goes to it now (speakers.ts)
//   POST /audio/route       {"outputs": [id, …]}           route the sound to those outputs (none: the Pi's own output);
//                           {"speakers": [name, …]} still works
//   POST /audio/volume      {"output": id, "volume": 40}   set one output's volume (404: not on the network);
//                           {"speaker": name, …} still works
//   Sonos (sonos.ts), with rooms by name; a failure answers 502 {"error"}: why, safe to show. The app's origin only, since each makes the Pi talk to the speakers.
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
//   GET  /wifi/status       {"ssid": "Home", "address": "192.168.1.42"}: the network the Wi-Fi is on and the Pi's IPv4
//                           address on it, each or null (the app's origin only)
//   GET  /tailscale/status  {"state": "off" | "not-joined" | "waiting" | "joined" | "unknown"}: whether the Pi is on the
//                           owner's tailnet, for the debug console (tailscale.ts): "waiting" for the admin's approval,
//                           "unknown" when Tailscale would not say (the app's origin only)
//   GET  /wifi/networks     {"networks": [{"ssid", "signal", "bars", "security"}, …]}   or 503 {"error"}: a safe message
//                           (the app's origin only)
//   POST /wifi/connect      {"ssid", "password", "hidden", "security"}   join a network: {"ok": true} or {"ok": false, "error"};
//                           once joined, the Pi forgets every other saved network, so it keeps only the one it is on
//   GET  /wifi/saved        {"networks": ["Home"]}: the network the Pi keeps, to join again (the app's origin only)
//   POST /wifi/forget       {"ssid"}   delete the Pi's saved connections to a network: {"ok": true} or {"ok": false, "error"}
//   POST /wifi/hotspot      start a setup hotspot for a phone (hotspot.ts): {"ssid", "password", "url", "wifiQr", "urlQr"}
//                           or 503 {"error"}   POST /wifi/hotspot/stop  end it
//                           GET /wifi/hotspot  {"state": "idle" | "running" | "connected" | "joining" | "joined" | "failed", "error"?,
//                           "ssid"? (the network being joined)}
//   GET  /camera            {"available": true}: whether the screen has a camera (camera.ts; the app's origin only)
//   GET  /camera/stream     the camera's picture while the request is open, as multipart/x-mixed-replace JPEG frames, for
//                           reading a Wi-Fi QR code held up to it; the camera is on only meanwhile, three minutes at
//                           most. 404 without a camera (the app's origin only). ?mode=clip: a small picture at 15 frames a
//                           second, for a video message
//   GET  /lyrics?title=&artist=&duration=   lyrics from LRCLIB, Musixmatch, NetEase, QQ Music or KuGou (lyrics.ts):
//                           {"source"} and "lrc" (synced, timed word by word when a source has that), "plain" (text
//                           only) or "instrumental": true; the duration in ms is optional;
//                           404: none found, 502: the sources could not be reached
//   GET  /bluetooth/devices   {"devices": [{"address", "name", "paired", "connected"}, …]}   the Bluetooth speakers BlueZ knows
//   POST /bluetooth/scan      look for speakers for a few seconds: the same answer      503 {"error"}: a safe message
//   POST /bluetooth/connect   {"address"}   pair (if needed), trust and connect: {"ok": true} or {"ok": false, "error"}
//   POST /bluetooth/remove    {"address"}   forget a speaker, or a phone "Pair my phone" paired
//   GET  /bluetooth/monitor   for the debug console (bluetooth-monitor.ts): {"adapter", "devices": the paired ones,
//                             "nearby": unpaired devices heard in the last minute, "verbose",
//                             "log": [{"id", "time", "message"}], "pairing", "phones": [{"address", "name",
//                             "isHere", "lastSeen"}] (presence.ts), "presenceChecking": whether a watch began so
//                             lately that a phone not heard yet may still be heard}, or 503 {"error"}
//   POST /bluetooth/monitor   {"verbose": true}: log unpaired devices too
//   POST /bluetooth/presence  {"watch": true}: listen for the saved phones for two minutes (the person switcher is
//                             open) and ping the ones not heard at once, {"watch": false}: stop
//   POST /bluetooth/pair-phone   look for phones for two minutes so one can be picked and paired (phone-pairing.ts): 204,
//                                or 503 {"error"}; its progress is "pairing" in GET /bluetooth/monitor: {"state": "idle" |
//                                "scanning" | "pairing" | "paired" | "failed", "secondsLeft"?, "nearby"?: [{"address",
//                                "name"}], "name"?, "code"?, "isConfirmed"?, "phone"?: {"address", "name"}, "error"?}
//   POST /bluetooth/pair-phone/pick   {"address"} of a phone in "nearby": pair with it: 204, or 409 {"error"}
//   POST /bluetooth/pair-phone/stop   stop looking
//   POST /display/brightness   {"percent": 1-100, "fade"?: true}   set the screen's backlight, fading to it over 1.5 s
//                           with "fade" (backlight.ts): 204 once the fade has begun, or 404 for a screen with none (GET
//                           /screen says which: "brightness_control")
//   POST /soloist/person   {"person", "server", "secret"}   run Spotify Soloist for the active person (their Spotify ID),
//                           with their key from countdown-server (soloist.ts): 200 {"state"}
//   POST /soloist/stop      stop it, when nobody is signed in on the kiosk: 204
//   POST /setup/finish      {"timezone"?: "America/New_York", "deviceId"?}   the setup wizard's Done: keep the device
//                           that finished (setup-done.ts), set the Pi's time zone to the config's (400: no zone's
//                           name or device ID, 422: a zone tzdata doesn't have), then restart the session once,
//                           whether or not the zone changed: 204
//   GET  /setup             {"deviceId"}: the device that finished its setup on this Pi, or null
//   POST /power/restart, /power/reboot   restart the kiosk, reboot the Pi; /power/reset   an image-based Pi's factory
//                           reset (kiosk-reset): wipe /data and reboot; /display/wake   turn the screen on: 204
//   WS   /power/update      run kiosk-update.service (check, install anything newer in the background, offer the
//                           restart) and stream its journal, RAUC's progress among it (update-socket.ts, update.ts)
//   GET  /update/status     what the Pi runs and has installed, with no look at the channel (image-update.ts status):
//                           {"channel", "current", "installed", "failed", "busy", "offeredAt"} (the app's origin only)
//   POST /csp-report        the app's Content-Security-Policy violations, from Chromium (csp-report.ts): one journal
//                           line each, at most 30 a minute (204; 415 for another media type; 403 from another origin)
//   GET  /health            {"heartbeatAgeMs"}: how long ago the app last sent a heartbeat, or null; for kiosk-health
//   GET  /health/report     the kiosk's health report (health-report.ts; countdown-api's KioskHealthReport):
//                           {"version", "update_failure"}, with a failure until a taken report carried it
//                           (the app's origin only)
//   POST /health/report/ack {"at"}   countdown-server took the report carrying the failure of that time (204)
//   POST /registry          {"api", "deviceId", "secret"}   the app's identity on countdown-server, kept for the updater
//                           when that is the production registry (registry.ts): 204, or 409 for another server; the
//                           copy of the app this service serves only. A kept identity also starts
//                           kiosk-tailscale-join.service, which joins the owner's tailnet with it as root
//   WS   /soloist           Spotify Soloist's events, and the app's commands to it (soloist-socket.ts)
//   Home Assistant's lights (lights.ts), the ones the kiosk's config allows; the app's origin only:
//   POST /lights/config     {"server", "secret"}   read the kiosk's config from countdown-server for its lights: 200, the
//                           status: {"state": "off" | "signed-out" | "connecting" | "ready" | "unreachable",
//                           "lights": [{"id", "name", "on", "brightness", "dimmable", "colour", "colourful", "available"}]}
//   GET  /lights            the status
//   GET  /lights/events     server-sent events: the status now, and again after every change
//   POST /lights/set        {"id", "on", "brightness"?: 1-100, "colour"?: {"hue", "saturation"} | {"kelvin"}}
//                           switch a light: 204, 403 for one that is not allowed, 409 while not signed in, 502 when
//                           Home Assistant did not do it
//   POST /lights/sign-in    start a sign-in to Home Assistant: 200 {"url"}, its login page for the kiosk's browser to
//                           go to (the watchdog then gives the app ten minutes to come back); 409 without lights
//   GET  /lights/callback?code=&state=   where that login comes back to, from Home Assistant's page and so from no
//                           origin: only the state made at the start is taken, once. Keeps the sign-in and sends the
//                           browser back to the app's plain address (303), whether or not it worked
//   POST /lights/sign-out   forget the sign-in to Home Assistant: 204
// Only the app's origin is answered (CORS, and every POST and WebSocket is refused without its Origin header, so no other
// web page can trigger one). A request carries no command, only the name of one of the fixed actions in actions.ts. A
// body that is not JSON is answered 400, and one that is too large 413.
// The Wi-Fi requests are for the app's Settings > Wi-Fi, which opens by itself when the kiosk starts with no network: the
// app works offline because this service serves it. The POSTs that change the network answer only that copy
// (LOCAL_ORIGIN), never a hosted app.
import { createServer } from 'node:http';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import { perform } from './actions.ts';
import type { Action } from './actions.ts';
import { appFiles } from './app-files.ts';
import type { AppFile } from './app-files.ts';
import { FADE_MS, setBrightness, validBrightness, isFadeAsked } from './backlight.ts';
import { BluetoothMonitor, UNAVAILABLE as BLUETOOTH_UNAVAILABLE } from './bluetooth-monitor.ts';
import type { MonitorSnapshot } from './bluetooth-monitor.ts';
import { Bluetooth, BluetoothError, parseAddress } from './bluetooth.ts';
import type { BluetoothDevice, ConnectResult as BluetoothConnectResult } from './bluetooth.ts';
import { Camera } from './camera.ts';
import type { CameraMode, Viewer } from './camera.ts';
import { isAnsweringPing } from './classic-ping.ts';
import { describeViolation, isReportType, parseCspReport } from './csp-report.ts';
import { handoverFile, MAX_HANDOVER, parseHandover } from './handover.ts';
import type { HandoverStore } from './handover.ts';
import { readHealthReport, reportedFile, updateJournal } from './health-report.ts';
import type { HealthReport } from './health-report.ts';
import { callService, followEntities, sessionFile } from './home-assistant.ts';
import { isLoopback, listenForHotspot } from './hotspot-portal.ts';
import { Hotspot, HotspotError } from './hotspot.ts';
import type { HotspotInfo, HotspotStatus } from './hotspot.ts';
import { readText, updateIO } from './image-update-io.ts';
import { history as updateHistory, readState, status as updateStatus } from './image-update.ts';
import type { UpdateStatus } from './image-update.ts';
import { KIOSK_LABEL } from './kiosk-name.ts';
import { Lights, SIGN_IN_MS, validConfigRequest, validSetRequest } from './lights.ts';
import type { ConfigRequest, LightsStatus, SetRequest, SetResult } from './lights.ts';
import type { LyricsQuery } from './lyrics-sources.ts';
import { lyricsLookup, parseLyricsQuery } from './lyrics.ts';
import type { LyricsHit } from './lyrics.ts';
import { parseConnectRequest, parseForgetRequest } from './nmcli.ts';
import type { ConnectRequest, ConnectResult, Network } from './nmcli.ts';
import { discoverPhones, nameKiosk } from './phone-discovery.ts';
import { forgetPhone, PhonePairing, readPhones, savePhone } from './phone-pairing.ts';
import type { PairingStatus } from './phone-pairing.ts';
import type { Choice, Graph } from './pipewire.ts';
import { Presence, scanLe } from './presence.ts';
import type { PresenceStatus } from './presence.ts';
import { raucOverDbus } from './rauc.ts';
import { parseHandedIdentity, REGISTRY_API, registryFile } from './registry.ts';
import type { RegistryIdentity } from './registry.ts';
import { runCommand } from './run-command.ts';
import { screenInfo } from './screen.ts';
import type { ScreenInfo } from './screen.ts';
import { parseDeviceId, setupDoneFile } from './setup-done.ts';
import { SOLOIST_PATH, SoloistBridge } from './soloist-socket.ts';
import { SoloistPlayer, validSoloistRequest } from './soloist.ts';
import type { SoloistRequest, SoloistState } from './soloist.ts';
import { SonosEventHub } from './sonos-events.ts';
import type { SonosChange } from './sonos-events.ts';
import { libraryEvents } from './sonos-library.ts';
import { parseRoom, parseSonosRequest, runSonosRequest, sonos, SonosError } from './sonos.ts';
import type { SonosOperations, SonosRequest } from './sonos.ts';
import { speakerOutputs, speakerSinks, validChoices, validVolume } from './speakers.ts';
import { DEFAULT_STREAM_PORT, serveTabletStream, streamAddress, tabletStreamUrl } from './tablet-stream.ts';
import { tailscaleState } from './tailscale.ts';
import type { TailscaleState } from './tailscale.ts';
import { setTimezone, validTimezone } from './timezone.ts';
import type { TimezoneResult } from './timezone.ts';
import { attachUpdateSocket } from './update-socket.ts';
import type { Update } from './update-socket.ts';
import { runUpdate } from './update.ts';
import { chromiumPid, CHECK_MS, monotonicNow, stopChromium, Watchdog } from './watchdog.ts';

const SPEAKERS_PORT = 7341;
/** This service's own origin, which is the app's when the service serves it (kiosk_app_origin). */
export const LOCAL_ORIGIN = `http://127.0.0.1:${SPEAKERS_PORT}`;
const MAX_BODY = 4096;
/** How long after a new time zone the session restarts, so the app hears its answer first. */
const SESSION_RESTART_DELAY_MS = 1000;

/** Restarts Cage and Chromium (kiosk.service), which read the time zone as they start. */
async function restartSession(): Promise<void> {
  try {
    await perform('session');
  } catch (error) {
    console.warn(`Could not restart the session: ${String(error)}`);
  }
}
/** How long POST /bluetooth/pair-phone/pick waits to hear that a pick was refused before answering 204. */
const PICK_ANSWER_MS = 500;
const MAX_MESSAGE = 2000;
/** At most this many app log lines a minute reach the journal, so a page stuck in an error loop cannot flood it. */
const LOGS_PER_MINUTE = 30;
const POST_ACTIONS: Record<string, Action> = {
  '/power/restart': 'restart',
  '/power/reboot': 'reboot',
  '/power/reset': 'reset',
  '/display/wake': 'wake'
};

/** What the service needs: PipeWire's graph, routing, and a way to run an action; tests pass fakes. */
export interface Deps {
  graph: () => Promise<Graph>;
  route: (choices: Choice[]) => Promise<void>;
  /** Sets an output's volume in percent; returns how many sinks it set (none: no such output). */
  setVolume: (target: Choice, volume: number) => Promise<number>;
  perform: (action: Action) => Promise<void>;
  /** Carries out a POST /sonos/… request; rejects with a SonosError when it could not. */
  sonos: (request: SonosRequest) => Promise<void>;
  /** The Sonos calls, for the GETs; each rejects with a SonosError. */
  sonosCalls: SonosOperations;
  /** Where the speakers find the tablet's stream (tablet-stream.ts); null when the Pi is not on the home network. */
  streamUrl?: () => string | null;
  /** The speakers' live changes, for GET /sonos/events. */
  sonosEvents: { add: (client: (change: SonosChange) => void) => () => void };
  /** Milliseconds, to time how long finding the Sonos groups takes. */
  now?: () => number;
  heartbeat: () => void;
  /** How long ago the app's last heartbeat came, in ms; null before the first. */
  heartbeatAge: () => number | null;
  /** The updater (image-update.ts). */
  updates: { status: () => Promise<UpdateStatus> };
  /** The health report, and keeping the time of the failure a taken report carried (health-report.ts). */
  healthReport: {
    read: () => Promise<HealthReport>;
    ack: (at: string) => Promise<void>;
  };
  log: (entry: AppLog) => void;
  /** Writes a Content-Security-Policy violation to the journal (POST /csp-report). */
  cspLog: (entry: AppLog) => void;
  wifi: Wifi;
  /** The app's saved data on its way from the hosted app to the local copy (handover.ts). */
  handover: HandoverStore;
  /** Keeps the Pi's identity on the production registry, for the updater (registry.ts). */
  registry: { save: (identity: RegistryIdentity) => Promise<void> };
  /** Whether the Pi is on the owner's tailnet (tailscale.ts); it never rejects. */
  tailscale: () => Promise<TailscaleState>;
  /** The web app installed on the Pi (app-files.ts): the file a GET of the URL asks for, or null. */
  app: (url: string) => Promise<AppFile | null>;
  /** Lyrics for a song, or null; rejects when no source could be reached, or once `signal` aborts. */
  lyrics: (query: LyricsQuery, signal?: AbortSignal) => Promise<LyricsHit | null>;
  bluetooth: BluetoothControl;
  /** What BlueZ reports, for the debug console. */
  bluetoothMonitor: { snapshot: () => Promise<MonitorSnapshot>; setVerbose: (isVerbose: boolean) => void };
  /** Pairing a person's phone, for the wizard's Presence chapter and the debug console. */
  phonePairing: {
    start: () => Promise<void>;
    pick: (address: string) => Promise<void>;
    stop: () => Promise<void>;
    status: () => PairingStatus;
    forget: (address: string) => Promise<void>;
  };
  /** Whether each saved phone is nearby, for the person switcher and the debug console. */
  presence: { status: () => Promise<PresenceStatus>; watch: () => void; unwatch: () => void };
  /** The camera built into the screen (camera.ts). */
  camera: { available: () => Promise<boolean>; watch: (viewer: Viewer, mode?: CameraMode) => () => void };
  /** The screen's size and whether its brightness can be set, for registering with countdown-server; null for none. */
  screen: () => Promise<ScreenInfo | null>;
  /**
   * Sets the backlight in percent, fading to it when asked; returns how many it set (none: no backlight) once the fade
   * has begun.
   */
  setBrightness: (percent: number, isFaded: boolean) => Promise<number>;
  /** Sets the Pi's time zone (timezone.ts), restarting the session when it changed. */
  setTimezone: (zone: string) => Promise<TimezoneResult>;
  /**
   * The end of the setup: sets the Pi's time zone when one is given (without setTimezone's own restart), then restarts
   * the session once. 'unknown' for a zone tzdata doesn't have, which restarts nothing.
   */
  finishSetup: (zone: string | null, deviceId: string | null) => Promise<TimezoneResult | 'none'>;
  /** The device that finished its setup on this Pi (setup-done.ts), or null when none has. */
  setupDone: () => Promise<string | null>;
  /** Runs Spotify Soloist for the person asked for, with their own key (soloist.ts). */
  soloist: (request: SoloistRequest) => Promise<SoloistState>;
  /** Stops Spotify Soloist until someone is asked for again. */
  stopSoloist: () => Promise<void>;
  /** Home Assistant's lights that the kiosk's config allows (lights.ts). */
  lights: {
    configure: (request: ConfigRequest) => Promise<LightsStatus>;
    status: () => LightsStatus;
    add: (listener: (status: LightsStatus) => void) => () => void;
    set: (request: SetRequest) => Promise<SetResult>;
    /** Home Assistant's login page to go to, or null when the config has no lights. */
    startSignIn: () => string | null;
    /** Takes what the login came back with; whether the kiosk is now signed in. */
    finishSignIn: (state: string, code: string) => Promise<boolean>;
    signOut: () => Promise<void>;
  };
  hotspot: {
    start: () => Promise<HotspotInfo>;
    stop: () => Promise<void>;
    status: () => HotspotStatus;
    /** Answers a request that came in over the hotspot. */
    handlePortal: (request: IncomingMessage, response: ServerResponse) => Promise<void>;
  };
}

/** BlueZ, for the Bluetooth speakers (bluetooth.ts). */
interface BluetoothControl {
  list: () => Promise<BluetoothDevice[]>;
  scan: () => Promise<BluetoothDevice[]>;
  connect: (address: string) => Promise<BluetoothConnectResult>;
  remove: (address: string) => Promise<void>;
}

/** NetworkManager, for the app's Settings > Wi-Fi (nmcli.ts). */
interface Wifi {
  scan: () => Promise<Network[]>;
  /** The name of the network the Wi-Fi is on, or null. */
  current: () => Promise<string | null>;
  /** The Pi's IPv4 address on its network, or null. */
  address: () => string | null;
  connect: (request: ConnectRequest) => Promise<ConnectResult>;
  /** The names of the networks the Pi keeps (after a join, only the one it is on). */
  saved: () => Promise<string[]>;
  /** Deletes the Pi's saved connections to a network. */
  forget: (ssid: string) => Promise<ConnectResult>;
}

/** An error the app reported, for the journal. */
export interface AppLog {
  level: 'error' | 'warn';
  source: string;
  message: string;
}

/** The largest report body read: Chromium batches the Reporting API's reports. */
const MAX_CSP_REPORT = 16_384;

/**
 * POST /csp-report: writes each violation to the journal. Chromium sends report-uri's reports with the page's origin
 * and Sec-Fetch-Site same-origin; the Reporting API's uploads leave the browser's network service, so a missing or
 * "null" Origin is taken too. Another page's origin is refused, and the journal takes at most 30 lines a minute.
 */
async function postCspReport(
  request: IncomingMessage,
  response: ServerResponse,
  origin: string,
  deps: Deps
): Promise<void> {
  const from = request.headers.origin;
  if (from !== undefined && from !== 'null' && from !== origin && from !== LOCAL_ORIGIN) {
    response.writeHead(403).end();
    return;
  }
  if (!isReportType(request.headers['content-type'])) {
    response.writeHead(415).end();
    return;
  }
  const violations = parseCspReport(await parseJsonBody(request, MAX_CSP_REPORT));
  for (const found of violations) {
    deps.cspLog({ level: 'warn', source: '', message: describeViolation(found) });
  }
  response.writeHead(204).end();
}

/** The body of POST /log as an entry (cut to a sensible length), or null when it is not one. */
export function parseAppLog(value: unknown): AppLog | null {
  if (typeof value !== 'object' || value === null) return null;
  const { level, source, message } = value as Record<string, unknown>;
  if (typeof message !== 'string' || (level !== 'error' && level !== 'warn')) return null;
  return {
    level,
    source: typeof source === 'string' ? source.replaceAll(/[^\w.-]/g, '').slice(0, 40) : '',
    // One journal line per entry: a stack trace's lines are joined.
    message: message
      .slice(0, MAX_MESSAGE)
      .split('\n')
      .map(line => line.trim())
      .filter(Boolean)
      .join(' | ')
  };
}

/**
 * Writes app log entries to the journal (this service's stderr), at most LOGS_PER_MINUTE a minute: errors at err and
 * warnings at warning priority (journal.ts).
 */
export function journalLog(
  write: (line: string, level: AppLog['level']) => void = (line, level) => {
    if (level === 'warn') console.warn(line);
    else console.error(line);
  },
  now = monotonicNow,
  /** What each line starts with. */
  name = 'app'
) {
  let windowStart = 0;
  let written = 0;
  let dropped = 0;
  return (entry: AppLog): void => {
    if (now() - windowStart >= 60_000) {
      if (dropped > 0) write(`${name}: ${dropped} more log lines were dropped`, 'warn');
      windowStart = now();
      written = 0;
      dropped = 0;
    }
    if (written >= LOGS_PER_MINUTE) {
      dropped += 1;
      return;
    }
    written += 1;
    const from = entry.source ? ` (${entry.source})` : '';
    write(`${name} ${entry.level}${from}: ${entry.message}`, entry.level);
  };
}

/** The speaker sinks' names, sorted, once each. */
export const speakerNames = (graph: Graph): string[] =>
  [...new Set(speakerSinks(graph).map(node => node.description))].toSorted((a, b) => a.localeCompare(b));

/** Each AirPlay speaker's volume in percent, for the ones that report one. */
export function speakerVolumes(graph: Graph): Record<string, number> {
  const volumes: Record<string, number> = {};
  for (const node of speakerSinks(graph)) {
    if (node.volume !== null) volumes[node.description] ??= Math.round(node.volume * 100);
  }
  return volumes;
}

/** A request body this service will not read: 400 for one that is not JSON, 413 for one that is too large. */
class BodyError extends Error {
  readonly status: 400 | 413;

  constructor(status: 400 | 413, message: string) {
    super(message);
    this.status = status;
  }
}

async function readBody(request: IncomingMessage, maxSize: number): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > maxSize) throw new BodyError(413, 'The request is too large');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

/**
 * The request's body as JSON, at most `maxSize` bytes; `whenEmpty` for an empty body, when given. Rejects with a
 * BodyError (400 or 413) for a body that is not JSON or is too large, which the request is then answered with.
 */
async function parseJsonBody(request: IncomingMessage, maxSize = MAX_BODY, whenEmpty?: unknown): Promise<unknown> {
  const text = await readBody(request, maxSize);
  if (text === '' && whenEmpty !== undefined) return whenEmpty;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new BodyError(400, 'The request is not JSON');
  }
}

/** Handles the body of POST /log or /audio/route; false when it is not valid. */
async function wasAccepted(url: string, request: IncomingMessage, deps: Deps): Promise<boolean> {
  const body = await parseJsonBody(request);
  if (url === '/log') {
    const entry = parseAppLog(body);
    if (entry) deps.log(entry);
    return entry !== null;
  }
  const choices = validChoices(body);
  if (choices) await deps.route(choices);
  return choices !== null;
}

/** POST /health/report/ack: keeps the time of the failure countdown-server took; the status to answer with. */
async function ackStatus(request: IncomingMessage, deps: Deps): Promise<number> {
  const at = ((await parseJsonBody(request)) as { at?: unknown } | null)?.at;
  if (typeof at !== 'string' || Number.isNaN(Date.parse(at))) return 400;
  await deps.healthReport.ack(at);
  return 204;
}

/** Sets one output's volume from the body of POST /audio/volume; the status to answer with. */
/** POST /bluetooth/presence: starts or stops listening for the saved phones; the status to answer with. */
async function presenceStatus(request: IncomingMessage, deps: Deps): Promise<number> {
  const body = (await parseJsonBody(request)) as { watch?: unknown } | null;
  if (body?.watch === true) deps.presence.watch();
  else if (body?.watch === false) deps.presence.unwatch();
  else return 400;
  return 204;
}

/** POST /soloist/person: runs Soloist for the person now active on the kiosk; answers its state. */
async function postSoloistPerson(request: IncomingMessage, response: ServerResponse, deps: Deps): Promise<void> {
  const soloistRequest = validSoloistRequest(await parseJsonBody(request));
  if (soloistRequest === null) {
    response.writeHead(400).end();
    return;
  }
  sendJson(response, 200, { state: await deps.soloist(soloistRequest) });
}

/** Sets the screen's backlight from the body of POST /display/brightness; the status to answer with. */
async function brightnessStatus(request: IncomingMessage, deps: Deps): Promise<number> {
  const body = await parseJsonBody(request);
  const percent = validBrightness(body);
  if (percent === null) return 400;
  return (await deps.setBrightness(percent, isFadeAsked(body))) === 0 ? 404 : 204;
}

/** POST /clock/timezone: 400 for a body with no zone's name, 422 for a name tzdata doesn't have, else 204. */
async function timezoneStatus(request: IncomingMessage, deps: Deps): Promise<number> {
  const zone = validTimezone(await parseJsonBody(request));
  if (zone === null) return 400;
  return (await deps.setTimezone(zone)) === 'unknown' ? 422 : 204;
}

/**
 * POST /setup/finish: the setup wizard's Done. 400 for a timezone that is no zone's name, 422 for a name tzdata doesn't
 * have, else 204, and the session restarts a moment later. The dashboard that comes back then finds the zone set
 * already, so its own POST /clock/timezone restarts nothing (#887: that restart, over the dashboard, was a flicker).
 * The device ID it is given is kept first (setup-done.ts), so the app that comes back knows the setup is done even when
 * Chromium was stopped before it wrote its own storage out.
 */
async function setupFinishStatus(request: IncomingMessage, deps: Deps): Promise<number> {
  const body = (await parseJsonBody(request, MAX_BODY, {})) as { timezone?: unknown; deviceId?: unknown } | null;
  const asked = body?.timezone ?? null;
  const zone = asked === null ? null : validTimezone(body);
  if (asked !== null && zone === null) return 400;
  const deviceId = parseDeviceId(body?.deviceId);
  if (deviceId === null && body?.deviceId !== undefined) return 400;
  return (await deps.finishSetup(zone, deviceId)) === 'unknown' ? 422 : 204;
}

async function volumeStatus(request: IncomingMessage, deps: Deps): Promise<number> {
  const body = validVolume(await parseJsonBody(request));
  if (!body) return 400;
  return (await deps.setVolume(body.target, body.volume)) === 0 ? 404 : 204;
}

/** A Sonos failure as 502 {"error"}: its safe message, or a plain one. */
function sendSonosError(response: ServerResponse, error: unknown): void {
  sendJson(response, 502, { error: error instanceof SonosError ? error.message : 'Sonos did not do that.' });
}

/** POST /sonos/<kind>: carries out the request on the room, or says why not. */
async function postSonos(request: IncomingMessage, response: ServerResponse, deps: Deps): Promise<void> {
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

/** A comment line this often keeps the event stream from looking idle. */
const KEEP_ALIVE_MS = 25_000;

/**
 * Writes to a stream that may have ended: a write after the end would throw outside any request (and so end the
 * service), while one after the app hung up does nothing.
 */
function writeOpen(response: ServerResponse, chunk: string | Buffer): void {
  if (!response.writableEnded && !response.destroyed) response.write(chunk);
}

/** GET /sonos/events: sends each Sonos change as a server-sent event until the app goes away. */
function streamSonosEvents(response: ServerResponse, deps: Deps): void {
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

const SET_LIGHT_STATUS: Record<SetResult, number> = { done: 204, 'not-allowed': 403, 'not-ready': 409, failed: 502 };

/** POST /lights/config: reads the kiosk's config for its lights; answers where they stand. */
async function postLightsConfig(request: IncomingMessage, response: ServerResponse, deps: Deps): Promise<void> {
  const configRequest = validConfigRequest(await parseJsonBody(request));
  if (configRequest === null) {
    response.writeHead(400).end();
    return;
  }
  sendJson(response, 200, await deps.lights.configure(configRequest));
}

/** POST /lights/set: switches one of the allowed lights; the status to answer with. */
async function setLightStatus(request: IncomingMessage, deps: Deps): Promise<number> {
  const change = validSetRequest(await parseJsonBody(request));
  return change === null ? 400 : SET_LIGHT_STATUS[await deps.lights.set(change)];
}

/** The lights' POSTs: the config to read, a light to switch, and signing in and out. */
async function postLights(url: string, request: IncomingMessage, response: ServerResponse, deps: Deps): Promise<void> {
  if (url === '/lights/config') {
    await postLightsConfig(request, response, deps);
    return;
  }
  if (url === '/lights/sign-in') {
    const login = deps.lights.startSignIn();
    if (login === null) response.writeHead(409).end();
    else sendJson(response, 200, { url: login });
    return;
  }
  if (url === '/lights/sign-out') await deps.lights.signOut();
  response.writeHead(url === '/lights/set' ? await setLightStatus(request, deps) : 204).end();
}

/** Where Home Assistant's login comes back to (GET /lights/callback), which is this service's own address. */
const LIGHTS_CALLBACK = '/lights/callback';

/**
 * GET /lights/callback: the kiosk's browser, back from Home Assistant's login with a one-time code. Whatever comes of
 * it, the browser goes on to the app, whose Lights tab shows whether the kiosk is signed in. The app's plain address,
 * like the Spotify sign-in's way back: the app remembers ?kiosk=1 and the Pi's version from its first load, and an
 * address with ?kiosk=1 but no ?pi_ref= would make it forget the version (web/src/utils/kiosk.ts).
 */
async function finishLightsSignIn(url: string, response: ServerResponse, origin: string, deps: Deps): Promise<void> {
  const query = new URL(url, LOCAL_ORIGIN).searchParams;
  const state = query.get('state');
  const code = query.get('code');
  if (state && code) await deps.lights.finishSignIn(state, code);
  response.writeHead(303, { Location: `${origin || LOCAL_ORIGIN}/` }).end();
}

/** GET /lights/events: sends where the lights stand now, and again after every change, until the app goes away. */
function streamLights(response: ServerResponse, deps: Deps): void {
  response.writeHead(200, { 'Content-Type': 'text/event-stream' });
  const send = (status: LightsStatus) => {
    writeOpen(response, `data: ${JSON.stringify(status)}\n\n`);
  };
  send(deps.lights.status());
  const stop = deps.lights.add(send);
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
async function getSonos(request: IncomingMessage, response: ServerResponse, deps: Deps): Promise<void> {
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

/** Sends the Bluetooth speakers (or the safe message of why not) as JSON. */
async function sendDevices(response: ServerResponse, devices: () => Promise<BluetoothDevice[]>): Promise<void> {
  try {
    sendJson(response, 200, { devices: await devices() });
  } catch (error) {
    sendJson(response, 503, { error: error instanceof BluetoothError ? error.message : 'Bluetooth failed.' });
  }
}

/** GET /bluetooth/monitor: what BlueZ reports, or 503 when it is not there. */
async function sendMonitor(response: ServerResponse, deps: Deps): Promise<void> {
  try {
    const snapshot = await deps.bluetoothMonitor.snapshot();
    const presence = await deps.presence.status();
    sendJson(response, 200, {
      ...snapshot,
      pairing: deps.phonePairing.status(),
      phones: presence.phones,
      presenceChecking: presence.isChecking
    });
  } catch {
    sendJson(response, 503, { error: BLUETOOTH_UNAVAILABLE });
  }
}

async function postBluetooth(
  url: string,
  request: IncomingMessage,
  response: ServerResponse,
  { bluetooth, phonePairing }: Pick<Deps, 'bluetooth' | 'phonePairing'>
): Promise<void> {
  if (url === '/bluetooth/scan') {
    await sendDevices(response, () => bluetooth.scan());
    return;
  }
  const body = (await parseJsonBody(request)) as { address?: unknown } | null;
  const address = parseAddress(body?.address);
  if (!address) {
    response.writeHead(400).end();
  } else if (url === '/bluetooth/remove') {
    try {
      await bluetooth.remove(address);
      await phonePairing.forget(address);
    } catch (error) {
      // The speaker stays in the app's list, which is how a failed forget shows.
      console.warn(`bluetooth: remove failed: ${String(error)}`);
    }
    response.writeHead(204).end();
  } else {
    try {
      sendJson(response, 200, await bluetooth.connect(address));
    } catch (error) {
      sendJson(response, 200, {
        ok: false,
        error: error instanceof BluetoothError ? error.message : 'Bluetooth failed.'
      });
    }
  }
}

/** What went wrong with `work`, or null when it went fine. */
async function refusalOf(work: Promise<void>): Promise<string | null> {
  try {
    await work;
    return null;
  } catch (error) {
    return error instanceof Error ? error.message : 'Bluetooth failed.';
  }
}

/**
 * POST /bluetooth/pair-phone/pick: answered once the pick is taken (or refused). The pairing itself waits for the phone
 * and shows in the status.
 */
async function postPick(
  request: IncomingMessage,
  response: ServerResponse,
  phonePairing: Deps['phonePairing']
): Promise<void> {
  const address = parseAddress(((await parseJsonBody(request)) as { address?: unknown } | null)?.address);
  if (!address) {
    response.writeHead(400).end();
    return;
  }
  const refused = await Promise.race([
    refusalOf(phonePairing.pick(address)),
    new Promise<null>(resolve => {
      setTimeout(() => {
        resolve(null);
      }, PICK_ANSWER_MS);
    })
  ]);
  if (refused) sendJson(response, 409, { error: refused });
  else response.writeHead(204).end();
}

async function post(request: IncomingMessage, response: ServerResponse, deps: Deps): Promise<void> {
  const url = request.url ?? '';
  const action = POST_ACTIONS[url];
  let status = 204;
  switch (url) {
    case '/heartbeat': {
      deps.heartbeat();
      break;
    }
    case '/health/report/ack': {
      status = await ackStatus(request, deps);
      break;
    }
    case '/log':
    case '/audio/route': {
      if (!(await wasAccepted(url, request, deps))) status = 400;
      break;
    }
    case '/audio/volume': {
      status = await volumeStatus(request, deps);
      break;
    }
    case '/display/brightness': {
      status = await brightnessStatus(request, deps);
      break;
    }
    case '/clock/timezone': {
      status = await timezoneStatus(request, deps);
      break;
    }
    case '/setup/finish': {
      status = await setupFinishStatus(request, deps);
      break;
    }
    case '/soloist/person': {
      await postSoloistPerson(request, response, deps);
      return;
    }
    case '/soloist/stop': {
      await deps.stopSoloist();
      break;
    }
    case '/lights/config':
    case '/lights/set':
    case '/lights/sign-in':
    case '/lights/sign-out': {
      await postLights(url, request, response, deps);
      return;
    }
    case '/sonos/play':
    case '/sonos/control':
    case '/sonos/volume':
    case '/sonos/stream':
    case '/sonos/join':
    case '/sonos/leave':
    case '/sonos/move': {
      await postSonos(request, response, deps);
      return;
    }
    case '/bluetooth/monitor': {
      const body = (await parseJsonBody(request)) as { verbose?: unknown } | null;
      if (typeof body?.verbose === 'boolean') deps.bluetoothMonitor.setVerbose(body.verbose);
      else status = 400;
      break;
    }
    case '/bluetooth/presence': {
      status = await presenceStatus(request, deps);
      break;
    }
    case '/bluetooth/pair-phone': {
      try {
        await deps.phonePairing.start();
      } catch (error) {
        sendJson(response, 503, { error: error instanceof Error ? error.message : 'Bluetooth failed.' });
        return;
      }
      break;
    }
    case '/bluetooth/pair-phone/pick': {
      await postPick(request, response, deps.phonePairing);
      return;
    }
    case '/bluetooth/pair-phone/stop': {
      await deps.phonePairing.stop();
      break;
    }
    case '/bluetooth/scan':
    case '/bluetooth/connect':
    case '/bluetooth/remove': {
      await postBluetooth(url, request, response, deps);
      return;
    }
    default: {
      if (action) await deps.perform(action);
      else status = 404;
    }
  }
  response.writeHead(status).end();
}

const sendJson = (response: ServerResponse, status: number, body: unknown): void => {
  response.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(body));
};

/** The version an image Pi installed and has not tried yet, which waits for a restart. */
async function installedUpdate(): Promise<string | null> {
  const { pending } = await readState({ readText });
  return pending && !pending.tried ? pending.version : null;
}

async function listNetworks(response: ServerResponse, wifi: Wifi): Promise<void> {
  try {
    sendJson(response, 200, { networks: await wifi.scan() });
  } catch (error) {
    // nmcli.ts rejects with a message that is safe to show.
    sendJson(response, 503, { error: error instanceof Error ? error.message : String(error) });
  }
}

/** GET /lyrics: the app's origin only, since each request makes the Pi call out to the lyrics sources. */
async function getLyrics(
  request: IncomingMessage,
  response: ServerResponse,
  origin: string,
  deps: Deps
): Promise<void> {
  const query = parseLyricsQuery(new URL(request.url ?? '', LOCAL_ORIGIN).searchParams);
  if (!isFromApp(request, origin)) {
    response.writeHead(403).end();
  } else if (query) {
    // The app hangs up when it moves on to another song; the lookup then stops asking the sources.
    const gone = new AbortController();
    response.once('close', () => {
      gone.abort();
    });
    try {
      const hit = await deps.lyrics(query, gone.signal);
      if (hit) sendJson(response, 200, hit);
      else response.writeHead(404).end();
    } catch {
      if (!gone.signal.aborted) response.writeHead(502).end();
    }
  } else {
    response.writeHead(400).end();
  }
}

/** An error with the messages of its causes after it, so the journal says why and not only what failed. */
function describeError(error: unknown): string {
  const messages: string[] = [];
  let current = error;
  while (current instanceof Error && messages.length < 5) {
    messages.push(current.message);
    current = current.cause;
  }
  if (typeof current === 'string') messages.push(current);
  return messages.join(': ');
}

/** POST /wifi/connect: joins the network, or null for a bad request. */
const joinWifi = (body: unknown, wifi: Wifi): Promise<ConnectResult> | null => {
  const join = parseConnectRequest(body);
  return join ? wifi.connect(join) : null;
};

/** POST /wifi/forget: forgets the network, or null for a bad request. */
const forgetWifi = (body: unknown, wifi: Wifi): Promise<ConnectResult> | null => {
  const ssid = parseForgetRequest(body);
  return ssid === null ? null : wifi.forget(ssid);
};

/** The POSTs only the copy of the app this service serves may make: the Wi-Fi ones, and the registry's. */
const LOCAL_POSTS = new Set(['/wifi/connect', '/wifi/forget', '/wifi/hotspot', '/wifi/hotspot/stop', '/registry']);

/**
 * POST /registry: keeps the app's identity on countdown-server when that server is the production registry, which the
 * updater asks for the Pi's channel. Only the copy of the app this service serves, never a hosted one. With the identity
 * kept, the Pi can join the owner's tailnet (kiosk-tailscale-join.service, as root, which reads the identity itself).
 */
async function postRegistry(
  request: IncomingMessage,
  response: ServerResponse,
  origin: string,
  deps: Deps
): Promise<void> {
  if (origin !== LOCAL_ORIGIN || request.headers.origin !== LOCAL_ORIGIN) {
    response.writeHead(403).end();
    return;
  }
  const handed = parseHandedIdentity(await parseJsonBody(request));
  if (!handed) {
    response.writeHead(400).end();
    return;
  }
  if (handed.api !== REGISTRY_API) {
    response.writeHead(409).end();
    return;
  }
  await deps.registry.save(handed.identity);
  try {
    await deps.perform('tailscale-join');
  } catch (error) {
    // The identity is kept all the same; the next network connection starts the join again (50-kiosk-online).
    console.warn(`registry: could not start kiosk-tailscale-join.service: ${describeError(error)}`);
  }
  response.writeHead(204).end();
}

/** The other POSTs: POST /csp-report checks the origin itself, and the rest answer the app's origin only. */
async function postChecked(
  request: IncomingMessage,
  response: ServerResponse,
  origin: string,
  deps: Deps
): Promise<void> {
  if (request.url === '/csp-report') await postCspReport(request, response, origin, deps);
  else if (isFromApp(request, origin)) await post(request, response, deps);
  else response.writeHead(403).end();
}

/** One of LOCAL_POSTS. */
function postLocal(request: IncomingMessage, response: ServerResponse, origin: string, deps: Deps): Promise<void> {
  return request.url === '/registry'
    ? postRegistry(request, response, origin, deps)
    : postWifi(request, response, origin, deps);
}

/** The Wi-Fi POSTs: the app's origin only, since each changes the network or the radio. */
async function postWifi(request: IncomingMessage, response: ServerResponse, origin: string, deps: Deps): Promise<void> {
  const { wifi } = deps;
  // Only the copy of the app this service serves changes the network, never a page from elsewhere, so a hosted app
  // origin (kiosk_app_origin before the move to the Pi) cannot.
  if (origin !== LOCAL_ORIGIN || request.headers.origin !== LOCAL_ORIGIN) {
    response.writeHead(403).end();
    return;
  }
  if (request.url === '/wifi/hotspot') {
    try {
      sendJson(response, 200, await deps.hotspot.start());
    } catch (error) {
      console.warn(`wifi: hotspot did not start: ${describeError(error)}`);
      const message = error instanceof HotspotError ? error.message : 'The hotspot could not be started.';
      sendJson(response, 503, { error: message });
    }
    return;
  }
  if (request.url === '/wifi/hotspot/stop') {
    await deps.hotspot.stop();
    response.writeHead(204).end();
    return;
  }
  const body = await parseJsonBody(request);
  const answer = request.url === '/wifi/forget' ? forgetWifi(body, wifi) : joinWifi(body, wifi);
  const result = await answer;
  if (result) sendJson(response, 200, result);
  else response.writeHead(400).end();
}

async function get(url: string, response: ServerResponse, deps: Deps, isApp: boolean): Promise<void> {
  switch (url) {
    case '/wifi/status': {
      // The name of the home network is for the app's settings, not for any page that asks.
      if (isApp) sendJson(response, 200, { ssid: await deps.wifi.current(), address: deps.wifi.address() });
      else response.writeHead(403).end();

      break;
    }
    case '/wifi/saved': {
      // Like the network it is on, the networks the Pi keeps are for the app's settings only.
      if (isApp) sendJson(response, 200, { networks: await deps.wifi.saved() });
      else response.writeHead(403).end();

      break;
    }
    case '/speakers': {
      const graph = await deps.graph();
      sendJson(response, 200, {
        speakers: speakerNames(graph),
        volumes: speakerVolumes(graph),
        outputs: speakerOutputs(graph)
      });

      break;
    }
    case '/wifi/hotspot': {
      sendJson(response, 200, deps.hotspot.status());

      break;
    }
    case '/health': {
      sendJson(response, 200, { heartbeatAgeMs: deps.heartbeatAge() });

      break;
    }
    case '/setup': {
      sendJson(response, 200, { deviceId: await deps.setupDone() });

      break;
    }
    case '/screen': {
      const screen = await deps.screen();
      if (screen) sendJson(response, 200, screen);
      else response.writeHead(503).end();

      break;
    }
    default: {
      const file = await deps.app(url);
      if (file) {
        response
          .writeHead(200, { ...file.headers, 'Content-Type': file.type, 'Cache-Control': file.cache })
          .end(file.body);
      } else {
        response.writeHead(404).end();
      }
    }
  }
}

/**
 * Whether the request came from a page on the app's origin. A cross-origin request names its origin; when the app is the
 * copy this service serves itself (LOCAL_ORIGIN), its GETs are same-origin, and Chromium sends no Origin with those, only
 * Sec-Fetch-Site, which no page can set.
 */
export function isFromApp(request: IncomingMessage, origin: string): boolean {
  return request.headers.origin === undefined
    ? origin === LOCAL_ORIGIN && request.headers['sec-fetch-site'] === 'same-origin'
    : request.headers.origin === origin;
}

/**
 * The handover (handover.ts). Only the hosted app may hand its data over (POST /handover), and only the local copy may
 * take it (GET /handover) and have it deleted (POST /handover/done).
 */
async function handleHandover(
  request: IncomingMessage,
  response: ServerResponse,
  origin: string,
  store: HandoverStore
): Promise<void> {
  const isLocal = origin === LOCAL_ORIGIN && isFromApp(request, origin);
  if (request.method === 'POST' && request.url === '/handover') {
    if (origin === LOCAL_ORIGIN || request.headers.origin !== origin) {
      response.writeHead(403).end();
      return;
    }
    const handover = parseHandover(await parseJsonBody(request, MAX_HANDOVER));
    if (handover) await store.save(handover);
    response.writeHead(handover ? 204 : 400).end();
  } else if (!isLocal) {
    response.writeHead(403).end();
  } else if (request.method === 'GET') {
    const handover = await store.read();
    if (handover) sendJson(response, 200, { items: handover });
    else response.writeHead(404).end();
  } else {
    await store.remove();
    response.writeHead(204).end();
  }
}

const FRAME_BOUNDARY = 'frame';

/** GET /camera/stream: sends the camera's frames until the app goes away or the camera stops. */
async function streamCamera(response: ServerResponse, deps: Deps, mode: CameraMode): Promise<void> {
  if (!(await deps.camera.available())) {
    response.writeHead(404).end();
    return;
  }
  if (response.writableEnded || response.destroyed) return;
  response.writeHead(200, {
    'Content-Type': `multipart/x-mixed-replace; boundary=${FRAME_BOUNDARY}`,
    'Cache-Control': 'no-store'
  });
  // The page learns that the stream is open before the first frame comes.
  response.flushHeaders();
  const stop = deps.camera.watch(
    {
      frame: jpeg => {
        // A page that is behind gets the next frame instead of a queue of old ones, and an ended stream none.
        if (response.writableNeedDrain || response.writableEnded) return;
        response.write(`--${FRAME_BOUNDARY}\r\nContent-Type: image/jpeg\r\nContent-Length: ${jpeg.length}\r\n\r\n`);
        response.write(jpeg);
        response.write('\r\n');
      },
      end: () => {
        response.end();
      }
    },
    mode
  );
  response.once('close', stop);
}

/** The GETs that answer the app's origin only (they make the Pi call out), and the rest (get). */
async function handleGet(
  request: IncomingMessage,
  response: ServerResponse,
  origin: string,
  deps: Deps
): Promise<void> {
  const url = request.url ?? '';
  if (url.startsWith('/lyrics?')) {
    await getLyrics(request, response, origin, deps);
    return;
  }
  // The login's way back is a page navigation from Home Assistant, so it has no origin to check: its state is checked.
  if (url === LIGHTS_CALLBACK || url.startsWith(`${LIGHTS_CALLBACK}?`)) {
    await finishLightsSignIn(url, response, origin, deps);
    return;
  }
  const appOnly = appOnlyGet(url, request, response, deps);
  if (!appOnly) await get(url, response, deps, isFromApp(request, origin));
  else if (isFromApp(request, origin)) await appOnly();
  else response.writeHead(403).end();
}

/** The GETs only the app's origin may make, as the work that answers one; null for any other URL. */
function appOnlyGet(
  url: string,
  request: IncomingMessage,
  response: ServerResponse,
  deps: Deps
): (() => Promise<void>) | null {
  if (url === '/bluetooth/devices') return () => sendDevices(response, () => deps.bluetooth.list());
  if (url === '/bluetooth/monitor') return () => sendMonitor(response, deps);
  // The Pi's version and its update's journal lines are for the app to report, not for any page that asks.
  if (url === '/health/report') {
    return async () => {
      sendJson(response, 200, await deps.healthReport.read());
    };
  }
  // Following the speakers opens a listening port on the home network, so only the app may ask.
  if (url === '/sonos/events') {
    return () => {
      streamSonosEvents(response, deps);
      return Promise.resolve();
    };
  }
  // The lights are the household's, and following them keeps a connection to Home Assistant open.
  if (url === '/lights') {
    return () => {
      sendJson(response, 200, deps.lights.status());
      return Promise.resolve();
    };
  }
  if (url === '/lights/events') {
    return () => {
      streamLights(response, deps);
      return Promise.resolve();
    };
  }
  // What the camera sees is for the app's Wi-Fi settings, not for any page that asks.
  if (url === '/camera') {
    return async () => {
      sendJson(response, 200, { available: await deps.camera.available() });
    };
  }
  // Whether the Pi is on the owner's tailnet is for the debug console, not for any page that asks.
  if (url === '/tailscale/status') {
    return async () => {
      sendJson(response, 200, { state: await deps.tailscale() });
    };
  }
  if (url === '/camera/stream') return () => streamCamera(response, deps, 'scan');
  if (url === '/camera/stream?mode=clip') return () => streamCamera(response, deps, 'clip');
  // The access points around the Pi say where it is, so only the app may ask (Settings > Wi-Fi and the setup wizard).
  if (url === '/wifi/networks') return () => listNetworks(response, deps.wifi);
  // What the Pi runs and has installed is for the app's update offer, not for any page that asks.
  if (url === '/update/status') {
    return async () => {
      sendJson(response, 200, await deps.updates.status());
    };
  }
  // Each makes the Pi talk to the speakers on the home network, so only the app may ask.
  if (/^\/sonos\/(groups|now|art|stream)(\?|$)/.test(url)) return () => getSonos(request, response, deps);
  return null;
}

export function handleRequest(origin: string, deps: Deps) {
  return async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
    response.setHeader('X-Content-Type-Options', 'nosniff');
    // A request that did not come in on this machine's own address came over the setup hotspot, whose password anyone
    // nearby may be given: it gets the hotspot's page (hotspot-portal.ts) and nothing of the kiosk's own requests, whatever its Origin says.
    if (!isLoopback(request.socket.localAddress)) {
      await deps.hotspot.handlePortal(request, response);
      return;
    }
    response.setHeader('Access-Control-Allow-Origin', origin);
    response.setHeader('Access-Control-Allow-Methods', 'GET, POST');
    response.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    // Chromium asks before a public page reads from this machine (Private Network Access).
    response.setHeader('Access-Control-Allow-Private-Network', 'true');
    response.setHeader('Cache-Control', 'no-store');
    try {
      if (request.method === 'OPTIONS') {
        response.writeHead(204).end();
      } else if (
        (request.method === 'GET' && request.url === '/handover') ||
        (request.method === 'POST' && (request.url === '/handover' || request.url === '/handover/done'))
      ) {
        await handleHandover(request, response, origin, deps.handover);
      } else if (request.method === 'GET') {
        await handleGet(request, response, origin, deps);
      } else if (request.method === 'POST' && LOCAL_POSTS.has(request.url ?? '')) {
        await postLocal(request, response, origin, deps);
      } else if (request.method === 'POST') {
        await postChecked(request, response, origin, deps);
      } else {
        response.writeHead(404).end();
      }
    } catch (error) {
      if (response.headersSent) {
        // A stream that had begun (events, the camera) cannot take a status any more: it is broken off instead, so
        // the error does not escape the handler and end the service.
        const path = (request.url ?? '').split('?', 1)[0];
        console.warn(`${request.method ?? ''} ${path ?? ''} broke off: ${describeError(error)}`);
        response.destroy();
      } else if (error instanceof BodyError) {
        response.writeHead(error.status).end();
      } else {
        response.writeHead(503, { 'Content-Type': 'text/plain' }).end(String(error));
      }
    }
  };
}

/** Runs `step` every `delayMs` after the last one settled, so a slow one never overlaps the next; stops on the call. */
export function repeatAfter(step: () => Promise<unknown>, delayMs: number): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let isStopped = false;
  const next = () => {
    if (isStopped) return;
    timer = setTimeout(() => {
      void step()
        .catch((error: unknown) => {
          console.warn(String(error));
        })
        .finally(next);
    }, delayMs);
  };
  next();
  return () => {
    isStopped = true;
    clearTimeout(timer);
  };
}

/** Names the kiosk in Bluetooth, trying again once 30 s later in case BlueZ was still starting. */
function nameKioskOnStart(monitor: { note: (message: string) => void }, retryMs = 30_000): void {
  const attempt = async (isLast: boolean) => {
    try {
      await nameKiosk();
      monitor.note(`Bluetooth name: ${KIOSK_LABEL}`);
    } catch (error) {
      if (isLast) monitor.note(`Could not set the Bluetooth name: ${String(error)}`);
      else setTimeout(() => void attempt(true), retryMs);
    }
  };
  void attempt(false);
}

export function serveSpeakers(
  origin: string,
  deps: Pick<Deps, 'graph' | 'route' | 'setVolume' | 'wifi'> & {
    /** Where "Pair my phone" notes the phones it paired. */
    phonesFile: string;
    /** The web app's folder (KIOSK_APP_DIR), or '' for none. */
    appFolder: string;
    /** Where the hosted app's saved data waits for the local copy (handover.ts). */
    handoverFile: string;
    /** Where the Pi's identity on the production registry is kept (registry.ts). */
    registryFile: string;
    /** The folder that holds Soloist's data folder for each person (soloist.ts). */
    soloistStateDir: string;
    /** The kiosk's name (kiosk-name.ts): Soloist goes by it in Spotify Connect, and the app is given it in its page. */
    kioskName: string;
    /** Where the sign-in to Home Assistant is kept (home-assistant.ts). */
    lightsSessionFile: string;
    /** Where the time of the last failure reported is kept (health-report.ts). */
    healthReportedFile: string;
    /** Where the device that finished its setup is kept (setup-done.ts). */
    setupDoneFile: string;
    /** Gets what to stop before the service ends: the setup hotspot and the tablet's stream. */
    onShutdown?: (stop: () => Promise<void>) => void;
  },
  update?: Update
): Server {
  const updates = {
    status: async () => {
      const rauc = await raucOverDbus();
      try {
        return await updateStatus(updateIO(rauc));
      } finally {
        await rauc.close();
      }
    }
  };
  const runAnUpdate: Update = update ?? ((send, signal) => runUpdate(send, signal, installedUpdate));
  const reported = reportedFile(deps.healthReportedFile);
  const setupDone = setupDoneFile(deps.setupDoneFile);
  let lastBeat: number | null = null;
  const watchdog = new Watchdog({
    now: monotonicNow,
    chromiumPid: () => chromiumPid(),
    stop: pid => stopChromium(pid),
    log: message => {
      console.warn(message);
    }
  });
  repeatAfter(() => watchdog.check(), CHECK_MS);
  const heartbeat = () => {
    lastBeat = monotonicNow();
    watchdog.beat();
  };
  const bluetooth = new Bluetooth();
  void bluetooth.switchOn().then(isOn => {
    if (!isOn) console.warn('Bluetooth: could not turn the adapter on');
  });
  const bluetoothMonitor = new BluetoothMonitor();
  nameKioskOnStart(bluetoothMonitor);
  const presence = new Presence({
    phones: () => readPhones(deps.phonesFile),
    devices: async () => (await bluetoothMonitor.snapshot()).devices,
    scan: signal => scanLe(signal),
    isAnswering: address => isAnsweringPing(address),
    log: message => {
      bluetoothMonitor.note(message);
    }
  });
  presence.start();
  const lights = new Lights({
    store: sessionFile(deps.lightsSessionFile),
    follow: followEntities(),
    call: callService()
  });
  const soloist = new SoloistBridge();
  const soloistPlayer = new SoloistPlayer({
    stateDir: deps.soloistStateDir,
    deviceName: deps.kioskName,
    onDeviceId: id => {
      soloist.setDeviceId(id);
    }
  });
  const streamPort = Number(process.env['SONOS_STREAM_PORT']) || DEFAULT_STREAM_PORT;
  const tabletStream = serveTabletStream(streamPort);
  const hotspot = new Hotspot({
    listen: host => listenForHotspot(server, host),
    scan: () => deps.wifi.scan(),
    connect: request => deps.wifi.connect(request)
  });
  deps.onShutdown?.(async () => {
    tabletStream.close();
    const { state } = hotspot.status();
    if (state === 'running' || state === 'connected') await hotspot.stop();
  });
  const streamUrl = () => {
    const address = streamAddress();
    return address ? tabletStreamUrl(address, streamPort) : null;
  };
  const handler = handleRequest(origin, {
    ...deps,
    perform,
    sonos: request => runSonosRequest(request, sonos, streamUrl),
    streamUrl,
    sonosCalls: sonos,
    sonosEvents: new SonosEventHub(libraryEvents),
    heartbeat,
    heartbeatAge: () => (lastBeat === null ? null : monotonicNow() - lastBeat),
    updates,
    log: journalLog(),
    cspLog: journalLog(undefined, monotonicNow, 'csp'),
    healthReport: {
      read: () =>
        readHealthReport({
          history: () => updateHistory({ readText }),
          journal: updateJournal,
          reported: reported.read
        }),
      ack: reported.write
    },
    app: appFiles(deps.appFolder, deps.kioskName),
    handover: handoverFile(deps.handoverFile),
    registry: { save: registryFile(deps.registryFile).write },
    setupDone: setupDone.read,
    tailscale: () => tailscaleState(runCommand),
    lyrics: lyricsLookup(),
    bluetooth,
    bluetoothMonitor,
    presence,
    camera: new Camera(),
    screen: () => screenInfo(),
    setBrightness: (percent, isFaded) => setBrightness(percent, undefined, isFaded ? FADE_MS : 0),
    setTimezone: async zone => {
      const result = await setTimezone(zone);
      if (result === 'changed') {
        console.log(`The time zone is now ${zone}: restarting the session`);
        // After the answer: the restart ends the page that asked.
        setTimeout(() => void restartSession(), SESSION_RESTART_DELAY_MS);
      }
      return result;
    },
    finishSetup: async (zone, deviceId) => {
      if (deviceId !== null) await setupDone.write(deviceId);
      const result = zone === null ? 'none' : await setTimezone(zone);
      if (result !== 'unknown') {
        const zoneNote = zone ? ` (time zone ${zone})` : '';
        console.log(`The setup is finished${zoneNote}: restarting the session`);
        // After the answer: the restart ends the page that asked.
        setTimeout(() => void restartSession(), SESSION_RESTART_DELAY_MS);
      }
      return result;
    },
    soloist: request => soloistPlayer.play(request),
    stopSoloist: () => soloistPlayer.stop(),
    lights: {
      configure: request => lights.configure(request),
      status: () => lights.status(),
      add: listener => lights.add(listener),
      set: request => lights.set(request),
      startSignIn: () => {
        // The login is this service's own, so it comes back here whichever origin the app is served from.
        const url = lights.startSignIn({
          clientId: `${LOCAL_ORIGIN}/`,
          redirectUri: `${LOCAL_ORIGIN}${LIGHTS_CALLBACK}`
        });
        // The browser now leaves the app for Home Assistant's pages, which send no heartbeats.
        if (url !== null) watchdog.away(SIGN_IN_MS);
        return url;
      },
      finishSignIn: (state, code) => lights.finishSignIn(state, code),
      signOut: () => lights.signOut()
    },
    phonePairing: new PhonePairing({
      discover: onCode => discoverPhones(onCode),
      nearby: () => bluetoothMonitor.nearbyNamed(),
      disconnect: address => bluetooth.disconnect(address),
      save: phone => savePhone(deps.phonesFile, phone),
      forget: address => forgetPhone(deps.phonesFile, address),
      log: message => {
        bluetoothMonitor.note(message);
      }
    }),
    hotspot
  });
  const server = createServer((request, response) => void handler(request, response));
  attachUpdateSocket(server, origin, runAnUpdate, {
    [SOLOIST_PATH]: connection => {
      soloist.add(connection);
    }
  });
  return server.listen(SPEAKERS_PORT, '127.0.0.1');
}
