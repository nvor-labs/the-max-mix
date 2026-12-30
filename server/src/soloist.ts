// Spotify Soloist, Spotify's headless Spotify Connect player, run by this service for whoever is active on the kiosk.
// The kiosk has one Soloist API key, its owner's, which countdown-server keeps for it. The app says who is active
// (POST /soloist/person), with the device secret; this fetches the kiosk's key from countdown-server (its key route
// answers no web page, on purpose), holds it in memory only, and runs Soloist with it and the person's own data folder,
// where Soloist keeps their Spotify session. The key is fetched again at every start, so a replaced key takes effect. Soloist takes the key on its command line, so its command is never logged.
// The key is asked for with one of the screen's access tokens once it has a client on that server, and with the device
// secret while it has none or no token can be had (device-auth.ts). Neither is ever logged.
import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { mkdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { COUNTDOWN_APIS } from './app-files.ts';
import { deviceAuth } from './device-auth.ts';
import type { SendAsDevice } from './device-auth.ts';
import type { GetBearerToken } from './oauth-client.ts';

// An absolute path, so nothing on PATH can stand in for it. kiosk-soloist-update installs it.
const SOLOIST = '/usr/local/bin/soloist';
const CACHE_MB = '200';
// Its WebSocket API, which soloist-socket.ts joins to the app.
const SOLOIST_WS = '127.0.0.1:7342';
// Soloist's exit code for a build past its 90 days: kiosk-soloist-update fetches the next one.
const EXPIRED = 10;
const RESTART_MS = 10_000;
const EXPIRED_RETRY_MS = 60 * 60_000;
const STOP_MS = 5000;
/** How long to wait for a Soloist sent SIGKILL to exit before going on without it, so a stuck one stops nothing else. */
const KILL_WAIT_MS = 5000;
const FETCH_TIMEOUT_MS = 15_000;
const MAX_TEXT = 512;

/** Who Soloist plays for, and how to ask countdown-server for their key. */
export interface SoloistRequest {
  /** Their Spotify user ID, which names their data folder here. */
  person: string;
  /** countdown-server's API origin. */
  server: string;
  /** The device secret. */
  secret: string;
}

/** Printable ASCII without spaces, as keys and secrets are. */
function isToken(value: unknown): value is string {
  if (typeof value !== 'string' || value.length === 0 || value.length > MAX_TEXT) return false;
  for (let index = 0; index < value.length; index += 1) {
    const code = value.codePointAt(index) ?? 0;
    if (code <= 0x20 || code > 0x7e) return false;
  }
  return true;
}

/**
 * The countdown-server origins the device secret may go to: both servers' screens' API (app-files.ts), unless the
 * caller names its own.
 */
const COUNTDOWN_API_ORIGINS: ReadonlySet<string> = new Set(COUNTDOWN_APIS);

/** A Spotify ID, which also names a folder: letters, digits, '.', '_' and '-', not starting with a dot. */
const isPerson = (value: unknown): value is string => typeof value === 'string' && /^[\w-][\w.-]{0,127}$/.test(value);

/** Whose session the body of POST /soloist/forget names, or null when it names nobody. */
export function validSoloistPerson(body: unknown): string | null {
  const person = (body as { person?: unknown } | null)?.person;
  return isPerson(person) ? person : null;
}

/**
 * The body of POST /soloist/person as a request, or null when it is not one. Its server has to be one of
 * `allowedServers`, since the device secret is sent there.
 */
export function validSoloistRequest(
  body: unknown,
  allowedServers: ReadonlySet<string> = COUNTDOWN_API_ORIGINS
): SoloistRequest | null {
  if (typeof body !== 'object' || body === null) return null;
  const { person, server, secret } = body as Record<string, unknown>;
  if (typeof server !== 'string' || !isPerson(person) || !isToken(secret)) return null;
  let url: URL;
  try {
    url = new URL(server);
  } catch {
    return null;
  }
  return url.protocol === 'https:' && allowedServers.has(url.origin) ? { person, server: url.origin, secret } : null;
}

/** What fetching the kiosk's key gave: the key, or why there is none. */
export type KeyResult = { key: string } | { error: 'no-key' | 'not-paired' | 'unknown-device' | 'failed' };
export type FetchKey = (request: SoloistRequest) => Promise<KeyResult>;

/**
 * Asks countdown-server for the kiosk's key (GET /api/devices/soloist/key), as `sendAsDevice` sends it: with a token
 * while the screen has a client on that server, else with the device secret, which is all it sends when none is given.
 * A 401 is `unknown-device` only once the secret got one too.
 */
export async function fetchSoloistKey(
  { server, secret }: SoloistRequest,
  sendAsDevice: SendAsDevice = deviceAuth()
): Promise<KeyResult> {
  const url = new URL('/api/devices/soloist/key', server);
  try {
    const response = await sendAsDevice(server, secret, bearer =>
      fetch(url, {
        headers: { Authorization: `Bearer ${bearer}` },
        redirect: 'error',
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS)
      })
    );
    if (response.status === 404) return { error: 'no-key' };
    if (response.status === 409) return { error: 'not-paired' };
    if (response.status === 401) return { error: 'unknown-device' };
    if (!response.ok) return { error: 'failed' };
    const key = ((await response.json()) as { api_key?: unknown } | null)?.api_key;
    return isToken(key) ? { key } : { error: 'failed' };
  } catch {
    return { error: 'failed' };
  }
}

/** Where the key is kept beside countdown-server, for testing the setup wizard (test-setup.ts). */
export interface KeptKeys {
  /** Hears each key countdown-server gave. */
  remember: (key: string) => Promise<void>;
  /** The key last kept, or null; asked for when countdown-server has none for the device. */
  recall: () => Promise<string | null>;
}

type Spawn = (args: string[]) => ChildProcess;

const spawnSoloist: Spawn = args =>
  // Soloist's own lines go to this service's journal (passed on by #watchOutput, which reads its device id from them);
  // its command line, which holds the key, is never printed.
  spawn(SOLOIST, args, { stdio: ['ignore', 'pipe', 'pipe'] });

/**
 * The device id in the line Soloist prints once it is ready ("ready, device_name=… device_id=…"), or null for any other
 * line. Soloist's WebSocket API never names its device id, and without it the app has to find it in Spotify's Web API
 * device list, which a used-up quota refuses.
 */
export function soloistDeviceId(line: string): string | null {
  return /\bready\b/.test(line) ? (/\bdevice_id=([\w.:-]{1,128})/.exec(line)?.[1] ?? null) : null;
}

export type SoloistState =
  'stopped' | 'starting' | 'playing' | 'no-key' | 'not-paired' | 'unknown-device' | 'failed' | 'expired';

interface SoloistOptions {
  /** The folder that holds a data folder per person. */
  stateDir: string;
  /** The name it goes by in Spotify Connect: the kiosk's (kiosk-name.ts), which people pick on their phone. */
  deviceName: string;
  fetchKey?: FetchKey;
  keptKeys?: KeptKeys;
  /**
   * The screen's access tokens (oauth-client.ts's getBearerToken). With it, the key is asked for with a token while the
   * screen has a client on the request's server; without it, or with no client there, with the device secret.
   */
  getBearerToken?: GetBearerToken | undefined;
  spawn?: Spawn;
  restartMs?: number;
  log?: (line: string) => void;
  /** Hears when the key is asked for with the secret although the screen has a client (device-auth.ts). */
  warn?: (line: string) => void;
  /** Soloist's device id once it printed it, and null whenever it (re)starts or stops. */
  onDeviceId?: (id: string | null) => void;
}

const isSameRequest = (a: SoloistRequest | null, b: SoloistRequest) =>
  a?.person === b.person && a.server === b.server && a.secret === b.secret;

/** Runs one Soloist at a time, for the person last asked for, and starts it again when it stops. */
export class SoloistPlayer {
  readonly #stateDir: string;
  readonly #deviceName: string;
  readonly #fetchKey: FetchKey;
  readonly #keptKeys: KeptKeys | undefined;
  readonly #spawn: Spawn;
  readonly #restartMs: number;
  readonly #log: (line: string) => void;
  readonly #onDeviceId: (id: string | null) => void;
  #request: SoloistRequest | null = null;
  #child: ChildProcess | null = null;
  #state: SoloistState = 'stopped';
  #timer: ReturnType<typeof setTimeout> | undefined;
  // Bumped by every change of person, so a start that was overtaken drops what it fetched.
  #generation = 0;
  // Bumped by every play and stop, so one that a later one overtook while it waited leaves the work to that one.
  #asks = 0;
  // The start or stop under way, which the next one waits for: a Soloist still stopping holds its port, and two
  // starts at once would leave one of them running with nothing to stop it.
  #transition: Promise<unknown> = Promise.resolve();

  constructor(options: SoloistOptions) {
    this.#stateDir = options.stateDir;
    this.#deviceName = options.deviceName;
    const warn =
      options.warn ??
      (line => {
        console.warn(line);
      });
    const sendAsDevice = deviceAuth({
      getBearerToken: options.getBearerToken,
      onFallback: (line, reason) => {
        // Whoever hands the tokens out says so itself when Pocket ID cannot be reached, as when the Pi is offline.
        if (reason !== 'unreachable') warn(`Soloist: ${line}`);
      }
    });
    this.#fetchKey = options.fetchKey ?? (request => fetchSoloistKey(request, sendAsDevice));
    this.#keptKeys = options.keptKeys;
    this.#spawn = options.spawn ?? spawnSoloist;
    this.#restartMs = options.restartMs ?? RESTART_MS;
    this.#onDeviceId =
      options.onDeviceId ??
      (() => {
        // Nobody asked.
      });
    this.#log =
      options.log ??
      (line => {
        console.info(line);
      });
  }

  /** The key countdown-server has for the device, which is then kept, or the kept one when it has none. */
  async #key(request: SoloistRequest): Promise<KeyResult> {
    const result = await this.#fetchKey(request);
    if (!this.#keptKeys) return result;
    try {
      if ('key' in result) {
        await this.#keptKeys.remember(result.key);
      } else if (result.error === 'no-key') {
        const key = await this.#keptKeys.recall();
        if (key !== null) return { key };
      }
    } catch (error) {
      this.#log(`Soloist: the kept key: ${(error as Error).message}`);
    }
    return result;
  }

  /** Runs `step` once the start or stop under way is over. */
  async #serially<T>(step: () => Promise<T>): Promise<T> {
    const previous = this.#transition;
    const next = (async () => {
      await previous;
      return step();
    })();
    // A step that fails is the caller's to hear of; the next one goes ahead all the same.
    this.#transition = Promise.allSettled([next]);
    return next;
  }

  #later(ms: number): void {
    clearTimeout(this.#timer);
    const generation = this.#generation;
    this.#timer = setTimeout(() => {
      void this.#serially(async () => (generation === this.#generation ? this.#start() : this.#state));
    }, ms);
  }

  #dataDir(person: string): string {
    return path.join(this.#stateDir, 'people', person);
  }

  async #start(): Promise<SoloistState> {
    const generation = ++this.#generation;
    const request = this.#request;
    if (!request) return this.#state;
    this.#state = 'starting';
    const result = await this.#key(request);
    if (generation !== this.#generation) return this.#state;
    if ('error' in result) {
      this.#state = result.error;
      this.#log(`Soloist: no key for ${request.person} (${result.error})`);
      if (result.error === 'failed') this.#later(this.#restartMs);
      return this.#state;
    }
    const dataDir = this.#dataDir(request.person);
    try {
      await mkdir(dataDir, { recursive: true, mode: 0o700 });
    } catch (error) {
      if (generation !== this.#generation) return this.#state;
      this.#state = 'failed';
      this.#log(`Soloist: no data folder for ${request.person} (${(error as Error).message})`);
      this.#later(this.#restartMs);
      return this.#state;
    }
    if (generation !== this.#generation) return this.#state;
    const child = this.#spawn([
      '--device-name',
      this.#deviceName,
      '--cache-size',
      CACHE_MB,
      '--ws',
      SOLOIST_WS,
      '--data-dir',
      dataDir,
      '--api-key',
      result.key
    ]);
    this.#child = child;
    this.#onDeviceId(null);
    this.#watchOutput(child);
    this.#state = 'playing';
    this.#log(`Soloist: started for ${request.person}`);
    const ended = (code: number | null) => {
      if (this.#child !== child) return;
      this.#child = null;
      this.#onDeviceId(null);
      if (code === EXPIRED) {
        this.#state = 'expired';
        this.#log('Soloist: this build has expired; trying again once a new one is installed');
        this.#later(EXPIRED_RETRY_MS);
      } else {
        this.#state = 'failed';
        this.#log(`Soloist: stopped (${String(code)}), starting it again`);
        this.#later(this.#restartMs);
      }
    };
    child.on('exit', ended);
    child.on('error', () => {
      ended(null);
    });
    return this.#state;
  }

  /** Passes Soloist's output on to this service's own, line by line, and reads its device id from it. */
  #watchOutput(child: ChildProcess): void {
    const watch = (stream: NodeJS.ReadableStream | null | undefined, out: NodeJS.WritableStream) => {
      if (!stream) return;
      let rest = '';
      stream.setEncoding('utf8');
      stream.on('data', (chunk: string) => {
        out.write(chunk);
        const lines = (rest + chunk).split('\n');
        rest = lines.pop() ?? '';
        for (const line of lines) {
          const id = soloistDeviceId(line);
          if (id && this.#child === child) this.#onDeviceId(id);
        }
        // A line that never ends is not kept forever.
        if (rest.length > 4096) rest = '';
      });
    };
    watch(child.stdout, process.stdout);
    watch(child.stderr, process.stderr);
  }

  async #stopChild(): Promise<void> {
    clearTimeout(this.#timer);
    const child = this.#child;
    this.#child = null;
    if (child?.exitCode !== null || child.signalCode !== null) return;
    await new Promise<void>(resolve => {
      const done = () => {
        clearTimeout(kill);
        clearTimeout(giveUp);
        child.off('exit', done);
        child.off('error', done);
        resolve();
      };
      // One that could not be started (or killed) says so with an error, and never exits.
      child.once('exit', done);
      child.once('error', done);
      const kill = setTimeout(() => child.kill('SIGKILL'), STOP_MS);
      const giveUp = setTimeout(() => {
        this.#log('Soloist: did not exit after SIGKILL; going on without it');
        done();
      }, STOP_MS + KILL_WAIT_MS);
      child.kill('SIGTERM');
    });
  }

  async #stopThen(after?: () => Promise<void>): Promise<void> {
    this.#request = null;
    this.#generation += 1;
    this.#asks += 1;
    await this.#serially(async () => {
      await this.#stopChild();
      this.#onDeviceId(null);
      this.#state = 'stopped';
      await after?.();
    });
  }

  /** Who it plays for, or null while it is stopped. */
  get person(): string | null {
    return this.#request?.person ?? null;
  }

  get state(): SoloistState {
    return this.#state;
  }

  /**
   * Runs Soloist for `request.person`: nothing changes while it already plays for them. Resolves with the state, which
   * for a play that a later play or stop overtook is the state when its turn came.
   */
  async play(request: SoloistRequest): Promise<SoloistState> {
    if (isSameRequest(this.#request, request) && (this.#state === 'playing' || this.#state === 'starting')) {
      return this.#state;
    }
    this.#request = request;
    this.#generation += 1;
    const ask = ++this.#asks;
    return this.#serially(async () => {
      if (ask !== this.#asks) return this.#state;
      await this.#stopChild();
      return this.#start();
    });
  }

  /** Stops Soloist until someone is asked for again. */
  async stop(): Promise<void> {
    await this.#stopThen();
  }

  /**
   * Deletes `person`'s data folder, which their Spotify session is in, and stops Soloist first if it plays for them.
   * It plays on for anyone else.
   */
  async forget(person: string): Promise<void> {
    const remove = () => rm(this.#dataDir(person), { recursive: true, force: true });
    // In the same step as the stop, so no Soloist can start in between and write the session back.
    await (this.person === person ? this.#stopThen(remove) : this.#serially(remove));
  }
}
