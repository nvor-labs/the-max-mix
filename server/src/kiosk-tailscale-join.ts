// kiosk-tailscale-join.service, run as root after pairing (kiosk-server's POST /registry) and whenever the network comes
// up (50-kiosk-online): joins the owner's tailnet without a `sudo tailscale up` by hand. It asks the production
// countdown-server for a short-lived auth key with the Pi's identity there (registry.ts) and hands it to `tailscale up`
// in a root-only file. The key never passes through the browser or kiosk-server, and is never logged: the journal is
// readable by the kiosk user and its lines are sent in health reports. The key is not pre-approved, so the node then
// waits for the admin's approval in Tailscale's console.
// It asks with an access token of the Pi's client on the production server, which kiosk-server keeps beside the
// identity (oauth-client.ts) and this exchanges at production's Pocket ID itself, and with the identity's secret while
// there is no client or no token can be had (device-auth.ts). Neither is ever logged.
import { mkdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { deviceAuth, deviceAuthFromFile } from './device-auth.ts';
import type { SendAsDevice } from './device-auth.ts';
import { useJournalPriorities } from './journal.ts';
import { REGISTRY_API, REGISTRY_FILE, registryFile } from './registry.ts';
import type { RegistryIdentity } from './registry.ts';
import { runCommand } from './run-command.ts';
import type { Run } from './run-command.ts';
import { backendState } from './tailscale.ts';

const FETCH_TIMEOUT_MS = 30_000;
/** `tailscale up` gives up after 30 s by itself (--timeout); this is the limit on the command as a whole. */
const UP_TIMEOUT_MS = 45_000;
/** How often, and how long apart, the state is read again while tailscaled is still starting. */
const SETTLE_TRIES = 10;
const SETTLE_MS = 1000;
/** The unit's RuntimeDirectory (mode 0700, root's), which systemd names in RUNTIME_DIRECTORY and removes afterwards. */
const RUNTIME_DIR = '/run/kiosk-tailscale-join';

/** What asking for a key gave: the key, the status of any other answer, or no answer at all. */
export type KeyAnswer = { key: string } | { status: number } | { error: 'unreachable' | 'no-key' };

/**
 * Asks the registry for an auth key (POST /api/devices/tailscale/key, 200 {"key"}), as `sendAsDevice` sends it: the
 * helper's own (joinIO) asks with a token of the Pi's production client, and with the secret while there is no client or
 * no token can be had; with none given, always with the secret. Only a 401 is asked again, and that one made no key.
 * Any other answer is its status: 401 unknown device (once the secret got one too), 409 not a paired touchscreen, 429
 * throttled, 502 Tailscale failed, 503 or 404 not set up there.
 */
export async function requestKey(
  secret: string,
  request: typeof fetch = fetch,
  sendAsDevice: SendAsDevice = deviceAuth()
): Promise<KeyAnswer> {
  try {
    const response = await sendAsDevice(REGISTRY_API, secret, bearer =>
      request(`${REGISTRY_API}/api/devices/tailscale/key`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${bearer}` },
        redirect: 'error',
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS)
      })
    );
    if (response.status !== 200) return { status: response.status };
    const key = ((await response.json()) as { key?: unknown } | null)?.key;
    return typeof key === 'string' && key !== '' ? { key } : { error: 'no-key' };
  } catch {
    // Offline, a timeout, a redirect or an answer that is no JSON. The error is not passed on: nothing of the request
    // or the answer may reach the journal.
    return { error: 'unreachable' };
  }
}

/** The key's file in `folder`: only root reads it, and `tailscale up` is given its path, never the key. */
export function keyFile(folder: string): { write: (key: string) => Promise<string>; remove: () => Promise<void> } {
  const file = path.join(folder, 'auth-key');
  return {
    write: async key => {
      await mkdir(folder, { recursive: true, mode: 0o700 });
      await rm(file, { force: true });
      await writeFile(file, `${key}\n`, { mode: 0o600, flag: 'wx' });
      return file;
    },
    remove: () => rm(file, { force: true })
  };
}

/**
 * `tailscale up` with the key in `file` and Tailscale SSH on, which Devi takes its screenshots over; its exit code. Its
 * output is dropped, since an error could quote the key.
 */
export async function tailscaleUp(file: string, run: Run): Promise<number> {
  const result = await run(
    ['/usr/bin/tailscale', 'up', `--auth-key=file:${file}`, '--ssh=true', '--timeout=30s'],
    '',
    UP_TIMEOUT_MS
  );
  return result.code;
}

/** What the helper needs of the Pi; tests pass fakes. */
export interface JoinIO {
  identity: () => Promise<RegistryIdentity | null>;
  /** Tailscale's BackendState, or null when it would not say. */
  state: () => Promise<string | null>;
  requestKey: (secret: string) => Promise<KeyAnswer>;
  keyFile: { write: (key: string) => Promise<string>; remove: () => Promise<void> };
  /** `tailscale up` with the key's file; its exit code. */
  up: (file: string) => Promise<number>;
  sleep: (ms: number) => Promise<void>;
  log: (line: string) => void;
  warn: (line: string) => void;
}

/** The node is on the tailnet, or has joined and waits for the admin's approval: nothing to do. */
const isJoined = (state: string | null) => state === 'Running' || state === 'NeedsMachineAuth';

/** The state once tailscaled has read its own: Starting and NoState are what it says just after it started. */
async function settledState(io: JoinIO): Promise<string | null> {
  let state = await io.state();
  for (let tries = 1; tries < SETTLE_TRIES && (state === 'Starting' || state === 'NoState'); tries += 1) {
    // eslint-disable-next-line no-await-in-loop -- one read after another, a second apart
    await io.sleep(SETTLE_MS);
    // eslint-disable-next-line no-await-in-loop
    state = await io.state();
  }
  return state;
}

/** Why there is no key, in words that hold nothing of the answer but its status. */
function describeAnswer(answer: Exclude<KeyAnswer, { key: string }>): string {
  if ('status' in answer) return `the registry answered ${answer.status}`;
  return answer.error === 'no-key' ? 'the registry answered without a key' : 'the registry could not be reached';
}

/**
 * Joins the tailnet when the Pi is paired and Tailscale is logged out. Returns the exit code: 1 only when
 * `tailscale up` itself failed. No identity, no key now and a node that waits for approval are all 0: the next pairing
 * or network connection tries again.
 */
export async function join(io: JoinIO): Promise<number> {
  const identity = await io.identity();
  if (!identity) {
    io.log('Not paired yet: no identity to ask for a Tailscale key with.');
    return 0;
  }
  const state = await settledState(io);
  if (isJoined(state)) {
    io.log(`Tailscale is ${state}: nothing to do.`);
    return 0;
  }
  // Only NeedsLogin, a logged-out node, takes a key. Every other state is left alone, since a key spent on a node that
  // has a login would add a second node or log the first one out: Stopped is a node an admin took down by hand
  // (`tailscale down`), Starting and NoState that outlast the wait above are a tailscaled that has not read its state,
  // and null is one that did not answer. The next network connection or boot looks again.
  if (state !== 'NeedsLogin') {
    io.log(`Tailscale is ${state ?? 'not answering'}: left as it is.`);
    return 0;
  }
  const answer = await io.requestKey(identity.secret);
  if (!('key' in answer)) {
    io.log(`No Tailscale key now: ${describeAnswer(answer)}.`);
    return 0;
  }
  let code: number;
  try {
    code = await io.up(await io.keyFile.write(answer.key));
  } catch {
    // The error is not printed: it is the one place a message could hold the key or its file's content.
    code = 1;
  } finally {
    await io.keyFile.remove();
  }
  // `tailscale up` waits for the node to be Running, so it times out while the node waits for approval (which can take
  // hours): the state says whether the join itself worked.
  const after = await io.state();
  if (isJoined(after)) {
    io.log(
      after === 'Running' ? 'Joined the tailnet.' : 'Joined the tailnet: waiting for approval in the admin console.'
    );
    return 0;
  }
  io.warn(`Could not join the tailnet: tailscale up ended with ${code}, Tailscale is ${after ?? 'not answering'}.`);
  return 1;
}

const log = (line: string) => {
  console.log(line);
};

const warn = (line: string) => {
  console.warn(line);
};

/** The real Pi. */
function joinIO(): JoinIO {
  const run = runCommand;
  // The production client's tokens, from the file kiosk-server keeps: this runs without that service.
  const sendAsDevice = deviceAuthFromFile({ log, warn });
  return {
    identity: registryFile(REGISTRY_FILE).read,
    state: () => backendState(run),
    requestKey: secret => requestKey(secret, fetch, sendAsDevice),
    keyFile: keyFile(process.env['RUNTIME_DIRECTORY'] ?? RUNTIME_DIR),
    up: file => tailscaleUp(file, run),
    sleep: ms => new Promise(resolve => setTimeout(resolve, ms)),
    log,
    warn
  };
}

async function main(): Promise<void> {
  useJournalPriorities();
  process.exitCode = await join(joinIO());
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
