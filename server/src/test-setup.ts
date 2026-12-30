// The owner's setup, kept for testing the setup wizard ("Keep my setup for testing" in the debug console). While it is
// on, this keeps a copy of what the wizard asks for, and holding the logo in the wizard puts back what is missing
// (web/src/countdown/testSetup.ts), so a kiosk that was wiped to try the wizard need not go through all of it by hand.
//
// The copy is one file on /data, which a factory reset keeps (kiosk-first-boot.ts RESET_KEEPS). It holds the Wi-Fi's
// password, the Spotify sign-ins, the device secrets and the Soloist key, so it is the kiosk user's alone, nothing of it
// is logged, and it is there only while the switch is on: the file is the switch. The Bluetooth keys are root's, and
// kiosk-bonds.ts keeps those apart.
//
// A save merges: something missing or blank never replaces what is kept, as a run of the wizard has little to save
// before its end.
import { mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { Action } from './actions.ts';
import { COUNTDOWN_APIS } from './app-files.ts';
import { writeAtomic } from './atomic-file.ts';
import { describeError } from './http.ts';
import type { ConnectRequest, ConnectResult } from './nmcli.ts';
import { parseConnectRequest } from './nmcli.ts';
import { readPhones, savePhone } from './phone-pairing.ts';
import type { PairedPhone } from './phone-pairing.ts';
import { parseIdentity, REGISTRY_API, registryFile as identityFile } from './registry.ts';

/** Where it is kept (DATA_PATHS.testSetup on the data partition); tmpfiles.d gives its folder to the kiosk user. */
export const TEST_SETUP_FILE = '/data/the-max-mix/test-setup/saved.json';
/** The most the app may send to be kept: two configs, and the people with their pictures' addresses. */
export const MAX_SAVE = 256 * 1024;
/** Of a Soloist data folder, only its small files are kept: the session, not the sound it caches (200 MB). */
const MAX_SESSION_FILE = 64 * 1024;
const MAX_SESSION = 256 * 1024;
const MAX_SESSION_FILES = 50;
/** How long after Soloist signed in its folder is read, so that it has written its session. */
const SETTLE_MS = 5000;

/** The kiosk's device on one countdown-server, and the last config the app had from it, as JSON. */
interface KeptDevice {
  deviceId: string;
  secret: string;
  config: string | null;
}

/** The files of a Soloist data folder, in base64 by their path in it. */
type Session = Record<string, string>;

interface Saved {
  wifi: ConnectRequest | null;
  /** The app's people list (web/src/spotify/auth.ts), as it stores it. */
  people: string | null;
  /** By countdown-server API. */
  devices: Record<string, KeptDevice>;
  soloistKey: string | null;
  /** By person. */
  sessions: Record<string, Session>;
  phones: PairedPhone[];
}

export const NOTHING_SAVED: Saved = {
  wifi: null,
  people: null,
  devices: {},
  soloistKey: null,
  sessions: {},
  phones: []
};

/** What the app sends to be kept. */
export type SaveRequest = Partial<Pick<Saved, 'people' | 'devices'>>;

const fieldsOf = (value: unknown): Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {};

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
}

/** The sections the wizard's Location sets, each with whether it says anything. */
const PLACE_SECTIONS: Record<string, (section: Record<string, unknown>) => boolean> = {
  arrivals: section => Array.isArray(section['stops']) && section['stops'].length > 0,
  weather: section => typeof section['key'] === 'string',
  notice_board: section => typeof section['postcode'] === 'string'
};

/** `config` with the kept one's place, postcode and stops where it has none of its own. */
function mergeConfig(kept: string | null, config: string | null): string | null {
  if (kept === null || config === null) return config ?? kept;
  const merged = fieldsOf(parseJson(config));
  const before = fieldsOf(parseJson(kept));
  for (const [section, isSet] of Object.entries(PLACE_SECTIONS)) {
    if (!isSet(fieldsOf(merged[section])) && isSet(fieldsOf(before[section]))) merged[section] = before[section];
  }
  return JSON.stringify(merged);
}

/** `saved` with what `update` has to say; nothing that is missing or blank in it replaces what is kept. */
export function mergeSaved(saved: Saved, update: Partial<Saved>): Saved {
  const devices = { ...saved.devices };
  const updated = Object.entries(update.devices ?? {});
  for (const [api, device] of updated) {
    devices[api] = { ...device, config: mergeConfig(devices[api]?.config ?? null, device.config) };
  }
  const phones = new Map([...saved.phones, ...(update.phones ?? [])].map(phone => [phone.address, phone]));
  return {
    wifi: update.wifi ?? saved.wifi,
    people: update.people ?? saved.people,
    devices,
    soloistKey: update.soloistKey ?? saved.soloistKey,
    sessions: { ...saved.sessions, ...update.sessions },
    phones: Object.values(Object.fromEntries(phones))
  };
}

/** The devices in `value`, by the countdown-server APIs known here; anything that is not one is left out. */
function parseDevices(value: unknown): Record<string, KeptDevice> {
  const given = fieldsOf(value);
  return Object.fromEntries(
    COUNTDOWN_APIS.flatMap(api => {
      const identity = parseIdentity(given[api]);
      const { config } = fieldsOf(given[api]);
      return identity ? [[api, { ...identity, config: typeof config === 'string' ? config : null }]] : [];
    })
  );
}

/** A people list with someone signed in, as the app stores it; null for any other. */
function parsePeople(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const { people } = fieldsOf(parseJson(value));
  const isSignedIn = (person: unknown) => {
    const { refreshToken } = fieldsOf(person);
    return typeof refreshToken === 'string' && refreshToken !== '';
  };
  return Array.isArray(people) && people.some(person => isSignedIn(person)) ? value : null;
}

/** The body of POST /test-setup/save, less anything in it that is not to be kept; null when it is no request. */
export function parseSaveRequest(body: unknown): SaveRequest | null {
  if (typeof body !== 'object' || body === null) return null;
  const { people, devices } = body as Record<string, unknown>;
  const kept = parsePeople(people);
  return {
    ...(kept !== null && { people: kept }),
    ...(devices !== undefined && { devices: parseDevices(devices) })
  };
}

/** The kept file's content, each part checked by itself, so that one that is off does not lose the rest. */
function parseSaved(text: string): Saved {
  const { wifi, people, devices, soloistKey, sessions, phones } = fieldsOf(parseJson(text));
  const isPhone = (phone: unknown): phone is PairedPhone => {
    const { address, name, pairedAt } = fieldsOf(phone);
    return typeof address === 'string' && typeof name === 'string' && typeof pairedAt === 'number';
  };
  return {
    wifi: parseConnectRequest(wifi),
    people: parsePeople(people),
    devices: parseDevices(devices),
    soloistKey: typeof soloistKey === 'string' ? soloistKey : null,
    sessions: Object.fromEntries(
      Object.entries(fieldsOf(sessions)).map(([person, session]) => [
        person,
        Object.fromEntries(
          Object.entries(fieldsOf(session)).filter((entry): entry is [string, string] => typeof entry[1] === 'string')
        )
      ])
    ),
    phones: Array.isArray(phones) ? phones.filter(phone => isPhone(phone)) : []
  };
}

/** The small files of a Soloist data folder, those nearest its top first, and none of a cache. */
async function readSession(folder: string): Promise<Session> {
  const entries = await readdir(folder, { recursive: true, withFileTypes: true });
  const names = entries
    .filter(entry => entry.isFile())
    .map(entry => path.relative(folder, path.join(entry.parentPath, entry.name)))
    .filter(name => !/cache/i.test(path.dirname(name)))
    .toSorted((a, b) => a.split(path.sep).length - b.split(path.sep).length || a.localeCompare(b));
  const session: Session = {};
  let left = MAX_SESSION;
  for (const name of names) {
    if (Object.keys(session).length >= MAX_SESSION_FILES) break;
    const file = path.join(folder, name);
    // eslint-disable-next-line no-await-in-loop -- a few small files, until there are enough
    const { size } = await stat(file);
    if (size > MAX_SESSION_FILE || size > left) continue;
    // eslint-disable-next-line no-await-in-loop -- see above
    session[name] = (await readFile(file)).toString('base64');
    left -= size;
  }
  return session;
}

/** Puts a session's files in `folder`; a name that leads out of it is left out. */
async function writeSession(folder: string, session: Session): Promise<void> {
  await Promise.all(
    Object.entries(session).map(async ([name, content]) => {
      const file = path.resolve(folder, name);
      if (!file.startsWith(`${path.resolve(folder)}${path.sep}`)) return;
      await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
      await writeFile(file, Buffer.from(content, 'base64'), { mode: 0o600 });
    })
  );
}

/** Runs `step` once `previous` is over, however that went, which is its own caller's to hear. */
async function afterwards<T>(previous: Promise<unknown>, step: () => Promise<T>): Promise<T> {
  await Promise.allSettled([previous]);
  return step();
}

async function isThere(file: string): Promise<boolean> {
  try {
    await stat(file);
    return true;
  } catch {
    return false;
  }
}

/** What the app is told (GET /test-setup): whether it is on, how far a restore is, and what the app itself keeps. */
interface TestSetupState extends Pick<Saved, 'people' | 'devices'> {
  on: boolean;
  /** A restore was asked for, and the app has not said yet that it has everything. */
  restoring: boolean;
  /** The Pi is joining the kept network. */
  joining: boolean;
}

export interface TestSetup {
  state: () => Promise<TestSetupState>;
  /** Off deletes everything kept. */
  setOn: (isOn: boolean) => Promise<void>;
  /** Keeps what the app sent, and what the Pi itself has by now; nothing while it is off. */
  save: (request: SaveRequest) => Promise<void>;
  /**
   * Puts back what the Pi itself has none of, and has the app do the same with its part; false with nothing kept. It
   * does not wait for the network it joins.
   */
  restore: () => Promise<boolean>;
  /** The app has everything: the restore is over. */
  done: () => Promise<void>;
  /** Soloist is signed in for this person: their data folder is worth keeping, and is not to be replaced. */
  signedIn: (person: string) => void;
  /** Their session was deleted (Set up again from Account): the kept one may be put back. */
  signedOut: (person: string) => void;
  /** The Soloist key, kept as it is fetched, for a device countdown-server has none for (soloist.ts). */
  keys: { remember: (key: string) => Promise<void>; recall: () => Promise<string | null> };
}

interface Options {
  /** The kept file (TEST_SETUP_FILE on the Pi). */
  file: string;
  /** There while a restore is under way: beside the kiosk user's state, which a reset wipes. */
  markerFile: string;
  registryFile: string;
  phonesFile: string;
  soloistStateDir: string;
  wifi: {
    /** The network the Pi is on, with its password (Nmcli.joined). */
    joined: () => Promise<ConnectRequest | null>;
    /** Whether it is on no network, or runs the setup hotspot, which `connect` ends. */
    isOffline: () => boolean;
    connect: (request: ConnectRequest) => Promise<ConnectResult>;
  };
  stopSoloist: () => Promise<void>;
  perform: (action: Action) => Promise<void>;
  settleMs?: number;
  log?: (line: string) => void;
}

export function testSetup({
  file,
  markerFile,
  registryFile,
  phonesFile,
  soloistStateDir,
  wifi,
  stopSoloist,
  perform,
  settleMs = SETTLE_MS,
  log = line => {
    console.warn(line);
  }
}: Options): TestSetup {
  const registry = identityFile(registryFile);
  const signedInPeople = new Set<string>();
  const folderOf = (person: string) => path.join(soloistStateDir, 'people', person);
  let isJoining = false;
  let keptBonds = '';
  // Held while the switch is off too: Soloist asks for its key only as it starts, which may be long before.
  let fetchedKey: string | null = null;

  // One change of the file at a time: each starts from what the last one left.
  let changing: Promise<unknown> = Promise.resolve();
  const inTurn = <T>(step: () => Promise<T>): Promise<T> => {
    const next = afterwards(changing, step);
    changing = next;
    return next;
  };

  /** Each part of it by itself: one the Pi cannot give or take now does not stop the others. */
  const attempt = async <T>(what: string, step: () => Promise<T>): Promise<T | null> => {
    try {
      return await step();
    } catch (error) {
      log(`Kept setup: ${what}: ${describeError(error)}`);
      return null;
    }
  };

  /** What is kept; null while it is off. */
  const read = async (): Promise<Saved | null> => {
    try {
      return parseSaved(await readFile(file, 'utf8'));
    } catch {
      return null;
    }
  };
  const write = (saved: Saved) => writeAtomic(file, `${JSON.stringify(saved)}\n`, { mode: 0o600 });

  /** Merges `update` into what is kept, when that changes it. */
  const keep = async (update: Partial<Saved>): Promise<void> => {
    const saved = await read();
    if (saved === null) return;
    const next = mergeSaved(saved, update);
    if (JSON.stringify(next) !== JSON.stringify(saved)) await write(next);
  };

  /** What the Pi itself has of a setup now. */
  const collect = async (): Promise<Partial<Saved>> => {
    const [joined, identity, phones, sessions] = await Promise.all([
      attempt('the network', wifi.joined),
      registry.read(),
      readPhones(phonesFile),
      Promise.all(
        [...signedInPeople].map(async person => {
          const session = await attempt('a Soloist session', () => readSession(folderOf(person)));
          return session && Object.keys(session).length > 0 ? ([person, session] as const) : null;
        })
      )
    ]);
    // Root keeps the phones' keys, each time the phones change.
    const bonds = JSON.stringify(phones);
    if (bonds !== keptBonds && phones.length > 0) {
      keptBonds = bonds;
      await attempt('the Bluetooth keys', () => perform('bonds-save'));
    }
    return {
      wifi: joined,
      phones,
      soloistKey: fetchedKey,
      sessions: Object.fromEntries(sessions.filter(session => session !== null)),
      ...(identity && { devices: { [REGISTRY_API]: { ...identity, config: null } } })
    };
  };

  const saveNow = async (request: SaveRequest): Promise<void> => {
    if ((await read()) === null) return;
    await keep(await collect());
    await keep(request);
  };

  const join = async (network: ConnectRequest): Promise<void> => {
    isJoining = true;
    const result = await attempt('joining the network', () => wifi.connect(network));
    if (result && !result.ok) log(`Kept setup: could not join the network: ${result.error}`);
    isJoining = false;
  };

  const restoreSessions = async (saved: Saved): Promise<void> => {
    const sessions = Object.entries(saved.sessions).filter(([person]) => !signedInPeople.has(person));
    if (sessions.length === 0) return;
    // It would write its own files over these as it stops.
    await stopSoloist();
    await Promise.all(sessions.map(([person, session]) => writeSession(folderOf(person), session)));
  };

  const restoreRegistry = async (saved: Saved): Promise<void> => {
    const device = saved.devices[REGISTRY_API];
    if (!device) return;
    const current = await registry.read();
    if (current) return;
    await registry.write({ deviceId: device.deviceId, secret: device.secret });
    // As after pairing (POST /registry).
    await perform('tailscale-join');
  };

  const restorePhones = async (saved: Saved): Promise<void> => {
    const known = new Set((await readPhones(phonesFile)).map(({ address }) => address));
    for (const phone of saved.phones) {
      if (known.has(phone.address)) continue;
      // eslint-disable-next-line no-await-in-loop -- each writes the whole list
      await savePhone(phonesFile, phone);
    }
  };

  const hasPutBack = async (): Promise<boolean> => {
    const saved = await read();
    if (saved === null || (saved.people === null && Object.keys(saved.devices).length === 0)) return false;
    await mkdir(path.dirname(markerFile), { recursive: true, mode: 0o700 });
    await writeAtomic(markerFile, '', { mode: 0o600 });
    await attempt('the production device', () => restoreRegistry(saved));
    await attempt('the phones', () => restorePhones(saved));
    await attempt('the Soloist sessions', () => restoreSessions(saved));
    await attempt('the Bluetooth keys', () => perform('bonds-restore'));
    if (!isJoining && saved.wifi && wifi.isOffline()) void join(saved.wifi);
    return true;
  };

  const done = () => rm(markerFile, { force: true });

  return {
    state: async () => {
      const saved = await read();
      const isRestoring = saved !== null && (await isThere(markerFile));
      return {
        on: saved !== null,
        restoring: isRestoring,
        joining: isJoining,
        people: saved?.people ?? null,
        devices: saved?.devices ?? {}
      };
    },
    setOn: isOn =>
      inTurn(async () => {
        if (isOn) {
          if ((await read()) === null) await write(NOTHING_SAVED);
          return;
        }
        keptBonds = '';
        await rm(file, { force: true });
        await done();
        await attempt('the Bluetooth keys', () => perform('bonds-forget'));
      }),
    save: request => inTurn(() => saveNow(request)),
    restore: () => inTurn(hasPutBack),
    done,
    signedIn: person => {
      if (signedInPeople.has(person)) return;
      signedInPeople.add(person);
      setTimeout(() => {
        void attempt('after a sign-in', () => inTurn(() => saveNow({})));
      }, settleMs).unref();
    },
    signedOut: person => {
      signedInPeople.delete(person);
    },
    keys: {
      remember: key => {
        fetchedKey = key;
        return inTurn(() => keep({ soloistKey: key }));
      },
      recall: async () => (await read())?.soloistKey ?? null
    }
  };
}
