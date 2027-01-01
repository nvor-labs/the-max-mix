// The owner's phone during a kiosk's first-time setup: the settings site as the phone meets it, for a second page
// beside the kiosk's. The site's setup address sends the phone to the wizard of the kiosk's release (the built
// web/dist-wizard, served from /wizard/<tag>/ as countdown-server unpacks a release's wizard-<tag>.tar.gz), and the
// routes the wizard asks (web/src/wizard/api.ts) are answered from the same setup the kiosk reads (fake-countdown.ts's
// fakeSetup), so the two stay in step as with the real server, in the contract's shapes (fake-wizard.ts).
import type { Page, Route } from '@playwright/test';
import type { fakeSetup } from './fake-countdown.ts';
import {
  LOCATED,
  LONDON_STOPS,
  POSITION_SAVED,
  POSTCODES_NEAR,
  REFUSALS,
  savedLocation,
  SPOTIFY_TARGET_WITH_EMAIL,
  WIZARD_DEVICE,
  WIZARD_PATH
} from './fake-wizard.ts';

export const SETTINGS_SITE = 'https://app.countdown.build';
/** The folder the site serves the wizard from: its release's, as if the kiosk's QR code had named it. */
const WIZARD_FOLDER = new URL(WIZARD_PATH, SETTINGS_SITE).pathname;
/** Where the phone ends up: the wizard, for the kiosk. */
export const WIZARD_ADDRESS = `${SETTINGS_SITE}${WIZARD_PATH}`;
/** The phone's half of the setup wizard, as `npm run build` leaves it (web/vite.wizard.config.ts). */
const WIZARD_FILES = new URL('../web/dist-wizard/', import.meta.url).pathname;
const SETUP_ADDRESS = `/device/${WIZARD_DEVICE}/setup`;

type Setup = Awaited<ReturnType<typeof fakeSetup>>;

/** One of the contract's refusals, as a route answers it. */
const refusal = (error: keyof typeof REFUSALS) => ({ status: REFUSALS[error].status, json: REFUSALS[error].body });
const NOT_AT_STEP = refusal('not_at_step');

// A page that sends the phone on, as the server's own wait page does once the wizard is there. Not a redirect: the
// browser would follow one past the page's routes, to the real site.
const sendOn = (route: Route, address: string) =>
  route.fulfill({
    contentType: 'text/html',
    body: `<!doctype html><title>One moment</title><script>location.replace(${JSON.stringify(address)})</script>`
  });

/** The location step's routes (the path after …/setup/api/location), answered for a phone in Walworth. */
function answerLocation(setup: Setup, path: string, body: Record<string, unknown>) {
  if (path === '/skip') {
    setup.phone.skipsLocation();
    return { status: 204 };
  }
  const isGuided = setup.status().guided === true;
  if (!isGuided && setup.step() !== 'location') return NOT_AT_STEP;
  if (path === '') return { json: LOCATED };
  if (path === '/position') {
    const { postcode } = POSITION_SAVED;
    setup.phone.savesLocation({ notice_board: { postcode, country: 'GB', address: null } });
    return { json: POSITION_SAVED };
  }
  if (path === '/near') return { json: POSTCODES_NEAR };
  if (path === '/postcode') return { json: LONDON_STOPS };
  if (path !== '/save') return { status: 404 };
  // A SetupSaveRequest: the stops ticked, each its result's `value`.
  const stops = (body['stops'] ?? []) as object[];
  setup.phone.savesLocation({ notice_board: { postcode: body['postcode'], country: 'GB', address: null } });
  return { json: savedLocation(stops.length) };
}

/** One of the wizard's own routes (the path after …/setup/api), answered as the real server does. */
function answerWizard(setup: Setup, path: string, body: Record<string, unknown>) {
  if (path === '/spotify') {
    // A setup that Claude runs only asks after the email they are signed in here with.
    if (setup.status().guided) return { json: SPOTIFY_TARGET_WITH_EMAIL };
    if (setup.step() !== 'spotify') return NOT_AT_STEP;
    const id = setup.phone.goesToSpotify();
    return { json: { url: id === null ? null : `/spotify/sign-in?id=${id}` } };
  }
  if (path === '/spotify/login-email' || path === '/spotify/login-code') {
    setup.phone.leaves(path === '/spotify/login-email' ? 'email' : 'code');
    return { status: 204 };
  }
  if (path === '/soloist-key') {
    if (!body['api_key']) return refusal('invalid');
    setup.phone.savesKey();
    return { status: 204 };
  }
  return path.startsWith('/location') ? answerLocation(setup, path.replace('/location', ''), body) : { status: 404 };
}

/**
 * Has `phone` sent on from the pairing page to the setup's address: the wizard, in step with the kiosk. Spotify
 * itself stands in for an owner who agrees at once, and sends the phone straight back with a code. Returns the path
 * of each call the wizard made to its own routes.
 */
export async function openPhoneWizard(phone: Page, setup: Setup): Promise<string[]> {
  const asked: string[] = [];
  // Anything else of the settings site's: not there.
  await phone.route(`${SETTINGS_SITE}/**`, route => route.fulfill({ status: 404 }));
  // The setup's one address sends the phone to the wizard of the kiosk's release.
  await phone.route(`${SETTINGS_SITE}${SETUP_ADDRESS}`, route => sendOn(route, WIZARD_PATH));
  await phone.route(`${SETTINGS_SITE}${WIZARD_FOLDER}**`, route => {
    const file = new URL(route.request().url()).pathname.replace(WIZARD_FOLDER, '');
    return route.fulfill({ path: `${WIZARD_FILES}${file || 'index.html'}` });
  });
  await phone.route(`${SETTINGS_SITE}/api/devices/setup?*`, route => route.fulfill({ json: setup.status() }));
  await phone.route(`${SETTINGS_SITE}${SETUP_ADDRESS}/api/**`, route => {
    const path = new URL(route.request().url()).pathname.replace(`${SETUP_ADDRESS}/api`, '');
    asked.push(path);
    return route.fulfill(answerWizard(setup, path, (route.request().postDataJSON() ?? {}) as Record<string, unknown>));
  });
  await phone.route(`${SETTINGS_SITE}/spotify/sign-in?*`, route => {
    setup.phone.comesBackFromSpotify({ code: 'the-code' });
    return sendOn(route, SETUP_ADDRESS);
  });
  await phone.goto(`${SETTINGS_SITE}${SETUP_ADDRESS}`);
  return asked;
}
