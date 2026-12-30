import React from 'react';
import ReactDOM from 'react-dom/client';
import { BRAND_LABEL } from './brand';
import App from './App';
import { loadRuntimeConfig } from './config/runtimeConfig';
import { startHealthReports } from './countdown/health';
import {
  isSeedFromProdPending,
  matchIdentityToApi,
  needsSetup,
  restoreSetupDone,
  shareIdentity,
  shareOAuthClients
} from './countdown/registration';
import { seedConfigFromProduction } from './countdown/seedConfig';
import { startSoloistPerson } from './countdown/soloist';
import { startTestSetup } from './countdown/testSetup';
import { captureBrowserErrors } from './utils/debugLog';
import { installHttpLog } from './utils/httpLog';
import { startHandover, takeHandover } from './utils/handover';
import { isKiosk, piVersion } from './utils/kiosk';
import { startKioskWatch } from './utils/kioskWatch';
import './index.css';

document.title = BRAND_LABEL;

// Copies console errors and uncaught errors into the hidden debug console from the start.
captureBrowserErrors();
installHttpLog();

/** How long a start waits for production's config to be copied to beta before it opens the app anyway. */
const SEED_WAIT_MS = 10_000;

// Remembers ?kiosk=1 and the Pi version before anything can navigate away (registration returns without the query).
piVersion();
if (isKiosk()) document.documentElement.classList.add('hide-cursor');

/** What runs beside the app on a kiosk, once config.json says where countdown-server is and as whom. */
function startKioskServices(): void {
  // The hosted app hands its saved data to the Pi, for the copy the Pi serves itself (utils/handover.ts).
  startHandover();
  // The Pi runs Spotify Soloist for whoever is active, with their own key from countdown-server (countdown/soloist.ts).
  startSoloistPerson();
  // The kiosk pings countdown-server, with a failed update's logs when there is one (countdown/health.ts).
  startHealthReports();
  // The Pi's updater asks the production countdown-server for its channel as this kiosk (countdown/registration.ts).
  void shareIdentity();
  // A kiosk paired before the Pi kept its OAuth client gets it from the server and hands it over, for its tokens.
  void shareOAuthClients();
}

/** Starts the app, or the first-time setup wizard on a kiosk that hasn't been through it. */
function startApp(): void {
  const root = document.querySelector('#root');
  if (!root) throw new Error('Missing #root element');
  ReactDOM.createRoot(root).render(
    <React.StrictMode>
      <App isSettingUp={needsSetup()} />
    </React.StrictMode>
  );
}

// config.json first (config/runtimeConfig.ts). Then the copy the Pi serves takes the hosted app's saved data, so it
// starts signed in and registered as before, and the kiosk takes its identity on the server config.json names.
void loadRuntimeConfig().then(async () => {
  if (isKiosk()) {
    // The Pi restarts Chromium when these heartbeats stop, and keeps the app's errors in its journal.
    startKioskWatch();
    await takeHandover();
    // The identity for the server config.json names, before the kiosk's services or the app read it.
    matchIdentityToApi();
    // A setup kept for testing the wizard, and being put back: what the browser lost of it as the session restarted.
    await startTestSetup();
    // A finished setup the browser lost as the session restarted at Done opens the app, not the wizard.
    await restoreSetupDone();
    // Back on beta from stable, as a device it is set up on there: production's config is copied to it first, so the
    // app opens with it. The first time on beta, the setup wizard copies it once the kiosk is paired there.
    if (!needsSetup() && isSeedFromProdPending()) {
      await Promise.race([seedConfigFromProduction(), new Promise(resolve => setTimeout(resolve, SEED_WAIT_MS))]);
    }
    startKioskServices();
  }
  startApp();
});
