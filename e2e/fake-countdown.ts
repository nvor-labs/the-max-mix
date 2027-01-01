// cspell:ignore GZZLUEAC GZZLUBOR GZZLULBN Effra Southwrk Lambeth TIMS Dagsnytt Abels tårn Efmt podkast
import type { Page } from '@playwright/test';
import oauthClientJson from '../vendor/countdown-api/src/countdown_api/fixtures/device_oauth_client.json' with { type: 'json' };
import panelsJson from '../vendor/countdown-api/src/countdown_api/fixtures/device_panels.json' with { type: 'json' };
import podcastsJson from '../vendor/countdown-api/src/countdown_api/fixtures/podcasts.json' with { type: 'json' };
import searchJson from '../vendor/countdown-api/src/countdown_api/fixtures/search.json' with { type: 'json' };
import touchscreenJson from '../vendor/countdown-api/src/countdown_api/fixtures/touchscreen.json' with { type: 'json' };
import type {
  SetupPart,
  SetupPhoneRequest,
  SetupReport,
  SetupStatus,
  SetupStep,
  SetupStops,
  SetupStopsSave
} from '../vendor/countdown-api/src/countdown_api/store.d.ts';

const fixture = touchscreenJson as unknown as {
  config: { display: { quiet_hours: object } };
  setup_stops: SetupStops;
};

const search = searchJson as {
  stops_query: string;
  stops: object[];
  places_query: string;
  places: object[];
  here: object[];
};

const panels = panelsJson as { arrivals: object };

const oauthClient = oauthClientJson as {
  device_id: string;
  answers: { created: { status: number; answer: { client_id: string } }; not_paired: { status: number } };
};

// countdown-server's screens' API, as the app's config names it (web/public/config.json).
const API = 'https://api.countdown.build';
export const CONFIG = `${API}/api/devices/config`;
const ARRIVALS = `${API}/api/devices/arrivals`;
const BIKES = `${API}/api/devices/bikes`;
const NOTICES = `${API}/api/devices/notices`;
const SOLOIST = `${API}/api/devices/soloist`;
const SPOTIFY_SIGN_INS = `${API}/api/devices/spotify/sign-ins`;
/** Where the fake server says Spotify sends the phone back to, which the kiosk sends again with the code. */
export const SPOTIFY_REDIRECT = 'https://app.countdown.build/spotify/sign-in/callback';
export const FEED = `${API}/api/devices/feed`;

/**
 * countdown-api's example config, once someone owns the kiosk (registration.spec.ts covers one nobody owns yet). Its
 * quiet hours are off here, so that no test's screen sleeps because of the hour it runs at.
 */
export const DEVICE_CONFIGS = {
  owned: {
    ...fixture.config,
    display: { ...fixture.config.display, quiet_hours: { ...fixture.config.display.quiet_hours, on: false } }
  }
};

const onTheHour = (hour: number) => `2026-11-15T${String(hour).padStart(2, '0')}:00`;
// What each hour of 15 November brings: [temperature, WMO code]; cloudy at 8° but for the morning the screenshots show.
const HOURS = new Map([
  [10, [9, 2]],
  [11, [10, 3]],
  [12, [11, 3]],
  [13, [11, 61]],
  [14, [10, 61]],
  [15, [9, 3]]
]);

/**
 * The weather the fake server keeps for London on 15 November: partly cloudy and 9° at 09:15, then cloud and rain, as
 * Open-Meteo answers it (times in London's local time, which is UTC in November). Fresh for the screenshots, which fix
 * the time at 09:20; days old for every other test.
 */
const WEATHER = {
  location: 'London',
  key: 'london-gb-2643743',
  forecast: {
    fetched_at: '2026-11-15T09:15:00Z',
    location: 'london-gb-2643743',
    forecast: {
      utc_offset_seconds: 0,
      current: { time: '2026-11-15T09:15', temperature: 9.2, weather_code: 2, is_day: true },
      current_units: { temperature: '°C' },
      hourly: {
        time: Array.from({ length: 24 }, (_, hour) => onTheHour(hour)),
        temperature: Array.from({ length: 24 }, (_, hour) => HOURS.get(hour)?.[0] ?? 8),
        weather_code: Array.from({ length: 24 }, (_, hour) => HOURS.get(hour)?.[1] ?? 3)
      },
      daily: {
        time: ['2026-11-15'],
        temperature_max: [12.4],
        temperature_min: [5.8],
        sunrise: ['2026-11-15T07:12'],
        sunset: ['2026-11-15T16:08']
      }
    }
  }
};

/** The CORS headers the real server sends the app's origin on its screens' API. */
function corsFor(origin = '*') {
  return {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Headers': 'Authorization, Content-Type, If-Match',
    'Access-Control-Allow-Methods': 'GET, PUT',
    'Access-Control-Expose-Headers': 'ETag'
  };
}

/** Whether the kiosk has its one Soloist key, which a test (or the phone, fake-phone.ts) sets. */
interface SoloistKey {
  saved: boolean;
}

/**
 * The kiosk's one Soloist key (GET /api/devices/soloist): whether it is saved, none until a test saves one. Refused,
 * as the config is, while nobody owns the kiosk. Never the key: the page never asks for one.
 */
async function fakeSoloistKey(page: Page, isOwned: () => boolean): Promise<SoloistKey> {
  const soloistKey = { saved: false };
  await page.route(SOLOIST, route => {
    const request = route.request();
    const cors = corsFor(request.headers()['origin']);
    if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
    if (!isOwned()) return route.fulfill({ status: 401, headers: cors });
    return route.fulfill({ status: 200, headers: cors, json: { saved: soloistKey.saved } });
  });
  return soloistKey;
}

/**
 * The Spotify sign-ins the kiosk hands to phones: a new one each time it asks, waiting until a test has the phone come
 * back (`phoneComesBack`, for the newest one), then answered once. Answered whoever owns the kiosk, as the real server
 * answers any touchscreen. `started` is each request's body, so a test sees the challenge the kiosk sent. `make` is a
 * sign-in the server makes itself, as it does during a setup it follows (fakeSetup), with no request from the kiosk.
 */
async function fakeSpotifySignIns(page: Page) {
  /** What a phone that scanned the kiosk's code brings back from Spotify: its code, or its error. */
  type PhoneReply = { code: string } | { error: string };
  const started: Record<string, unknown>[] = [];
  const replies = new Map<string, PhoneReply | null>();
  let made = 0;
  let newest = '';
  const make = () => {
    made += 1;
    newest = String(made).padStart(32, '0');
    replies.set(newest, null);
    return { id: newest, redirect_uri: SPOTIFY_REDIRECT, expires_in: 600 };
  };
  await page.route(`${SPOTIFY_SIGN_INS}**`, route => {
    const request = route.request();
    const cors = { ...corsFor(request.headers()['origin']), 'Access-Control-Allow-Methods': 'GET, POST' };
    if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
    if (request.method() === 'POST') {
      started.push(request.postDataJSON() as Record<string, unknown>);
      return route.fulfill({ status: 201, headers: cors, json: make() });
    }
    const id = new URL(request.url()).pathname.split('/').at(-1) ?? '';
    if (!replies.has(id)) return route.fulfill({ status: 404, headers: cors });
    const reply = replies.get(id);
    if (!reply) return route.fulfill({ status: 200, headers: cors, json: { status: 'waiting' } });
    replies.delete(id);
    return route.fulfill({
      status: 200,
      headers: cors,
      json: 'code' in reply ? { status: 'done', code: reply.code } : { status: 'failed', error: reply.error }
    });
  });
  return {
    started,
    make,
    phoneComesBack: (reply: PhoneReply) => {
      if (replies.has(newest)) replies.set(newest, reply);
    }
  };
}

/**
 * Stands in for countdown-server's config routes, which the app asks at start and each time the Settings tab opens (the
 * tests start registered: see playwright.config.ts). Answers 401, as for a secret it doesn't know, unless a test gives a
 * config, and the CORS headers the real server sends the app's origin. The config has a version (its ETag), which each
 * save changes. A save of a section (PUT /api/devices/config/{section}) with the version as If-Match is answered with the
 * whole config, the section replaced; one with an older version is a 409; and every save is `saveStatus` with no body
 * when a test gives one. Returns the Authorization header of each request, the whole config each save made, whether
 * the kiosk has its Soloist key, which a test may save, and the Spotify sign-ins handed to phones. `change` is a change made elsewhere, as on the settings site: sections of the
 * config replaced, with a new version. The account route is refused too, unless the test has its own (`hasAccount`).
 */
export async function fakeCountdownServer(
  page: Page,
  config: object | null,
  { saveStatus, hasAccount = false }: { saveStatus?: number; hasAccount?: boolean } = {}
) {
  const authorizations: string[] = [];
  const saves: Record<string, unknown>[] = [];
  let current = config as Record<string, unknown> | null;
  let version = 1;
  const etag = () => `"v${version}"`;
  await page.route(CONFIG, route => {
    const request = route.request();
    const cors = corsFor(request.headers()['origin']);
    if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
    authorizations.push(request.headers()['authorization'] ?? '');
    return route.fulfill(
      current === null
        ? { status: 401, headers: cors }
        : {
            status: 200,
            headers: { ...cors, ETag: etag() },
            contentType: 'application/json',
            body: JSON.stringify(current)
          }
    );
  });
  await page.route(`${CONFIG}/*`, route => {
    const request = route.request();
    const cors = corsFor(request.headers()['origin']);
    if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
    authorizations.push(request.headers()['authorization'] ?? '');
    if (current === null) return route.fulfill({ status: 401, headers: cors });
    if (saveStatus !== undefined) return route.fulfill({ status: saveStatus, headers: cors });
    if (request.headers()['if-match'] !== etag()) return route.fulfill({ status: 409, headers: cors });
    const section = new URL(request.url()).pathname.split('/').at(-1) ?? '';
    current = { ...current, [section]: request.postDataJSON() as unknown };
    version += 1;
    saves.push(current);
    return route.fulfill({
      status: 200,
      headers: { ...cors, ETag: etag() },
      contentType: 'application/json',
      body: JSON.stringify(current)
    });
  });
  // The owner's account (GET /api/devices/account), which the Parcels page asks about: refused, as for a secret the
  // server doesn't know, so no test waits on the real server for it. A test that fakes the route itself (`hasAccount`)
  // keeps its own.
  if (!hasAccount) {
    await page.route(`${API}/api/devices/account`, route => {
      const cors = corsFor(route.request().headers()['origin']);
      return route.fulfill({ status: route.request().method() === 'OPTIONS' ? 204 : 401, headers: cors });
    });
  }
  // Voice and video messages are off on this server (as on one without Matrix set up), so a kiosk has no Messages tab;
  // messages.spec.ts fakes them itself, after this.
  await page.route(`${API}/api/devices/clips**`, route =>
    route.fulfill({
      status: route.request().method() === 'OPTIONS' ? 204 : 503,
      headers: corsFor(route.request().headers()['origin'])
    })
  );
  // Bike share is off on this server (no position set), so a kiosk has no scooters card.
  await page.route(BIKES, route => {
    const request = route.request();
    const isPreflight = request.method() === 'OPTIONS';
    return route.fulfill({
      status: isPreflight ? 204 : 200,
      headers: corsFor(request.headers()['origin']),
      ...(!isPreflight && { contentType: 'application/json', body: '{"bikes":null}' })
    });
  });
  // The weather is the same whether or not someone owns the kiosk, as the Dashboard's made-up weather was.
  await page.route(`${API}/api/devices/weather`, route => {
    const request = route.request();
    const cors = corsFor(request.headers()['origin']);
    if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
    return route.fulfill({
      status: 200,
      headers: cors,
      contentType: 'application/json',
      body: JSON.stringify(WEATHER)
    });
  });
  // The notices (GET /api/devices/notices) and the live feed: refused, as for a secret the server doesn't know, unless a
  // test calls fakeFeed.
  await Promise.all(
    [NOTICES, FEED].map(url =>
      page.route(url, route => {
        const cors = corsFor(route.request().headers()['origin']);
        const isPreflight = route.request().method() === 'OPTIONS';
        return route.fulfill({ status: isPreflight ? 204 : 401, headers: cors });
      })
    )
  );
  // The searches answer countdown-api's example: its stops for "oslo s", its places for "oslo", and nothing else.
  const searches = [
    ['/api/stops/search', search.stops_query, search.stops],
    ['/api/places/search', search.places_query, search.places]
  ] as const;
  await Promise.all(
    searches.map(([path, query, results]) =>
      page.route(`${API}${path}?*`, route => {
        const request = route.request();
        const cors = {
          'Access-Control-Allow-Origin': request.headers()['origin'] ?? '*',
          'Access-Control-Allow-Headers': 'Authorization'
        };
        if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
        const asked = new URL(request.url()).searchParams.get('q');
        return route.fulfill({
          status: 200,
          headers: cors,
          contentType: 'application/json',
          body: JSON.stringify(asked === query ? results : [])
        });
      })
    )
  );
  // The current location: countdown-api's example, wherever the browser is.
  await page.route(`${API}/api/places/here*`, route => {
    const request = route.request();
    const cors = {
      'Access-Control-Allow-Origin': request.headers()['origin'] ?? '*',
      'Access-Control-Allow-Headers': 'Authorization'
    };
    if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
    return route.fulfill({
      status: 200,
      headers: cors,
      contentType: 'application/json',
      body: JSON.stringify(search.here)
    });
  });
  // The device's arrivals: countdown-api's example, once someone owns the kiosk.
  await page.route(ARRIVALS, route => {
    const request = route.request();
    const cors = {
      'Access-Control-Allow-Origin': request.headers()['origin'] ?? '*',
      'Access-Control-Allow-Headers': 'Authorization'
    };
    if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
    if (current === null) return route.fulfill({ status: 401, headers: cors });
    return route.fulfill({
      status: 200,
      headers: cors,
      contentType: 'application/json',
      body: JSON.stringify(panels.arrivals)
    });
  });
  const soloistKey = await fakeSoloistKey(page, () => current !== null);
  const spotifySignIns = await fakeSpotifySignIns(page);
  const change = (sections: Record<string, unknown>) => {
    current = { ...current, ...sections };
    version += 1;
  };
  return { authorizations, saves, soloistKey, spotifySignIns, change };
}

/**
 * Stands in for countdown-server's making of a kiosk's OAuth client (POST /api/devices/oauth-client), which a kiosk
 * waiting for its owner asks, with its secret, to learn that it has one: not paired (409) until someone owns the kiosk
 * (`pair()`), then the client, as countdown-api's own example of the route answers (device_oauth_client.json).
 * `deviceId` is the device the example's client is of, for the test's registration to answer. Returns the
 * Authorization header of each request.
 */
export async function fakeOAuthClient(page: Page) {
  const authorizations: string[] = [];
  let isPaired = false;
  const { created, not_paired: notPaired } = oauthClient.answers;
  await page.route(`${API}/api/devices/oauth-client`, route => {
    const request = route.request();
    const cors = corsFor(request.headers()['origin']);
    if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
    authorizations.push(request.headers()['authorization'] ?? '');
    return route.fulfill(
      isPaired
        ? { status: created.status, headers: cors, json: created.answer }
        : { status: notPaired.status, headers: cors }
    );
  });
  return {
    authorizations,
    deviceId: oauthClient.device_id,
    clientId: created.answer.client_id,
    pair: () => {
      isPaired = true;
    }
  };
}

/** The six things a guided setup has to have done (countdown-api's SetupPart). */
const PARTS = ['account', 'spotify', 'soloist_key', 'soloist_sign_in', 'location', 'presence'] as const;
/** What each thing the phone leaves answers (countdown-server's touchscreen_setup.ANSWERS). */
const ANSWERS = {
  email: ['spotify_email', 'spotify_email_known'],
  code: ['spotify_code'],
  location: ['location']
} as const;

/**
 * countdown-server's following of a touchscreen's setup, for the browser tests (fakeSetup) and the unit tests of the
 * setup that Claude runs. As on the real server, a report replaces only the fields it sends, and the step is the first
 * not done: `account` until someone owns the kiosk, `spotify` until the kiosk reports it has the first person's sign-in,
 * `soloist_key` until its key is saved (skipped when it has one), `soloist_sign_in` until the kiosk reports its Soloist
 * signed in, `location` until the owner saves or skips it on the phone, `presence` until the kiosk reports the phone
 * paired, then `done` (at once when it reports `finished`).
 *
 * In a guided setup the status also has what is done, in any order, and the one thing the phone is asked for, until it
 * leaves that (`phone.leaves`). It finishes only with all six done, and its step isn't `done` before.
 */
export function followSetup(hasKey: () => boolean) {
  const reports: SetupReport[] = [];
  let reported: SetupReport | null = null;
  let isFinished = false;
  let isOwned = false;
  let isLocationDone = false;
  let hasLocation = false;
  let asked: SetupPhoneRequest | null = null;
  let answered: string | undefined;
  const left = new Set<keyof typeof ANSWERS>();
  const parts = (): SetupPart[] => {
    const so: Record<SetupPart, boolean> = {
      account: isOwned,
      spotify: reported?.spotify_signed_in ?? false,
      soloist_key: hasKey(),
      soloist_sign_in: reported?.soloist_signed_in ?? false,
      location: hasLocation,
      presence: reported?.phone_paired ?? false
    };
    return PARTS.filter(part => so[part]);
  };
  const firstNotDone = (): SetupStep => {
    if (isFinished) return 'done';
    if (!isOwned) return 'account';
    if (!reported?.spotify_signed_in) return 'spotify';
    if (!hasKey()) return 'soloist_key';
    if (!reported.soloist_signed_in) return 'soloist_sign_in';
    if (!isLocationDone) return 'location';
    if (!reported.phone_paired) return 'presence';
    return reported.guided ? 'presence' : 'done';
  };
  return {
    reports,
    /** Whether it has reported at all: it has no status before. */
    hasReported: () => reported !== null,
    step: firstNotDone,
    parts,
    status: (): SetupStatus => ({
      step: firstNotDone(),
      ...(reported?.soloist_device !== undefined && { soloist_device: reported.soloist_device }),
      ...(reported?.spotify_on_screen && { spotify_on_screen: true }),
      ...(reported?.guided && {
        guided: true,
        done: parts(),
        ...(asked && { phone_request: asked }),
        ...(answered !== undefined && { phone_answered: answered })
      })
    }),
    report: (report: SetupReport) => {
      reports.push(report);
      const { finished, phone_request: request, ...facts } = report;
      reported = { ...reported, ...facts };
      if (request !== undefined && (request === null || request.id !== answered)) asked = request;
      if (finished) isFinished ||= !reported.guided || parts().length === PARTS.length;
      else if (finished === false) isFinished = false;
    },
    /** What the phone has left, for the Pi to fetch. */
    left: left as ReadonlySet<keyof typeof ANSWERS>,
    /** The challenge it reported, which the phone's sign-in is made from. */
    spotify: () => reported?.spotify,
    phone: {
      /** Scans the kiosk's code and signs in to Countdown: the kiosk is theirs. */
      pair: () => {
        isOwned = true;
      },
      /** Leaves what a guided setup asked for, which ends the request when it is of that kind. */
      leaves: (what: keyof typeof ANSWERS) => {
        left.add(what);
        if (what === 'location') isLocationDone = hasLocation = true;
        if (!asked || !(ANSWERS[what] as readonly string[]).includes(asked.kind)) return;
        answered = asked.id;
        asked = null;
      },
      /** Leaves the location for later. */
      skipsLocation: () => {
        isLocationDone = true;
      }
    }
  };
}

/**
 * Stands in for that following (followSetup) as the kiosk and its owner's phone both ask after it, so they show the
 * same step (GET and PUT /api/devices/setup). A kiosk that has never reported has no status (404).
 *
 * `rest.server` is the rest of the fake server (fakeCountdownServer), once the test has made it: its Soloist key is
 * what the key step is read from, and its Spotify sign-ins are where the phone's sign-in is made. `phone` is
 * what the owner does on their phone, on the settings site: fake-phone.ts has a page do them, through the phone's
 * half of the wizard. `status` is what both are answered, `reports` is every report the kiosk sent, and
 * `authorizations` the Authorization header of each of the kiosk's requests.
 */
export async function fakeSetup(page: Page, rest: { server?: Awaited<ReturnType<typeof fakeCountdownServer>> }) {
  const server = () => rest.server;
  const following = followSetup(() => server()?.soloistKey.saved ?? false);
  const { reports, step, left } = following;
  const authorizations: string[] = [];
  let signIn: { id: string; redirect_uri: string; expires_in: number } | undefined;
  const status = (): SetupStatus => ({
    ...following.status(),
    ...(step() === 'spotify' && signIn && { spotify_sign_in: signIn })
  });
  await page.route(`${API}/api/devices/setup`, route => {
    const request = route.request();
    const cors = corsFor(request.headers()['origin']);
    if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
    authorizations.push(request.headers()['authorization'] ?? '');
    if (request.method() === 'PUT') following.report(request.postDataJSON() as SetupReport);
    return route.fulfill(
      following.hasReported() ? { status: 200, headers: cors, json: status() } : { status: 404, headers: cors }
    );
  });
  // The stops near it, for a guided setup to offer (GET and PUT /api/devices/setup/stops): once there is a location, and
  // only those just offered can be saved.
  const savedStops: string[][] = [];
  let offered: string[] = [];
  await page.route(`${API}/api/devices/setup/stops`, route => {
    const request = route.request();
    const cors = corsFor(request.headers()['origin']);
    if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
    if (request.method() === 'GET') {
      if (!following.parts().includes('location')) return route.fulfill({ status: 409, headers: cors, json: {} });
      const { stations, bus_stops: busStops } = fixture.setup_stops;
      offered = [...stations, ...busStops].map(({ value }) => value.id);
      return route.fulfill({ status: 200, headers: cors, json: fixture.setup_stops });
    }
    const ids = (request.postDataJSON() as SetupStopsSave).stops.map(({ id }) => id);
    if (ids.some(id => !offered.includes(id))) return route.fulfill({ status: 400, headers: cors, json: {} });
    savedStops.push(ids);
    return route.fulfill({ status: 204, headers: cors });
  });
  /** Whether the phone is back from Spotify, with the kiosk still to take the code. */
  let isBackFromSpotify = false;
  return {
    reports,
    authorizations,
    step,
    status,
    left,
    /** The stops each save had, by their ids. */
    savedStops,
    phone: {
      ...following.phone,
      /**
       * Asks for the Spotify sign-in to go to, which the server makes from the challenge the kiosk reported: its id, or
       * null with nothing reported yet, or just back from Spotify while the kiosk catches up.
       */
      goesToSpotify: (): string | null => {
        if (isBackFromSpotify || !following.spotify()) return null;
        signIn = server()?.spotifySignIns.make();
        return signIn?.id ?? null;
      },
      /** Comes back from Spotify with its code, or its error. */
      comesBackFromSpotify: (reply: { code: string } | { error: string }) => {
        server()?.spotifySignIns.phoneComesBack(reply);
        isBackFromSpotify = true;
      },
      /** Saves the kiosk's Soloist key, over any it had. */
      savesKey: () => {
        const key = server()?.soloistKey;
        if (key) key.saved = true;
      },
      /** Picks a postcode and stops on the Location pages, which the server saves to the kiosk's config. */
      savesLocation: (sections: Record<string, unknown>) => {
        server()?.change(sections);
        following.phone.leaves('location');
      }
    }
  };
}

/** The time the Dashboard tests fix the clock at: Tuesday 17 November 2026, 09:20 in London. */
export const DASHBOARD_NOW = new Date('2026-11-17T09:20:00Z');

/**
 * An owned kiosk's config with the stops fakeFeed answers for and the London postcode its notices are for, in the
 * app's default colour.
 */
export function dashboardConfig() {
  return {
    ...fixture.config,
    style: { skin: 'night', colour: 'forest' },
    notice_board: { postcode: 'SE17 3LL', country: 'GB', address: null },
    arrivals: {
      stops: [
        { source: 'tfl', id: '940GZZLUEAC' },
        { source: 'tfl', id: '490000077E' }
      ]
    }
  };
}

const hoursFrom = (now: Date, hours: number) => new Date(now.getTime() + hours * 3_600_000);
const localHour = (time: Date) => time.toISOString().slice(0, 13);

/**
 * London's weather as countdown-server keeps it (Open-Meteo's answer, in London's local time, which is UTC in November),
 * read five minutes before `now`: partly cloudy and 9° now, rain from two hours on for two hours, then cloud, a week of
 * days with a wet Sunday.
 */
function weatherAt(now: Date) {
  const midnight = new Date(`${now.toISOString().slice(0, 10)}T00:00:00Z`);
  const days = Array.from({ length: 7 }, (_, day) =>
    hoursFrom(midnight, day * 24)
      .toISOString()
      .slice(0, 10)
  );
  const hours = Array.from({ length: 7 * 24 }, (_, hour) => hoursFrom(midnight, hour));
  const rain = new Set([2, 3].map(hour => localHour(hoursFrom(now, hour))));
  const read = new Date(now.getTime() - 5 * 60_000);
  return {
    location: 'London',
    key: 'london-gb-2643743',
    background: null,
    forecast: {
      fetched_at: read.toISOString(),
      location: 'london-gb-2643743',
      forecast: {
        utc_offset_seconds: 0,
        current: { time: read.toISOString().slice(0, 16), temperature: 9.2, weather_code: 2, is_day: true },
        current_units: { temperature: '°C' },
        hourly: {
          time: hours.map(hour => `${localHour(hour)}:00`),
          temperature: hours.map(hour => (hour.getUTCHours() >= 8 && hour.getUTCHours() < 17 ? 11 : 7)),
          weather_code: hours.map(hour => (rain.has(localHour(hour)) ? 61 : 3))
        },
        daily: {
          time: days,
          temperature_max: days.map((_, index) => 11 + (index % 3)),
          temperature_min: days.map(() => 5),
          weather_code: days.map(day => (new Date(`${day}T12:00:00Z`).getUTCDay() === 0 ? 63 : 3)),
          sunrise: days.map(day => `${day}T07:12`),
          sunset: days.map(day => `${day}T16:08`)
        }
      }
    }
  };
}

/** Names longer than the boards have room for, to show they never push the layout about. */
const LONG = {
  station: 'Elephant & Castle Underground Station (Northern and Bakerloo lines, Elephant & Castle Shopping Centre)',
  tube: "Harrow & Wealdstone via Queen's Park, Willesden Junction and Stonebridge Park",
  bus: 'Oxford Circus, Regent Street, John Lewis and the West End via Trafalgar Square'
};

/**
 * The kiosk's departures (countdown-api's DeviceArrivals) read at `now` and timed from it: a Tube station's trains on
 * their platforms and a bus stop's buses, each with its vehicle, or with names far too long for the boards.
 */
function arrivalsAt(now: Date, hasLongNames: boolean) {
  const at = (minutes: number) => new Date(now.getTime() + minutes * 60_000).toISOString();
  const departure = (vehicle: string, line: string, destination: string, minutes: number, platform: string | null) => ({
    vehicle_id: vehicle,
    line,
    destination,
    expected_at: at(minutes),
    platform,
    mode: null
  });
  const stop = (id: string, name: string, mode: string, letter: string | null, departures: object[]) => ({
    source: 'tfl',
    id,
    departures: { fetched_at: now.toISOString(), stop_id: id, name, mode, stop_letter: letter, modes: [], departures }
  });
  return {
    stops: [
      stop('940GZZLUEAC', hasLongNames ? LONG.station : 'Elephant & Castle Underground Station', 'tube', null, [
        departure('031', 'Northern', 'High Barnet', 3, 'Northbound - Platform 1'),
        departure('057', 'Northern', 'Morden', 7, 'Southbound - Platform 2'),
        departure('212', 'Bakerloo', hasLongNames ? LONG.tube : 'Harrow & Wealdstone', 9, 'Northbound - Platform 3')
      ]),
      stop('490000077E', 'Elephant & Castle', 'bus', 'E', [
        departure('LX11AVC', '12', hasLongNames ? LONG.bus : 'Oxford Circus', 2, null),
        departure('LTZ1234', '343', 'New Cross', 6, null),
        departure('LX11AVD', '12', 'Oxford Circus', 11, null)
      ])
    ]
  };
}

/** Tube stations and bus stops near Elephant & Castle, each with four departures, for a kiosk with more stops. */
const NEARBY = [
  ['940GZZLUEAC', 'Elephant & Castle Underground Station', 'tube', ['Northern', 'Bakerloo']],
  ['940GZZLUKNG', 'Kennington Underground Station', 'tube', ['Northern', 'Northern']],
  ['490000077E', 'Elephant & Castle', 'bus', ['12', '343']],
  ['940GZZLUBOR', 'Borough Underground Station', 'tube', ['Northern', 'Northern']],
  ['940GZZLULBN', 'Lambeth North Underground Station', 'tube', ['Bakerloo', 'Bakerloo']],
  ['490000077F', 'Elephant & Castle', 'bus', ['35', '40']]
] as const;

/** The arrivals of a kiosk with the first `count` of NEARBY's stops, read at `now`. */
export function stationsAt(now: Date, count: number) {
  const at = (minutes: number) => new Date(now.getTime() + minutes * 60_000).toISOString();
  const destinations = ['Morden', 'High Barnet', 'Harrow & Wealdstone', 'Oxford Circus'];
  return {
    stops: NEARBY.slice(0, count).map(([id, name, mode, lines], stop) => ({
      source: 'tfl',
      id,
      departures: {
        fetched_at: now.toISOString(),
        stop_id: id,
        name,
        mode,
        stop_letter: mode === 'bus' ? id.slice(-1) : null,
        modes: [],
        departures: [0, 1, 2, 3].map(index => ({
          vehicle_id: `${id}-${index}`,
          line: lines[index % 2],
          destination: destinations[(index + stop) % destinations.length],
          expected_at: at(2 + stop + index * 4),
          platform: mode === 'bus' ? null : `Northbound - Platform ${index + 1}`,
          mode: null
        }))
      }
    }))
  };
}

/** A Tube line as TfL's line status answers it. */
function tubeLine(id: string, status: string, reason: string, validityPeriods: object[] = []) {
  return {
    id,
    name: id.charAt(0).toUpperCase() + id.slice(1),
    modeName: 'tube',
    lineStatuses: [{ statusSeverityDescription: status, reason, validityPeriods }]
  };
}

/** A line of the network as TfL's line status answers it. */
const line = (id: string, name: string, status = 'Good Service', reason?: string) => ({
  id,
  name,
  modeName: id === 'elizabeth' ? 'elizabeth-line' : 'tube',
  lineStatuses: [{ statusSeverityDescription: status, ...(reason && { reason }), validityPeriods: [] }]
});

/** Every Tube line and the Elizabeth line as TfL's /Line/Mode/tube,elizabeth-line/Status answers them at `now`. */
function tflNetworkAt(now: Date) {
  return {
    fetched_at: now.toISOString(),
    lines: [
      line('bakerloo', 'Bakerloo'),
      line('central', 'Central', 'Minor Delays', 'Central Line: Minor delays due to an earlier signal failure.'),
      line('circle', 'Circle'),
      line('district', 'District', 'Part Closure', "DISTRICT LINE: No service between Earl's Court and Wimbledon."),
      line('elizabeth', 'Elizabeth line'),
      line('hammersmith-city', 'Hammersmith & City'),
      line('jubilee', 'Jubilee'),
      line('metropolitan', 'Metropolitan'),
      line('northern', 'Northern'),
      line('piccadilly', 'Piccadilly'),
      line('victoria', 'Victoria'),
      line('waterloo-city', 'Waterloo & City', 'Service Closed')
    ]
  };
}

/**
 * The kiosk's notices (countdown-api's DeviceNotices) for a London postcode, read at `now`: a Tube line with severe
 * delays (and a model's short form of TfL's reason), one part closed and a weather warning; with `isQuiet`, nothing to
 * report. Either way, the
 * Tube's status, which the Dashboard shows when there are no notices.
 */
function noticesAt(now: Date, isQuiet: boolean) {
  const fetchedAt = now.toISOString();
  const at = (hours: number) => hoursFrom(now, hours).toISOString();
  const delays =
    'NORTHERN LINE: Severe delays between Morden and Kennington while we fix a signal failure at Clapham Common. ' +
    'GOOD SERVICE on the rest of the line.';
  return {
    postcode: 'SE17 3LL',
    country: 'GB',
    tfl_stops: isQuiet
      ? []
      : [
          {
            stop_id: '940GZZLUEAC',
            lines: {
              fetched_at: fetchedAt,
              stop_id: '940GZZLUEAC',
              lines: [
                tubeLine('northern', 'Severe Delays', delays),
                tubeLine(
                  'victoria',
                  'Part Closure',
                  'VICTORIA LINE: No service between Euston and Walthamstow Central while we carry out track ' +
                    'renewal works. Replacement buses operate.',
                  [{ fromDate: at(-24), toDate: at(48) }]
                )
              ],
              shorts: [
                {
                  text: delays,
                  title: 'Delays, Morden to Kennington',
                  summary: 'Morden to Kennington, signal failure at Clapham Common'
                }
              ]
            },
            stations: null
          }
        ],
    tfl_roads: null,
    met_office: isQuiet
      ? null
      : {
          fetched_at: fetchedAt,
          postcode: 'SE17 3LL',
          region: 'se',
          items: [
            {
              title: 'Yellow warning of rain affecting London & South East England',
              description: 'Heavy and persistent rain may lead to some flooding and travel disruption.',
              link: '',
              pub_date: ''
            }
          ]
        },
    bank_holidays: null,
    tfl_network: tflNetworkAt(now)
  };
}

/**
 * The notices of a London kiosk whose board has the e-paper screens' other kinds (countdown-api's DeviceNotices, read at
 * `now`): a lift out at its Tube station, a road closed after a collision near it and the Environment Agency's flood
 * warning and alert for the Thames, and nothing on the lines.
 */
function otherNoticesAt(now: Date) {
  const fetchedAt = now.toISOString();
  return {
    postcode: 'SE17 3LL',
    country: 'GB',
    tfl_stops: [
      {
        stop_id: '940GZZLUEAC',
        lines: null,
        stations: {
          fetched_at: fetchedAt,
          stop_id: '940GZZLUEAC',
          disruptions: [
            {
              commonName: 'Elephant & Castle Underground Station',
              description: 'ELEPHANT & CASTLE UNDERGROUND STATION: The lift to the Bakerloo line is out of service.',
              toDate: hoursFrom(now, 30).toISOString()
            }
          ],
          shorts: []
        }
      }
    ],
    tfl_roads: {
      fetched_at: fetchedAt,
      postcode: 'SE17 3LL',
      disruptions: [
        {
          id: 'TIMS-1',
          severity: 'Severe',
          category: 'Collisions',
          comments:
            '[A3] Kennington Park Road (SE11) (Lambeth) - Northbound closed at Kennington Cross after a collision.',
          endDateTime: hoursFrom(now, 3).toISOString()
        }
      ],
      shorts: []
    },
    met_office: null,
    bank_holidays: null,
    tfl_network: tflNetworkAt(now),
    entur_stops: [],
    floods: {
      fetched_at: fetchedAt,
      postcode: 'SE17 3LL',
      floods: {
        items: [
          {
            description: 'River Thames at Southwark',
            severity: 'Flood Warning',
            severityLevel: 2,
            floodAreaID: '062FWF46Southwrk'
          },
          {
            description: 'Lower River Effra',
            severity: 'Flood Alert',
            severityLevel: 3,
            floodAreaID: '062WAF60LowEffra'
          }
        ]
      }
    },
    metalerts: null,
    bins: null,
    nws: null,
    mta_alerts: null
  };
}

/**
 * The notices of a kiosk in Oslo with `enturStops` (countdown-api's EnturStopNotices) and MET Norway's warnings for its
 * place (`metalerts`, countdown-api's StoredMetAlerts): none of London's sources.
 */
const osloNotices = (enturStops: object[], metalerts: object | null = null) => ({
  postcode: '0150',
  country: 'NO',
  tfl_stops: [],
  tfl_roads: null,
  met_office: null,
  bank_holidays: null,
  tfl_network: null,
  entur_stops: enturStops,
  floods: null,
  metalerts
});

/**
 * The notices of a kiosk in New York with subway stops: the MTA's alerts in force naming a line (`mtaNetwork`,
 * countdown-api's StoredMtaAlerts), for its subway status panel, and none of London's or Oslo's sources.
 */
const newYorkNotices = (mtaNetwork: object, mtaAlerts: object | null = null) => ({
  postcode: '10036',
  country: 'US',
  tfl_stops: [],
  tfl_roads: null,
  met_office: null,
  bank_holidays: null,
  tfl_network: null,
  entur_stops: [],
  nws: null,
  mta_alerts: mtaAlerts,
  mta_network: mtaNetwork
});

/** One server-sent event. */
const message = (event: string, data: object) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;

interface FeedOptions {
  /** Names too long for the boards. */
  long?: boolean;
  /** Nothing on the notice board. */
  none?: boolean;
  /** The departures each stream sends instead (countdown-api's DeviceArrivals), asked as each opens. */
  arrivals?: () => object;
  /** The wait before the next stream that each stream asks for. */
  retryMs?: number | (() => number);
  /**
   * Notices as for a kiosk in Oslo instead: its Entur stops' situations (countdown-api's EnturStopNotices), and none
   * of London's sources.
   */
  enturStops?: () => object[];
  /** For the Oslo kiosk, MET Norway's warnings for its place (countdown-api's StoredMetAlerts). */
  metalerts?: object;
  /** The household's bin collection days (countdown-api's StoredBinCollections), on a kiosk in any of the cities. */
  bins?: object;
  /** A London board with the e-paper screens' other kinds of notice: a station's, a road's and flood warnings. */
  others?: boolean;
  /** Notices as for a kiosk in New York instead: the MTA's alerts naming a line (countdown-api's StoredMtaAlerts). */
  mtaNetwork?: () => object;
  /** For the New York kiosk, the MTA's alerts at its stations for its notice board (countdown-api's StoredMtaAlerts). */
  mtaAlerts?: object;
  /** With mtaNetwork, a kiosk with stops in both cities: London's notices and the Tube's status as well. */
  london?: boolean;
}

/**
 * What each of the feed's streams sends (see fakeFeed): the weather, departures and notices as read at `now`, as
 * countdown-api's DeviceWeather, DeviceArrivals and DeviceNotices. The visual tests hand the same to the Dashboard.
 */
export function feedAt(now: Date, options: FeedOptions = {}) {
  const {
    long = false,
    none = false,
    arrivals = () => arrivalsAt(now, long),
    enturStops,
    metalerts,
    bins,
    others = false,
    mtaNetwork,
    mtaAlerts,
    london = false
  } = options;
  const notices = () => {
    if (enturStops) return osloNotices(enturStops(), metalerts);
    if (mtaNetwork && london) return { ...noticesAt(now, none), entur_stops: [], mta_network: mtaNetwork() };
    if (mtaNetwork) return newYorkNotices(mtaNetwork(), mtaAlerts);
    return others ? otherNoticesAt(now) : { ...noticesAt(now, none), entur_stops: [] };
  };
  return { weather: weatherAt(now), arrivals: arrivals(), notices: { ...notices(), bins: bins ?? null } };
}

/**
 * Stands in for countdown-server's live feed (GET /api/devices/feed, countdown-api's getFeed) for an owned kiosk: each
 * stream sends the weather, departures and notices as read at `now` (the page's fixed clock, see feedAt) and then
 * ends, as the server's do; its `retry` keeps the next one a minute off unless `retryMs` says otherwise.
 */
export async function fakeFeed(page: Page, now: Date, options: FeedOptions = {}) {
  const { retryMs = 60_000 } = options;
  await page.route(FEED, route => {
    const cors = corsFor(route.request().headers()['origin']);
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
    const { weather, arrivals, notices } = feedAt(now, options);
    const events = [message('weather', weather), message('arrivals', arrivals), message('notices', notices)];
    return route.fulfill({
      status: 200,
      headers: { ...cors, 'Cache-Control': 'no-store' },
      contentType: 'text/event-stream',
      body: `retry: ${String(typeof retryMs === 'function' ? retryMs() : retryMs)}\n\n${events.join('')}`
    });
  });
}

/** The arrivals of a kiosk with a Tube station for each of `lines`' groups, each departure on the next of its lines, read at `now`. */
export function linesAt(now: Date, lines: readonly (readonly string[])[]) {
  const at = (minutes: number) => new Date(now.getTime() + minutes * 60_000).toISOString();
  return {
    stops: lines.map((names, stop) => {
      const id = `lines-${String(stop)}`;
      return {
        source: 'tfl',
        id,
        departures: {
          fetched_at: now.toISOString(),
          stop_id: id,
          name: `Station ${String(stop + 1)}`,
          mode: 'tube',
          stop_letter: null,
          modes: [],
          departures: names.map((lineName, index) => ({
            vehicle_id: `${id}-${String(index)}`,
            line: lineName,
            destination: 'Aldgate',
            expected_at: at(2 + index * 3),
            platform: `Westbound - Platform ${String(index + 1)}`,
            mode: null
          }))
        }
      };
    })
  };
}

const podcastsFixture = podcastsJson as { value: FakePodcasts };

interface FakeEpisode {
  id: string;
  title: string;
  published_at: string;
  duration_s: number;
  image_url: string | null;
  progress: { position_s: number; finished: boolean } | null;
}
interface FakePodcasts {
  fetched_at: string | null;
  shows: { id: string; title: string; image_url: string | null; pinned: boolean; episodes: FakeEpisode[] }[];
}

/** countdown-api's example shows (Dagsnytt 18, part-listened and played; Abels tårn, pinned), as getPodcasts answers. */
export const podcastsExample = (): FakePodcasts => structuredClone(podcastsFixture.value);

/** Where the fake episodes' audio is, for a test to answer with its own. */
const PODCAST_AUDIO = 'https://podkast.nrk.no/fil/**';

/**
 * A WAV file of `seconds` of silence, small enough to fake an episode with (8 kHz, 8-bit, mono): the audio element
 * plays it as it would NRK's MP3.
 */
export function silentWav(seconds: number): Buffer {
  const rate = 8000;
  const samples = rate * seconds;
  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + samples, 4);
  header.write('WAVEfmt ', 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(rate, 24);
  header.writeUInt32LE(rate, 28);
  header.writeUInt16LE(1, 32);
  header.writeUInt16LE(8, 34);
  header.write('data', 36);
  header.writeUInt32LE(samples, 40);
  return Buffer.concat([header, Buffer.alloc(samples, 128)]);
}

/**
 * Stands in for countdown-server's NRK podcasts for an owned kiosk (start it with fakeCountdownServer's `hasAccount`):
 * the owner's account (getAccount) with NRK linked, `podcasts` as getPodcasts answers them, and each episode's
 * playback (getPodcastPlayback): its audio at podkast.nrk.no, which the test answers with `audio`, played from its
 * progress in `podcasts`, and reported at `report`'s cadence. Returns the reports (putPodcastProgress) as they arrive.
 */
export async function fakePodcasts(
  page: Page,
  {
    podcasts = podcastsExample(),
    report = { first_after_s: 5, every_s: 30 },
    audio = silentWav(5)
  }: {
    podcasts?: FakePodcasts;
    report?: { first_after_s: number; every_s: number };
    audio?: Buffer;
  } = {}
) {
  const reports: { podcast: string; episode: string; position_s: number }[] = [];
  await page.route(`${API}/api/devices/account`, route => {
    const cors = corsFor(route.request().headers()['origin']);
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
    const account = { parcel: { linked: false }, spotify: { linked: true }, nrk: { linked: true } };
    return route.fulfill({ status: 200, headers: cors, json: account });
  });
  await page.route(`${API}/api/devices/podcasts`, route => {
    const cors = corsFor(route.request().headers()['origin']);
    const isPreflight = route.request().method() === 'OPTIONS';
    return route.fulfill(isPreflight ? { status: 204, headers: cors } : { status: 200, headers: cors, json: podcasts });
  });
  await page.route(`${API}/api/devices/podcasts/**`, route => {
    const request = route.request();
    const cors = corsFor(request.headers()['origin']);
    if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
    // /api/devices/podcasts/{podcast_id}/episodes/{episode_id}, and /progress after it for a report.
    const parts = new URL(request.url()).pathname.split('/', 8);
    const podcast = decodeURIComponent(parts[4] ?? '');
    const episode = decodeURIComponent(parts[6] ?? '');
    const progress = parts[7];
    if (progress === 'progress') {
      const { position_s } = request.postDataJSON() as { position_s: number };
      reports.push({ podcast, episode, position_s });
      return route.fulfill({ status: 204, headers: cors });
    }
    const found = podcasts.shows.find(show => show.id === podcast)?.episodes.find(item => item.id === episode);
    if (!found) return route.fulfill({ status: 404, headers: cors });
    const playback = {
      url: `https://podkast.nrk.no/fil/${podcast}/${episode}.mp3`,
      format: 'mp3',
      duration_s: found.duration_s,
      progress: found.progress,
      report
    };
    return route.fulfill({ status: 200, headers: cors, json: playback });
  });
  // Answered in ranges, as NRK's server does, so the player can seek.
  await page.route(PODCAST_AUDIO, route => {
    const range = /bytes=(\d+)-(\d*)/.exec(route.request().headers()['range'] ?? '');
    if (!range) return route.fulfill({ status: 200, contentType: 'audio/wav', body: audio });
    const start = Number(range[1]);
    const end = range[2] ? Math.min(Number(range[2]), audio.length - 1) : audio.length - 1;
    return route.fulfill({
      status: 206,
      contentType: 'audio/wav',
      headers: { 'Accept-Ranges': 'bytes', 'Content-Range': `bytes ${start}-${end}/${audio.length}` },
      body: audio.subarray(start, end + 1)
    });
  });
  return reports;
}
