import { expect, test } from '@playwright/test';
import type { BrowserContext, Locator, Page } from '@playwright/test';
import { speaks } from '../server/src/claude/fixtures.ts';
import { DEVICE_CONFIGS, fakeCountdownServer, fakeOAuthClient, fakeSetup, SPOTIFY_REDIRECT } from './fake-countdown.ts';
import { fakeGuide, fakeWindow } from './fake-guide.ts';
import { openPhoneWizard, SETTINGS_SITE, WIZARD_ADDRESS } from './fake-phone.ts';
import { fakeSignedOutSoloist } from './fake-soloist.ts';
import { PIXEL } from './fake-spotify.ts';
import { WALWORTH } from './fake-wizard.ts';

// countdown-server's screens' API, as the app's config names it (web/public/config.json).
const API = 'https://api.countdown.build';
const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'Authorization, Content-Type',
  'Access-Control-Allow-Methods': 'GET, POST, PUT'
};
const CODE = 'QR code to set up this screen on your phone';

// How long the wizard waits between reads, which the journey skips with the page's clock: the Pi's network
// (SetupWizard's NETWORK_POLL_MS), the server's setup, pairing and sign-in (SETUP_POLL_MS, PAIRING_POLL_MS,
// PHONE_SIGN_IN_POLL_MS) and the Pi's Bluetooth (usePhonePairing's POLL_MS).
const NETWORK_READ_MS = 3000;
const SERVER_READ_MS = 2000;
/** How long Soloist has to say it is signed out before the wizard takes it as so (useSoloistSignIn). */
const BLUETOOTH_READ_MS = 1500;

/**
 * Stands in for countdown-server's device registration (POST /api/devices/register), its making of the kiosk's OAuth
 * client, which answers 409 until someone has scanned the QR code and owns the kiosk (`pair()`), and its account route,
 * refused until then too. Returns what the kiosk sent.
 */
async function fakePairing(page: Page) {
  const registrations: Record<string, unknown>[] = [];
  let isPaired = false;
  // Anything else of the API's, e.g. the config an unowned kiosk doesn't ask for: as for a secret it doesn't know.
  await page.route(`${API}/**`, route => route.fulfill({ status: 401, headers: CORS }));
  const client = await fakeOAuthClient(page);
  await page.route(`${API}/api/devices/register`, route => {
    const request = route.request();
    if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: CORS });
    registrations.push(request.postDataJSON() as Record<string, unknown>);
    return route.fulfill({ status: 201, headers: CORS, json: { device_id: client.deviceId } });
  });
  await page.route(`${API}/api/devices/account`, route => {
    const request = route.request();
    if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: CORS });
    return route.fulfill(
      isPaired
        ? {
            status: 200,
            headers: CORS,
            json: { parcel: { linked: false }, spotify: { linked: false }, nrk: { linked: false } }
          }
        : { status: 409, headers: CORS, json: { error: "the device isn't paired yet" } }
    );
  });
  return {
    registrations,
    client,
    pair: () => {
      isPaired = true;
      client.pair();
    }
  };
}

/** The token the fake Pi answers once it has the kiosk's OAuth client. */
const ACCESS_TOKEN = 'e2e-not-a-real-access-token';

/**
 * The Pi's keeping of the kiosk's OAuth client (server/src/routes/oauth.ts): it has none, and so no token (404), until
 * the app hands it one (POST /oauth/client), and from then on answers the token it would get from Pocket ID with it.
 * Returns the clients it was handed, and each read of the token as its query.
 */
async function fakeKioskOAuth(page: Page) {
  const clients: Record<string, unknown>[] = [];
  const tokenReads: string[] = [];
  await page.route('http://127.0.0.1:7341/oauth/**', route => {
    const request = route.request();
    const { pathname, search } = new URL(request.url());
    if (pathname === '/oauth/client' && request.method() === 'POST') {
      clients.push(request.postDataJSON() as Record<string, unknown>);
      return route.fulfill({ status: 204 });
    }
    if (pathname !== '/oauth/token' || request.method() !== 'GET') return route.fulfill({ status: 404 });
    tokenReads.push(search);
    return route.fulfill(
      clients.length > 0 ? { json: { accessToken: ACCESS_TOKEN, expiresAt: Date.now() + 3_600_000 } } : { status: 404 }
    );
  });
  return { clients, tokenReads };
}

/** The Pi's Bluetooth while it looks for the phone: `report.pairing` is what the next GET /bluetooth/monitor says. */
async function fakePhonePairing(page: Page) {
  const report: { pairing: object; phones?: object[] } = { pairing: { state: 'idle' } };
  const asked: string[] = [];
  await page.route('http://127.0.0.1:7341/bluetooth/**', route => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (request.method() === 'POST') {
      asked.push(path);
      return route.fulfill({ status: 200, json: {} });
    }
    return route.fulfill({
      json: {
        adapter: null,
        phones: [],
        presenceChecking: false,
        devices: [],
        nearby: 0,
        verbose: false,
        log: [],
        ...report
      }
    });
  });
  return { report, asked };
}

/** That each element is wholly on the screen, so nothing on the page needs scrolling to. */
async function expectOnScreen(page: Page, elements: Locator[]) {
  const { width, height } = page.viewportSize() ?? { width: 0, height: 0 };
  const boxes = await Promise.all(elements.map(element => element.boundingBox()));
  for (const box of boxes) {
    expect(box).not.toBeNull();
    expect(box?.y ?? -1).toBeGreaterThanOrEqual(0);
    expect((box?.y ?? 0) + (box?.height ?? 0)).toBeLessThanOrEqual(height);
    expect((box?.x ?? 0) + (box?.width ?? 0)).toBeLessThanOrEqual(width);
  }
}

const PHONE = { address: '1C:3C:78:F2:61:1D', name: 'Max’s iPhone' };

/** Spotify's own answers to the kiosk: the tokens for a code, and whose they are. Returns each token request's form. */
async function fakeSpotifyAccount(page: Page) {
  const exchanges: URLSearchParams[] = [];
  await page.route('https://accounts.spotify.com/api/token', route => {
    exchanges.push(new URLSearchParams(route.request().postData() ?? ''));
    return route.fulfill({ json: { access_token: 'a', refresh_token: 'r', expires_in: 3600 } });
  });
  await page.route('https://api.spotify.com/v1/me', route =>
    route.fulfill({ json: { id: 'max', display_name: 'Max', images: [] } })
  );
  return exchanges;
}

/**
 * Pairs the phone on Presence: the scan only starts once they have Bluetooth open and tap OK. Ends on Done. `skip` moves
 * the page's clock past the wait for the Pi's next Bluetooth report.
 */
async function pairPhone(
  page: Page,
  bluetooth: Awaited<ReturnType<typeof fakePhonePairing>>,
  shot: Shot,
  skip: (milliseconds: number) => Promise<void>
) {
  await expect(page.getByRole('region', { name: 'Presence' })).toBeVisible({ timeout: 10_000 });
  await expect(page.getByText('Open Settings, then Bluetooth, on your phone, and tap OK.')).toBeVisible();
  await shot('6-presence');
  expect(bluetooth.asked).toEqual([]);
  bluetooth.report.pairing = { state: 'scanning', secondsLeft: 100, nearby: [PHONE] };
  await page.getByRole('button', { name: 'OK' }).click();
  await skip(BLUETOOTH_READ_MS);
  await expect(page.getByRole('button', { name: PHONE.name })).toBeVisible();
  expect(bluetooth.asked).toContain('/bluetooth/pair-phone');
  await shot('6b-presence-scanning');
  // The request comes up on the phone they tapped, which the screen points them to.
  bluetooth.report.pairing = { state: 'pairing', name: PHONE.name, code: 287_389, isConfirmed: false };
  await page.getByRole('button', { name: PHONE.name }).click();
  await skip(BLUETOOTH_READ_MS);
  await expect(page.getByText('Approve pairing request on')).toBeVisible();
  await expect(page.getByText(PHONE.name)).toBeVisible();
  await shot('6c-presence-pairing');
  bluetooth.report.pairing = { state: 'paired', name: PHONE.name, address: PHONE.address };
  await skip(BLUETOOTH_READ_MS);
  await expect(page.getByRole('button', { name: 'Done' })).toBeVisible();
  await expect(page.getByText('Setup complete')).toBeVisible();
  await shot('7-done');
}

type Shot = (name: string) => Promise<void>;

/**
 * The owner's phone, which goes through its half of the setup (web/src/wizard) beside the kiosk: a page of a phone's size
 * on the settings site. It can say where it is, and stays open at the end, where the wizard closes a page the browser
 * lets it close.
 */
async function newPhone(context: BrowserContext): Promise<Page> {
  const phone = await context.newPage();
  await phone.setViewportSize({ width: 390, height: 844 });
  await phone.addInitScript(() => {
    Object.defineProperty(globalThis, 'close', { value: () => 'stays open' });
  });
  await context.grantPermissions(['geolocation'], { origin: SETTINGS_SITE });
  await context.setGeolocation(WALWORTH);
  return phone;
}

test.describe('A new kiosk’s first-time setup', { tag: '@registration' }, () => {
  // A kiosk that has never registered (the other tests start set up: see playwright.config.ts).
  test.use({ storageState: { cookies: [], origins: [] } });

  test.beforeEach(async ({ page }) => {
    await page.route('https://images.unsplash.com/**', route =>
      route.fulfill({ status: 200, contentType: 'image/gif', body: PIXEL })
    );
    // The Pi's kiosk service, which says what the screen is: the-max-mix's HDMI 1280x800 panel, with no backlight.
    await page.route('http://127.0.0.1:7341/screen', route =>
      route.fulfill({ json: { width: 1280, height: 800, brightness_control: false } })
    );
    await page.route('http://127.0.0.1:7341/wifi/networks', route =>
      route.fulfill({ json: { networks: [{ ssid: 'Home', signal: 80, security: 'WPA2', known: false }] } })
    );
    await page.route('http://127.0.0.1:7341/soloist/**', route => route.fulfill({ json: { state: 'playing' } }));
  });

  const size = { width: 1280, height: 800 };
  test(`walks through every chapter in step with the phone at ${size.width}x${size.height}`, async ({
    page,
    context
  }, testInfo) => {
    await page.setViewportSize(size);
    const shot: Shot = async name => {
      await testInfo.attach(`setup-${name}-${size.width}x${size.height}`, {
        body: await page.screenshot(),
        contentType: 'image/png'
      });
    };
    const phone = await newPhone(context);
    const phoneShot: Shot = async name => {
      await testInfo.attach(`setup-phone-${name}`, { body: await phone.screenshot(), contentType: 'image/png' });
    };
    let isOnline = false;
    await page.route('http://127.0.0.1:7341/wifi/status', route =>
      route.fulfill({ json: isOnline ? { ssid: 'Home', address: 'kiosk.local' } : { ssid: null, address: null } })
    );
    const server = await fakePairing(page);
    const pi = await fakeKioskOAuth(page);
    // The rest of the server, once someone owns the kiosk.
    const rest: { server?: Awaited<ReturnType<typeof fakeCountdownServer>> } = {};
    const setup = await fakeSetup(page, rest);
    const exchanges = await fakeSpotifyAccount(page);
    // The clock runs as usual; each wait for the wizard's next read is skipped.
    await page.clock.install();
    const skip = (milliseconds: number) => page.clock.fastForward(milliseconds);
    await page.goto('/?kiosk=1');
    // The welcome says what is coming, and Start opens the chapters.
    await expect(page.getByRole('heading', { name: 'Welcome' })).toBeVisible();
    await shot('0-welcome');
    await page.getByRole('button', { name: 'Start' }).click();
    const chapters = page.getByRole('navigation', { name: 'Set up this screen' }).getByRole('listitem');
    await expect(chapters).toHaveText(['Wi-Fi', 'Account', 'Spotify', 'Soloist', 'Location', 'Presence']);

    // Wi-Fi: nothing registers or reports on no network, and it moves on by itself once the Pi has joined one.
    await expect(page.getByRole('region', { name: 'Wi-Fi' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Next' })).toHaveCount(0);
    await shot('1-wifi');
    expect(server.registrations).toHaveLength(0);
    expect(setup.reports).toHaveLength(0);
    isOnline = true;
    await skip(NETWORK_READ_MS);

    // One QR code from here on. The kiosk registers, tells the server what its first person's Spotify sign-in asks
    // for (the challenge of a verifier it keeps), and waits for its owner: it asks for its OAuth client, as itself by
    // its secret, which the server makes no sooner than someone owns it. The Pi is handed nothing meanwhile.
    const code = page.getByRole('img', { name: CODE });
    await expect(page.getByRole('region', { name: 'Account' })).toBeVisible();
    await expect(code).toBeVisible();
    await expect.poll(() => server.client.authorizations.length).toBeGreaterThan(0);
    const secret = await page.evaluate(() => localStorage.getItem('maxmix.deviceSecret'));
    expect(server.client.authorizations[0]).toBe(`Bearer ${secret}`);
    expect(pi.clients).toHaveLength(0);
    // The Pi has no token for it either, and isn't asked for one: its reports go with the secret.
    expect(pi.tokenReads).toHaveLength(0);
    await expect.poll(() => setup.authorizations.at(-1)).toBe(`Bearer ${secret}`);
    expect(server.registrations[0]).toMatchObject({ type: 'touchscreen', width: 1280, height: 800 });
    await expect.poll(() => setup.reports.length).toBeGreaterThan(0);
    const verifier = await page.evaluate(() => localStorage.getItem('maxmix.setupVerifier'));
    expect(verifier).toMatch(/^[\w-]{43,128}$/);
    const challenge = setup.reports[0]?.spotify?.code_challenge;
    expect(challenge).toMatch(/^[\w-]{43}$/);
    expect(setup.reports[0]?.spotify?.scope).toContain('user-read-playback-state');
    expect(setup.step()).toBe('account');
    await shot('2-account');

    // Paired on the phone: both are on Spotify. The kiosk starts no sign-in of its own, and the same verifier is
    // still there after the page reloaded.
    const owned = await fakeCountdownServer(page, DEVICE_CONFIGS.owned, { hasAccount: true });
    rest.server = owned;
    server.pair();
    setup.phone.pair();
    await skip(SERVER_READ_MS);
    await expect(page.getByRole('region', { name: 'Spotify' })).toBeVisible();
    // The phone was sent on, so the code is not shown again, only what happens there.
    await expect(page.getByText('Sign in to Spotify on your phone.')).toBeVisible();
    await expect(code).toHaveCount(0);
    await shot('3-spotify');
    // The server made the kiosk's OAuth client, which the kiosk handed the Pi with its secret, and it had a new token
    // from the Pi before it kept its device ID. From the reload on it asks the server as that token, not the secret.
    const { clientId, deviceId } = server.client;
    expect(pi.clients).toEqual([{ api: API, deviceId, clientId, secret }]);
    expect(pi.tokenReads[0]).toBe(`?api=${encodeURIComponent(API)}&refresh=1`);
    expect(await page.evaluate(() => localStorage.getItem('maxmix.deviceId'))).toBe(deviceId);
    await expect.poll(() => setup.authorizations.at(-1)).toBe(`Bearer ${ACCESS_TOKEN}`);
    // The pairing page sends the phone on to the setup, whose wizard asks the server for the sign-in and goes to
    // Spotify with it. Back from there, it waits for the kiosk, which finishes the sign-in with the verifier it kept
    // and where Spotify sent the phone.
    const soloist = await fakeSignedOutSoloist(page);
    const asked = await openPhoneWizard(phone, setup);
    await expect(phone).toHaveURL(WIZARD_ADDRESS);
    // Once before Spotify, for the sign-in to go to, and again back from it, when there is none.
    await expect.poll(() => asked.filter(path => path === '/spotify').length).toBeGreaterThan(1);
    await expect(phone.getByRole('status')).toHaveText('One moment…');
    await phoneShot('3-spotify-wait');
    await skip(SERVER_READ_MS);

    // Signed in: the page reloads with them, and the kiosk tells the server it has the sign-in, which moves both on to
    // the key, as the kiosk has none yet.
    await expect.poll(() => setup.reports.some(report => report.spotify_signed_in === true)).toBe(true);
    await skip(SERVER_READ_MS);
    await expect(page.getByRole('region', { name: 'Soloist' })).toBeVisible();
    await expect(page.getByText('Soloist needs an API key from you.')).toBeVisible();
    expect(owned.spotifySignIns.started).toHaveLength(0);
    expect(exchanges).toHaveLength(1);
    expect(exchanges[0]?.get('code')).toBe('the-code');
    expect(exchanges[0]?.get('code_verifier')).toBe(verifier);
    expect(exchanges[0]?.get('redirect_uri')).toBe(SPOTIFY_REDIRECT);
    // Every report of a sign-in to make is of the first one, and the last says the kiosk has it.
    expect(setup.reports.filter(report => report.spotify).every(r => r.spotify?.code_challenge === challenge)).toBe(
      true
    );
    expect(setup.reports.at(-1)).toEqual({ soloist_device: 'The Max Mix', spotify_signed_in: true });
    expect(await page.evaluate(() => localStorage.getItem('maxmix.setupVerifier'))).toBeNull();
    await expect(code).toHaveCount(0);
    await shot('4-soloist');
    // Whoever lost the page on their phone can have the code back.
    await page.getByRole('button', { name: 'Lost the page on your phone? Show the code again' }).click();
    await expect(code).toBeVisible();
    // The phone is on the key too, and saves one.
    await expect(phone.getByRole('heading', { name: 'Your Spotify Soloist key' })).toBeVisible();
    await phoneShot('4-soloist-key');
    await phone.getByLabel('API key').fill('a-soloist-key');
    await phone.getByRole('button', { name: 'Save key' }).click();
    await expect.poll(() => owned.soloistKey.saved).toBe(true);
    await skip(SERVER_READ_MS);
    await expect.poll(soloist.saidSignedOut).toBe(true);

    // The key starts Soloist, which signs in once they pick the kiosk in Spotify on their phone. It goes by the kiosk's
    // name (The Max Mix, in a page the Pi gave none), which the server has had since the first report, for the phone to
    // say which device to pick.
    await expect(page.getByText('pick The Max Mix in the device list')).toBeVisible();
    await expect(code).toHaveCount(0);
    await expect(page.getByRole('region', { name: 'Soloist' })).toBeVisible();
    expect(setup.reports[0]?.soloist_device).toBe('The Max Mix');
    await shot('4b-spotify-pick');
    // So does the phone, by the same name, with Spotify one tap away.
    await expect(phone.getByText('In your Spotify app, select The Max Mix as the speaker.')).toBeVisible();
    await expect(phone.getByRole('link', { name: 'Open Spotify' })).toHaveAttribute(
      'href',
      'https://open.spotify.com/'
    );
    await phoneShot('4b-spotify-pick');
    soloist.signIn();

    // Soloist is signed in, which the kiosk tells the server: both go on to Location, with nothing to tap here. They
    // are in Spotify on their phone, so the kiosk only sends them back to the wizard there.
    await expect(page.getByRole('region', { name: 'Location' })).toBeVisible();
    expect(setup.reports.some(report => report.soloist_signed_in === true)).toBe(true);
    const lead = page.getByText('Please return to the wizard on your phone.');
    const lost = page.getByRole('button', { name: 'Lost the page on your phone? Show the code again' });
    await expect(lead).toBeVisible();
    await expect(page.getByRole('button', { name: 'Continue' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Skip for now' })).toHaveCount(0);
    await shot('5-location');
    await expectOnScreen(page, [lead, lost]);
    await lost.click();
    await expect(code).toBeVisible();
    await shot('5b-location-code');
    await expectOnScreen(page, [lead, code]);

    // The phone, back from Spotify, says the sign-in worked and waits for Continue. Then it finds itself, offers the
    // postcodes near it, and the stops near the one picked.
    await expect(phone.getByRole('status')).toHaveText('Successful');
    await phoneShot('5-signed-in');
    await phone.getByRole('button', { name: 'Continue' }).click();
    await phone.getByRole('button', { name: 'Use my location' }).click();
    await expect(phone.getByRole('heading', { name: 'Is this your postcode?' })).toBeVisible();
    await phoneShot('5b-postcodes');
    await phone.getByRole('button', { name: 'Our best guess SE17 2PU' }).click();
    await expect(
      phone.getByRole('heading', { name: 'The touchscreen can show live bus and Tube times' })
    ).toBeVisible();
    await phone.getByRole('checkbox', { name: /Kennington/ }).check();
    await phoneShot('5c-stops');

    // Location is saved on the phone, which says what was set, and the kiosk gets its config again.
    const bluetooth = await fakePhonePairing(page);
    await phone.getByRole('button', { name: 'Continue' }).click();
    await expect(phone.getByRole('listitem')).toHaveText(['SE17 2PU', 'London', '1 stop']);
    await skip(SERVER_READ_MS);
    await expect.poll(() => page.evaluate(() => localStorage.getItem('maxmix.deviceConfig'))).toContain('SE17 2PU');
    // Its config, like every call since it was paired, was asked for with the token.
    expect(new Set(owned.authorizations)).toEqual(new Set([`Bearer ${ACCESS_TOKEN}`]));
    // Continue there shows how to get the phone ready for the kiosk's Bluetooth.
    await phone.getByRole('button', { name: 'Continue' }).click();
    await expect(phone.getByRole('heading', { name: 'Bluetooth', exact: true })).toBeVisible();
    await phoneShot('6-bluetooth');

    // Presence, which the server hears of once the phone is paired.
    await pairPhone(page, bluetooth, shot, skip);
    await expect.poll(() => setup.step()).toBe('done');
    await expect(chapters).toHaveClass(Array.from({ length: 6 }, () => /is-done/));
    // The phone says so too, and asks no more.
    await expect(phone.getByRole('heading', { name: 'All set' })).toBeVisible();
    await expect(phone.getByText('Your screen is ready.')).toBeVisible();
    await phoneShot('7-ready');

    // Done tells the server, opens the app, and the next start doesn't come back to the wizard.
    await page.getByRole('button', { name: 'Done' }).click();
    await expect(page.getByRole('tabpanel', { name: 'Dashboard' })).toBeVisible();
    expect(setup.reports).toContainEqual({ finished: true });
    expect(await page.evaluate(() => localStorage.getItem('maxmix.setupDone'))).toBe('1');
  });

  test('is run by Claude in an order of her own, across every reload, and ends only once all of it is done', async ({
    page,
    context
  }) => {
    await page.setViewportSize(size);
    const phone = await newPhone(context);
    await page.route('http://127.0.0.1:7341/wifi/status', route =>
      route.fulfill({ json: { ssid: 'Home', address: 'kiosk.local' } })
    );
    const server = await fakePairing(page);
    await fakeKioskOAuth(page);
    const rest: { server?: Awaited<ReturnType<typeof fakeCountdownServer>> } = {};
    const setup = await fakeSetup(page, rest);
    await fakeSpotifyAccount(page);
    const bluetooth = await fakePhonePairing(page);

    const email = 'max.power@example.com';
    const spotifyWindow = await fakeWindow(page, {
      left: setup.left,
      onSignedIn: () => {
        setup.phone.comesBackFromSpotify({ code: 'the-code' });
      },
      onKey: () => {
        setup.phone.savesKey();
      }
    });
    const guide = await fakeGuide(
      page,
      [
        [/- account: /, speaks('Scan that.', [], [['show_setup_code']])],
        [/Done: account\n/, speaks('Where is this?', [], [['ask_phone', { kind: 'location' }]])],
        // Much too early.
        [/phone_answered\(location\)/, speaks('All done!', [], [['finish_setup']])],
        [/^Said\.\nNot finished\..*\n- spotify/, speaks('How do you get about?', ['Tube', 'Bus'])],
        [/<person>\n\[They typed something/, speaks('Not to me. How do you get about?', ['Tube', 'Bus'])],
        [/<person>\nTube/, speaks('Let me look.', [], [['list_stops']])],
        [/The screen started again before this was done/, speaks('Where was I.', [], [['list_stops']])],
        [/1: Kennington/, speaks('Kennington?', ['Kennington', 'Neither'])],
        [
          /<person>\nKennington/,
          speaks('Is your Spotify email the one you signed in with?', ['Yes', 'No'], [['save_stops', { ids: ['1'] }]])
        ],
        [
          /<person>\nYes/,
          speaks(
            'One moment.',
            ['No email came'],
            [['open_spotify_sign_in'], ['ask_phone', { kind: 'spotify_email_known' }]]
          )
        ],
        [
          /code_wanted/,
          speaks('The code, on your phone.', ['No code came'], [['ask_phone', { kind: 'spotify_code' }]])
        ],
        [/signed_in\(Max\)/, speaks('Max. Of course.')],
        [/key_saved/, speaks('Pick it in Spotify.', [], [['show_pick_in_spotify']])],
        [/speaker_picked/, speaks('Open Bluetooth.', [], [['look_for_phone']])],
        [/phones_heard\(1: Max’s iPhone\)/, speaks('Is Max’s iPhone yours?', ['Yes', 'No'])],
        [/<person>\nYes/, speaks('Tap Pair.', [], [['pair_phone', { id: '1' }]])],
        [/phone_paired/, speaks('Let me check.', [], [['finish_setup']])],
        [/The setup is finished/, speaks('Off you go.')]
      ],
      () => spotifyWindow.read(email)
    );

    // The clock runs as usual, but for the waits between reads, which are skipped until what is waited for is so.
    await page.clock.install();
    const until = (check: () => Promise<void> | void) =>
      expect(async () => {
        await page.clock.fastForward(500);
        await check();
      }).toPass({ timeout: 15_000 });
    const says = (words: string) => until(() => expect(page.getByRole('status')).toHaveText(words, { timeout: 100 }));
    const tap = (name: string) => page.getByRole('button', { name, exact: true }).click();

    await page.goto('/?kiosk=1');
    await tap('Start');
    await says('Scan that.');
    await expect(page.getByRole('img', { name: CODE })).toBeVisible();
    rest.server = await fakeCountdownServer(page, DEVICE_CONFIGS.owned, { hasAccount: true });
    server.pair();
    setup.phone.pair();
    const asked = await openPhoneWizard(phone, setup);

    // The location comes before Spotify, and the phone is asked for it. Then she says that she is done, which she isn't.
    await says('Where is this?');
    await phone.getByRole('button', { name: 'Share my location' }).click();
    await expect(phone.getByRole('status')).toHaveText('Location saved');
    await says('How do you get about?');
    expect(setup.step()).not.toBe('done');
    expect(setup.reports.filter(({ finished }) => finished)).toEqual([]);

    // What is typed to her and is none of her business, she never gets.
    await page.getByRole('textbox').fill('my code is 492 057 and I am at SE17 2PU');
    await page.getByRole('button', { name: 'Send' }).click();
    await says('Not to me. How do you get about?');

    // The page loads again while a tool of hers still runs: the conversation goes on, and she looks again.
    let isHeld = false;
    await page.route(
      `${API}/api/devices/setup/stops`,
      () => {
        // Never answered: the page goes first.
        isHeld = true;
      },
      { times: 1 }
    );
    await tap('Tube');
    await says('Let me look.');
    await expect.poll(() => isHeld).toBe(true);
    await page.reload();
    await says('Kennington?');
    await tap('Kennington');
    await says('Is your Spotify email the one you signed in with?');
    await expect.poll(() => setup.savedStops).toEqual([['940GZZLUKNG']]);

    // Spotify, in its window, with what their phone leaves for it: the email by itself, and the code they type. The
    // sign-in loads the page again, and the key is read with nothing shown.
    await expect(phone.getByRole('status')).toHaveText('Look at the touchscreen');
    await tap('Yes');
    await until(() => {
      expect(spotifyWindow.isOpen()).toBe(true);
    });
    await says('The code, on your phone.');
    expect(asked).toContain('/spotify/login-email');
    const soloist = await fakeSignedOutSoloist(page);
    await phone.getByLabel('Code').fill('604318');
    await expect(phone.getByRole('status')).toHaveText('Got the code');
    await says('Pick it in Spotify.');
    await until(() => {
      expect(spotifyWindow.isOpen()).toBe(false);
    });
    await expect(page.getByRole('img', { name: /How to pick/ })).toBeVisible();
    soloist.signIn();

    // Their phone: she asks whether the one she hears is theirs, and the number is on both.
    await says('Open Bluetooth.');
    bluetooth.report.pairing = { state: 'scanning', secondsLeft: 100, nearby: [PHONE] };
    await says('Is Max’s iPhone yours?');
    await tap('Yes');
    await expect.poll(() => bluetooth.asked).toContain('/bluetooth/pair-phone/pick');
    bluetooth.report.pairing = { state: 'pairing', name: PHONE.name, code: 287_389, isConfirmed: false };
    await until(() => expect(page.getByRole('group', { name: '287389' })).toBeVisible({ timeout: 100 }));
    bluetooth.report.pairing = { state: 'paired', phone: PHONE };
    bluetooth.report.phones = [PHONE];

    // Now it is done, and the server agrees.
    await says('Off you go.');
    expect(setup.step()).toBe('done');
    expect(setup.status().done).toHaveLength(6);
    await expect(phone.getByRole('heading', { name: 'All set' })).toBeVisible();
    await tap('Done');
    await expect(page.getByRole('tabpanel', { name: 'Dashboard' })).toBeVisible();
    expect(await page.evaluate(() => localStorage.getItem('maxmix.setupDone'))).toBe('1');

    // Nothing of theirs reached her, in any turn, and a whole setup takes few of the 200 answers a kiosk has a day.
    expect(guide.left()).toEqual([]);
    expect(guide.conversation()).not.toMatch(/max\.power|ada@|492|604318|2PU|the-code|1C:3C|51\.\d/);
    expect(guide.turns.length).toBeLessThanOrEqual(25);
  });
});
