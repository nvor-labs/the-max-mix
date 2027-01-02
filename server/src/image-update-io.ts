// The real Pi behind image-update.ts's UpdateIO, shared by kiosk-update.ts and kiosk-health.ts (as root) and by
// kiosk-server (as the kiosk user, which only reads).
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rmdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { appsOnData } from './app-store.ts';
import { writeAtomic } from './atomic-file.ts';
import { deviceTreeNumber } from './boot-slots.ts';
import { deviceAuth, deviceAuthFromFile } from './device-auth.ts';
import type { SendAsDevice } from './device-auth.ts';
import { healthIO } from './health-io.ts';
import { waitForHealth } from './health.ts';
import { configWithOwn, OWN_CONFIG, STATE_FILE } from './image-update.ts';
import type { UpdateIO, UpdateState } from './image-update.ts';
import type { Rauc } from './rauc.ts';
import { parseRegistryChannel, REGISTRY_API, REGISTRY_FILE, registryFile } from './registry.ts';
import type { RegistryChannel } from './registry.ts';

const FETCH_TIMEOUT_MS = 30_000;
const MAX_SMALL_BYTES = 64 * 1024;
const TRYBOOT = '/proc/device-tree/chosen/bootloader/tryboot';
const REBOOT_PARAM = '/run/systemd/reboot-param';
/** Where the boot partition of the slot the Pi runs from is mounted. */
export const BOOTED_FIRMWARE = '/boot/firmware';

export async function readText(file: string): Promise<string | null> {
  try {
    return await readFile(file, 'utf8');
  } catch {
    return null;
  }
}

/** A small file (bundle.txt, an app's manifest and its signature); null for 404. Larger than MAX_SMALL_BYTES fails. */
async function fetchSmall(url: string): Promise<Buffer | null> {
  const response = await fetch(url, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`${url} answered ${response.status}.`);
  const tooLarge = () => new Error(`${url} is larger than ${MAX_SMALL_BYTES} bytes.`);
  if (Number(response.headers.get('Content-Length')) > MAX_SMALL_BYTES) {
    await response.body?.cancel();
    throw tooLarge();
  }
  if (!response.body) return Buffer.alloc(0);
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    // eslint-disable-next-line no-await-in-loop -- the body comes a piece at a time.
    const { done, value } = await reader.read();
    if (done) return Buffer.concat(chunks);
    size += value.byteLength;
    if (size > MAX_SMALL_BYTES) {
      // eslint-disable-next-line no-await-in-loop -- this ends the loop.
      await reader.cancel();
      throw tooLarge();
    }
    chunks.push(value);
  }
}

async function fetchText(url: string): Promise<string | null> {
  return (await fetchSmall(url))?.toString('utf8') ?? null;
}

/**
 * The Pi's channel on the production registry: its touchscreen config (GET /api/devices/config) with the identity
 * kiosk-server keeps (registry.ts), as `sendAsDevice` sends it: the updater's (updateIO) asks with a token of the
 * production client kiosk-server keeps beside the identity, and with the identity's secret while there is no client or
 * no token can be had; with none given, always with the secret. Null with no identity yet, or when the registry doesn't
 * know it (401, once the secret got one too) or says nothing of a channel; rejects offline or on any other answer.
 */
export async function registryChannel(
  file = REGISTRY_FILE,
  sendAsDevice: SendAsDevice = deviceAuth()
): Promise<RegistryChannel | null> {
  const identity = await registryFile(file).read();
  if (!identity) return null;
  const response = await sendAsDevice(REGISTRY_API, identity.secret, bearer =>
    fetch(`${REGISTRY_API}/api/devices/config`, {
      headers: { Authorization: `Bearer ${bearer}` },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS)
    })
  );
  if (response.status === 401 || response.status === 404) return null;
  if (!response.ok) throw new Error(`The registry answered ${response.status}.`);
  return parseRegistryChannel(await response.json());
}

/** Runs a program with fixed arguments (no shell); rejects when it fails. */
export function runProgram([file = '', ...args]: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    // Callers pass absolute paths, so PATH only matters to the programs they start.
    // eslint-disable-next-line sonarjs/no-os-command-from-path
    execFile(file, args, { env: { PATH: '/usr/sbin:/usr/bin:/sbin:/bin', LC_ALL: 'C.UTF-8' } }, error => {
      if (error) reject(new Error(error.message, { cause: error }));
      else resolve();
    });
  });
}

/** Mounts `device` on a new folder for `step`, then unmounts it and removes the folder, whatever happened. */
export async function withMounted<T>(
  device: string,
  step: (folder: string) => Promise<T>,
  run = runProgram,
  prefix = '/run/kiosk-update-boot-'
): Promise<T> {
  const folder = await mkdtemp(prefix);
  try {
    await run(['/usr/bin/mount', device, folder]);
  } catch (error) {
    await rmdir(folder);
    throw error;
  }
  try {
    return await step(folder);
  } finally {
    await run(['/usr/bin/umount', folder]);
    await rmdir(folder);
  }
}

/**
 * Writes the Pi's own config.txt lines into the boot partition mounted at `folder`. Says whether it changed the file.
 * A Pi whose screen needs them shows nothing without them, and then fails the new slot's health check.
 */
export async function didWriteOwnConfig(folder: string, ownConfig = OWN_CONFIG): Promise<boolean> {
  const file = path.join(folder, 'config.txt');
  const config = await readText(file);
  if (config === null) throw new Error(`${file} is missing.`);
  const next = configWithOwn(config, (await readText(ownConfig)) ?? '');
  if (next === config) return false;
  await writeAtomic(file, next, { mode: 0o644 });
  return true;
}

/**
 * Reboots with the firmware's tryboot flag: "0 tryboot" in the reboot parameter, which systemd passes to the kernel at
 * the very end. Written here rather than through `systemctl reboot '0 tryboot'`, which failed on the Pi 5.
 */
export async function tryboot(): Promise<void> {
  await writeFile(REBOOT_PARAM, '0 tryboot\n');
  await runProgram(['/usr/bin/systemctl', 'reboot']);
}

/** Whether the firmware started this boot with tryboot. */
export async function isTrialBoot(): Promise<boolean> {
  try {
    return deviceTreeNumber(await readFile(TRYBOOT)) === 1;
  } catch {
    return false;
  }
}

const print = (line: string) => {
  console.log(line);
};

const warn = (line: string) => {
  console.warn(line);
};

/**
 * A line for the journal at its ordinary priority that stays off stdout, where `kiosk-update check` prints its JSON:
 * stderr goes to the journal too, and a line with no priority prefix is an ordinary one there (journal.ts).
 */
const note = (line: string) => {
  process.stderr.write(`${line}\n`);
};

export function updateIO(rauc: Rauc, log: (line: string) => void = print): UpdateIO {
  // The production client's tokens, from the file kiosk-server keeps: the updater runs without that service. Its lines
  // come whether or not the run is one that logs, so none of them goes to stdout.
  const sendAsDevice = deviceAuthFromFile({ log: note, warn });
  return {
    rauc,
    readText,
    writeState: async (state: UpdateState) => {
      await mkdir(path.dirname(STATE_FILE), { recursive: true, mode: 0o755 });
      await writeAtomic(STATE_FILE, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o644 });
    },
    registry: () => registryChannel(REGISTRY_FILE, sendAsDevice),
    fetchText,
    fetchBytes: fetchSmall,
    apps: appsOnData(runProgram),
    health: () => waitForHealth(healthIO),
    run: runProgram,
    tryboot,
    isTrialBoot,
    now: () => Date.now(),
    log,
    warn
  };
}
