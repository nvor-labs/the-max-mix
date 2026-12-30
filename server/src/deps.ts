// What the requests to the kiosk's service are answered with, which server.ts makes and tests fake.
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { GuideReply } from '../../shared/src/guide.ts';
import type { Action } from './actions.ts';
import type { AppFile } from './app-files.ts';
import type { AppLog } from './app-log.ts';
import type { MonitorSnapshot } from './bluetooth-monitor.ts';
import type { BluetoothDevice, ConnectResult as BluetoothConnectResult } from './bluetooth.ts';
import type { CameraMode, Viewer } from './camera.ts';
import type { Turn } from './claude/guide.ts';
import type { HandoverStore } from './handover.ts';
import type { HealthReport, HealthState, HealthTaken } from './health-report.ts';
import type { HotspotInfo, HotspotStatus } from './hotspot.ts';
import type { UpdateStatus } from './image-update.ts';
import type { ConfigRequest, LightsStatus, SetRequest, SetResult } from './lights.ts';
import type { LyricsQuery } from './lyrics-sources.ts';
import type { LyricsHit } from './lyrics.ts';
import type { ConnectRequest, ConnectResult, Network } from './nmcli.ts';
import type { PairingStatus } from './phone-pairing.ts';
import type { Choice, Graph } from './pipewire.ts';
import type { PopupStatus } from './popup.ts';
import type { PresenceStatus } from './presence.ts';
import type { RegistryIdentity } from './registry.ts';
import type { OAuthRoutesStore } from './routes/oauth.ts';
import type { ScreenInfo } from './screen.ts';
import type { SoloistRequest, SoloistState } from './soloist.ts';
import type { SonosChange } from './sonos-events.ts';
import type { SonosOperations, SonosRequest } from './sonos.ts';
import type { CodeKey, LoginKind, LoginTyped } from './spotify-login.ts';
import type { TailscaleState } from './tailscale.ts';
import type { TestSetup } from './test-setup.ts';
import type { TimezoneResult } from './timezone.ts';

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
  /** The health report, and keeping what a taken one carried: a failure, and how far its errors went (health-report.ts). */
  healthReport: {
    read: () => Promise<HealthReport>;
    state: () => Promise<HealthState>;
    ack: (taken: HealthTaken) => Promise<void>;
  };
  log: (entry: AppLog) => void;
  /** Writes a Content-Security-Policy violation to the journal (POST /csp-report). */
  cspLog: (entry: AppLog) => void;
  wifi: Wifi;
  /** The app's saved data on its way from the hosted app to the local copy (handover.ts). */
  handover: HandoverStore;
  /** Keeps the Pi's identity on the production registry, for the updater (registry.ts). */
  registry: { save: (identity: RegistryIdentity) => Promise<void> };
  /** The screen's OAuth client on each countdown-server, and its tokens (oauth-client.ts). */
  oauth: OAuthRoutesStore;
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
  /** The kiosk's camera, on a ribbon cable or USB (camera.ts). */
  camera: { available: () => Promise<boolean>; watch: (viewer: Viewer, mode?: CameraMode) => () => void };
  /** The screen's size and whether its brightness can be set, for registering with countdown-server; null for none. */
  screen: () => Promise<ScreenInfo | null>;
  /** Which Pi it is (serial.ts), for registering too; null when it can't be read. */
  serial: () => Promise<string | null>;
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
  /** Keeps whether Claude guides the setup (claude-setup.ts). */
  setClaudeSetup: (isOn: boolean) => Promise<void>;
  /** The owner's setup, kept for testing the setup wizard (test-setup.ts). */
  testSetup: Pick<TestSetup, 'state' | 'setOn' | 'save' | 'restore' | 'done'>;
  /** The device that finished its setup on this Pi (setup-done.ts), or null when none has. */
  setupDone: () => Promise<string | null>;
  /** Runs Spotify Soloist for the person asked for, with their own key (soloist.ts). */
  soloist: (request: SoloistRequest) => Promise<SoloistState>;
  /** Stops Spotify Soloist until someone is asked for again. */
  stopSoloist: () => Promise<void>;
  /** Deletes the Spotify session Soloist keeps for the person, stopping it first if it plays for them. */
  forgetSoloist: (person: string) => Promise<void>;
  /** Claude, who guides the person through the setup (claude/guide.ts); rejects with a GuideError. */
  claude: { turn: (turn: Turn) => Promise<GuideReply> };
  /** Saves the kiosk's Soloist key on countdown-server (soloist-key.ts). */
  saveSoloistKey: (device: Turn['device'], key: string) => Promise<'saved' | 'failed'>;
  /** Takes the Spotify email or login code the owner's phone left on countdown-server (spotify-login.ts), or null. */
  takeSpotifyLogin: (device: Turn['device'], kind: LoginKind) => Promise<string | null>;
  /** The window over the kiosk's page that the setup signs in to Spotify and gets the Soloist key in (popup.ts). */
  popup: {
    open: (url: string) => Promise<void>;
    close: () => Promise<void>;
    status: () => Promise<PopupStatus | null>;
    /** The Soloist key its surfaced page shows, or null. */
    soloistKey: () => Promise<string | null>;
    /** The Soloist key read off the dashboard in a background page, with nothing shown, or null (popup.ts). */
    soloistKeyInBackground: () => Promise<string | null>;
    /** Types the email or the code `take` has into Spotify's login page, if the window shows its box (popup.ts). */
    typeSpotifyLogin: (take: (kind: LoginKind) => Promise<string | null>) => Promise<LoginTyped>;
    /** Presses a number key in Spotify's box for the code; false when the window shows none. */
    pressSpotifyCodeKey: (key: CodeKey) => Promise<boolean>;
  };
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
export interface Wifi {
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
