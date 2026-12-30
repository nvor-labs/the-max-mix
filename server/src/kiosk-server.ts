// The kiosk's audio routing and local service (see README.md), run as the kiosk user next to its PipeWire:
//   node kiosk-server.ts watch   the background unit. It answers the app on 127.0.0.1 (server.ts: the speakers, routing,
//                               the kiosk buttons, and the update stream), and every few seconds routes any stream Soloist opened again and
//                               any chosen speaker that came back.
import { homedir, networkInterfaces } from 'node:os';
import path from 'node:path';
import { lanAddress } from './address.ts';
import { CLAUDE_SETUP_FILE } from './claude-setup.ts';
import { useJournalPriorities } from './journal.ts';
import { KIOSK_NAME } from './kiosk-name.ts';
import { Nmcli } from './nmcli.ts';
import type { ConnectRequest } from './nmcli.ts';
import { PipeWire } from './pipewire.ts';
import { serveSpeakers } from './server.ts';
import { stopThenExit } from './shutdown.ts';
import { loadSpeakers, route, saveSpeakers, setSpeakerVolume, withNames } from './speakers.ts';
import { TEST_SETUP_FILE } from './test-setup.ts';
import { stopFollowers } from './update.ts';

useJournalPriorities();
const WATCH_MS = 2000;
const stateHome = process.env['XDG_STATE_HOME'] || path.join(homedir(), '.local', 'state');
const stateFile = path.join(stateHome, 'the-max-mix', 'speakers.json');
const phonesFile = path.join(stateHome, 'the-max-mix', 'phones.json');
const pipewire = new PipeWire();

/** NetworkManager, for the app's Settings > Wi-Fi. */
function wifi() {
  const nmcli = new Nmcli();
  return {
    scan: () => nmcli.scan(),
    current: () => nmcli.current(),
    address: () => lanAddress(networkInterfaces()),
    connect: (request: ConnectRequest) => nmcli.connect(request),
    saved: () => nmcli.saved(),
    forget: (ssid: string) => nmcli.forget(ssid)
  };
}

async function watchOnce(): Promise<void> {
  try {
    const choices = await loadSpeakers(stateFile);
    // With no speakers chosen, PipeWire's own policy decides; the route request already handed the sound back.
    if (choices.length > 0) await route(pipewire, choices);
  } catch (error) {
    console.debug(String(error));
  }
}

/** Routes every WATCH_MS, counted from the end of the last run: a slow PipeWire must not have two runs at once. */
function watchSoon(): void {
  setTimeout(() => {
    void watchOnce().finally(watchSoon);
  }, WATCH_MS);
}

if (process.argv[2] === 'watch') {
  // An update follows the journal with journalctl processes: none may outlive this service.
  process.on('exit', stopFollowers);
  const stops: (() => Promise<void>)[] = [];
  let isEnding = false;
  for (const signal of ['SIGTERM', 'SIGINT'] as const) {
    process.on(signal, () => {
      // A second signal ends it straight away.
      if (isEnding) process.exit(0);
      isEnding = true;
      void stopThenExit(
        () => Promise.all(stops.map(stop => stop())),
        () => process.exit(0)
      );
    });
  }
  watchSoon();
  serveSpeakers(process.env['KIOSK_APP_ORIGIN'] ?? '', {
    graph: () => pipewire.graph(),
    route: async choices => {
      await saveSpeakers(stateFile, withNames(await pipewire.graph(), choices));
      await route(pipewire, choices);
    },
    setVolume: (target, volume) => setSpeakerVolume(pipewire, target, volume),
    wifi: wifi(),
    phonesFile,
    appFolder: process.env['KIOSK_APP_DIR'] ?? '',
    handoverFile: path.join(stateHome, 'the-max-mix', 'handover.json'),
    registryFile: path.join(stateHome, 'the-max-mix', 'registry.json'),
    oauthClientFile: path.join(stateHome, 'the-max-mix', 'oauth-client.json'),
    soloistStateDir: path.join(stateHome, 'soloist'),
    lightsSessionFile: path.join(stateHome, 'the-max-mix', 'home-assistant.json'),
    healthReportedFile: path.join(stateHome, 'the-max-mix', 'health-reported'),
    healthErrorsFile: path.join(stateHome, 'the-max-mix', 'health-errors-sent'),
    setupDoneFile: path.join(stateHome, 'the-max-mix', 'setup-done.json'),
    claudeSetupFile: CLAUDE_SETUP_FILE,
    testSetupFile: TEST_SETUP_FILE,
    testRestoreFile: path.join(stateHome, 'the-max-mix', 'restoring'),
    joinedWifi: () => new Nmcli().joined(),
    kioskName: KIOSK_NAME,
    onShutdown: stop => {
      stops.push(stop);
    }
  });
} else {
  console.error('Usage: kiosk-server.ts watch');
  process.exit(2);
}
