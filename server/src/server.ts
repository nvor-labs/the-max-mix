// The kiosk's local service for the app, on 127.0.0.1 only: the parts that do the work, and the server they answer
// through. requests.ts finds what answers a request; each area's requests are listed with the code that answers them, in
// routes/.
//   WS   /power/update      run kiosk-update.service (check, install anything newer in the background, offer the
//                           restart) and stream its journal, RAUC's progress among it (update-socket.ts, update.ts)
//   WS   /soloist           Spotify Soloist's events, and the app's commands to it (soloist-socket.ts)
import { createServer } from 'node:http';
import type { Server } from 'node:http';
import { perform } from './actions.ts';
import { appFiles } from './app-files.ts';
import { journalLog } from './app-log.ts';
import { FADE_MS, setBrightness } from './backlight.ts';
import { BluetoothMonitor } from './bluetooth-monitor.ts';
import { Bluetooth } from './bluetooth.ts';
import { Camera } from './camera.ts';
import { isAnsweringPing } from './classic-ping.ts';
import { claudeThroughServer, Guide } from './claude/guide.ts';
import { readPage } from './claude/page.ts';
import { claudeSetupFile } from './claude-setup.ts';
import type { Deps } from './deps.ts';
import { deviceAuth } from './device-auth.ts';
import { handoverFile } from './handover.ts';
import { errorJournal, readHealthReport, readHealthState, reportedFile, updateJournal } from './health-report.ts';
import type { HealthSources } from './health-report.ts';
import { callService, followEntities, sessionFile } from './home-assistant.ts';
import { listenForHotspot } from './hotspot-portal.ts';
import { Hotspot } from './hotspot.ts';
import { describeError, LOCAL_ORIGIN, SPEAKERS_PORT } from './http.ts';
import { readText, updateIO } from './image-update-io.ts';
import { history as updateHistory, readState, status as updateStatus } from './image-update.ts';
import { KIOSK_LABEL } from './kiosk-name.ts';
import { Lights, SIGN_IN_MS } from './lights.ts';
import { lyricsLookup } from './lyrics.ts';
import type { ConnectRequest } from './nmcli.ts';
import { oauthClients } from './oauth-client.ts';
import { discoverPhones, nameKiosk } from './phone-discovery.ts';
import { forgetPhone, PhonePairing, readPhones, savePhone } from './phone-pairing.ts';
import { Popup } from './popup.ts';
import { Presence, scanLe } from './presence.ts';
import { raucOverDbus } from './rauc.ts';
import { registryFile, registryId } from './registry.ts';
import { handleRequest } from './requests.ts';
import { LIGHTS_CALLBACK } from './routes/lights.ts';
import { runCommand } from './run-command.ts';
import { screenInfo } from './screen.ts';
import { readSerial } from './serial.ts';
import { setupDoneFile } from './setup-done.ts';
import { saveSoloistKey } from './soloist-key.ts';
import { SOLOIST_PATH, SoloistBridge } from './soloist-socket.ts';
import { SoloistPlayer } from './soloist.ts';
import { SonosEventHub } from './sonos-events.ts';
import { libraryEvents } from './sonos-library.ts';
import { runSonosRequest, sonos } from './sonos.ts';
import { takeLogin } from './spotify-login.ts';
import { DEFAULT_STREAM_PORT, serveTabletStream, streamAddress, tabletStreamUrl } from './tablet-stream.ts';
import { tailscaleNode, tailscaleState } from './tailscale.ts';
import { testSetup } from './test-setup.ts';
import { setTimezone } from './timezone.ts';
import { attachUpdateSocket } from './update-socket.ts';
import type { Update } from './update-socket.ts';
import { runUpdate } from './update.ts';
import { readUnderVoltage, readVitals } from './vitals.ts';
import { CHECK_MS, chromiumPid, monotonicNow, stopChromium, Watchdog } from './watchdog.ts';

/** How long after a new time zone the session restarts, so the app hears its answer first. */
const SESSION_RESTART_DELAY_MS = 1000;

/** Restarts labwc and Chromium (kiosk.service), which read the time zone as they start. */
async function restartSession(): Promise<void> {
  try {
    await perform('session');
  } catch (error) {
    console.warn(`Could not restart the session: ${String(error)}`);
  }
}

/** The version an image Pi installed and has not tried yet, which waits for a restart. */
async function installedUpdate(): Promise<string | null> {
  const { pending } = await readState({ readText });
  return pending && !pending.tried ? pending.version : null;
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
    /** Where the screen's OAuth client on each countdown-server is kept (oauth-client.ts). */
    oauthClientFile: string;
    /** The folder that holds Soloist's data folder for each person (soloist.ts). */
    soloistStateDir: string;
    /** The kiosk's name (kiosk-name.ts): Soloist goes by it in Spotify Connect, and the app is given it in its page. */
    kioskName: string;
    /** Where the sign-in to Home Assistant is kept (home-assistant.ts). */
    lightsSessionFile: string;
    /** Where the time of the last failure reported is kept (health-report.ts). */
    healthReportedFile: string;
    /** Where the journal cursor of the last error reported is kept (health-report.ts). */
    healthErrorsFile: string;
    /** Where the device that finished its setup is kept (setup-done.ts). */
    setupDoneFile: string;
    /** Where it is kept whether Claude guides the setup (claude-setup.ts). */
    claudeSetupFile: string;
    /** Where a setup is kept for testing the setup wizard (test-setup.ts), and that one is being put back. */
    testSetupFile: string;
    testRestoreFile: string;
    /** The Wi-Fi the Pi is on, with its password (Nmcli.joined), to keep with it. */
    joinedWifi: () => Promise<ConnectRequest | null>;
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
  const errorsSent = reportedFile(deps.healthErrorsFile);
  const startedAt = Date.now();
  const setupDone = setupDoneFile(deps.setupDoneFile);
  const claudeSetup = claudeSetupFile(deps.claudeSetupFile);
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
  const bluetooth = new Bluetooth(undefined, isBusy => {
    presence.pause(isBusy);
  });
  void bluetooth.switchOn().then(isOn => {
    if (!isOn) console.warn('Bluetooth: could not turn the adapter on');
  });
  const oauth = oauthClients({ file: deps.oauthClientFile });
  const lights = new Lights({
    store: sessionFile(deps.lightsSessionFile),
    follow: followEntities(),
    call: callService(),
    getBearerToken: oauth.getBearerToken
  });
  const claudeAuth = deviceAuth({
    getBearerToken: oauth.getBearerToken,
    onFallback: line => {
      console.warn(`Claude: ${line}`);
    }
  });
  const popup = new Popup();
  const claude = new Guide({
    readPage: () => readPage(),
    readPopup: () => (popup.devtools === null ? Promise.resolve(null) : readPage(popup.devtools)),
    send: claudeThroughServer(claudeAuth)
  });
  const keptSetup = testSetup({
    file: deps.testSetupFile,
    markerFile: deps.testRestoreFile,
    registryFile: deps.registryFile,
    phonesFile: deps.phonesFile,
    soloistStateDir: deps.soloistStateDir,
    wifi: {
      joined: deps.joinedWifi,
      isOffline: () => deps.wifi.address() === null || isHotspotUp(),
      connect: async request => {
        if (isHotspotUp()) await hotspot.stop();
        return deps.wifi.connect(request);
      }
    },
    stopSoloist: () => soloistPlayer.stop(),
    perform
  });
  const soloist = new SoloistBridge({
    onSignedIn: () => {
      const { person } = soloistPlayer;
      if (person !== null) keptSetup.signedIn(person);
    }
  });
  const soloistPlayer = new SoloistPlayer({
    keptKeys: keptSetup.keys,
    stateDir: deps.soloistStateDir,
    deviceName: deps.kioskName,
    onDeviceId: id => {
      soloist.setDeviceId(id);
    },
    getBearerToken: oauth.getBearerToken
  });
  const streamPort = Number(process.env['SONOS_STREAM_PORT']) || DEFAULT_STREAM_PORT;
  const tabletStream = serveTabletStream(streamPort);
  const hotspot = new Hotspot({
    listen: host => listenForHotspot(server, host),
    scan: () => deps.wifi.scan(),
    connect: request => deps.wifi.connect(request)
  });
  const isHotspotUp = () => ['running', 'connected'].includes(hotspot.status().state);
  deps.onShutdown?.(async () => {
    tabletStream.close();
    if (isHotspotUp()) await hotspot.stop();
  });
  const streamUrl = () => {
    const address = streamAddress();
    return address ? tabletStreamUrl(address, streamPort) : null;
  };
  const healthSources: HealthSources = {
    history: () => updateHistory({ readText }),
    journal: updateJournal,
    reported: reported.read,
    errors: errorJournal,
    errorsSent: errorsSent.read,
    startedAt,
    vitals: () => readVitals(),
    underVoltage: () => readUnderVoltage(),
    tailscale: () => tailscaleState(runCommand),
    tailscaleNode: () => tailscaleNode(runCommand),
    registryId: () => registryId(deps.registryFile),
    serial: () => readSerial()
  };
  const handler = handleRequest(origin, {
    ...deps,
    perform: async action => {
      // What changed since the last save, before a factory reset wipes it.
      if (action === 'reset') {
        try {
          await keptSetup.save({});
        } catch (error) {
          console.warn(`Kept setup: before the reset: ${describeError(error)}`);
        }
      }
      await perform(action);
    },
    testSetup: keptSetup,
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
      read: () => readHealthReport(healthSources),
      state: () => readHealthState(healthSources),
      ack: async ({ at, cursor }) => {
        if (at !== undefined) await reported.write(at);
        if (cursor !== undefined) await errorsSent.write(cursor);
      }
    },
    app: appFiles(deps.appFolder, deps.kioskName, claudeSetup.read),
    handover: handoverFile(deps.handoverFile),
    registry: { save: registryFile(deps.registryFile).write },
    oauth,
    setupDone: setupDone.read,
    setClaudeSetup: claudeSetup.write,
    tailscale: () => tailscaleState(runCommand),
    lyrics: lyricsLookup(),
    bluetooth,
    bluetoothMonitor,
    presence,
    camera: new Camera(),
    screen: () => screenInfo(),
    serial: () => readSerial(),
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
    forgetSoloist: async person => {
      await soloistPlayer.forget(person);
      keptSetup.signedOut(person);
    },
    claude,
    saveSoloistKey: (device, key) => saveSoloistKey(device, key, deviceAuth({ getBearerToken: oauth.getBearerToken })),
    takeSpotifyLogin: (device, kind) => takeLogin(device, kind, deviceAuth({ getBearerToken: oauth.getBearerToken })),
    popup,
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
