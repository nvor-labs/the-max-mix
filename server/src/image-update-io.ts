// The real Pi behind image-update.ts's UpdateIO, shared by kiosk-update.ts and kiosk-health.ts (as root) and by
// kiosk-server (as the kiosk user, which only reads).
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rename, rmdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { appsOnData } from './app-store.ts';
import { deviceTreeNumber } from './boot-slots.ts';
import { healthIO } from './health-io.ts';
import { waitForHealth } from './health.ts';
import { STATE_FILE } from './image-update.ts';
import type { UpdateIO, UpdateState } from './image-update.ts';
import type { Rauc } from './rauc.ts';
import { parseRegistryChannel, REGISTRY_API, REGISTRY_FILE, registryFile } from './registry.ts';
import type { RegistryChannel } from './registry.ts';

const FETCH_TIMEOUT_MS = 30_000;
const MAX_SMALL_BYTES = 64 * 1024;
const TRYBOOT = '/proc/device-tree/chosen/bootloader/tryboot';
const REBOOT_PARAM = '/run/systemd/reboot-param';

export async function readText(file: string): Promise<string | null> {
  try {
    return await readFile(file, 'utf8');
  } catch {
    return null;
  }
}

/** Replaces a file in one step, so a power cut leaves the old one or the new one. */
export async function replaceFile(file: string, content: string, mode = 0o644): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true, mode: 0o755 });
  const temporary = `${file}.new`;
  await writeFile(temporary, content, { mode, flush: true });
  await rename(temporary, file);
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
 * kiosk-server keeps (registry.ts). Null with no identity yet, or when the registry doesn't know it (401) or says
 * nothing of a channel; rejects offline or on any other answer.
 */
export async function registryChannel(file = REGISTRY_FILE): Promise<RegistryChannel | null> {
  const identity = await registryFile(file).read();
  if (!identity) return null;
  const response = await fetch(`${REGISTRY_API}/api/devices/config`, {
    headers: { Authorization: `Bearer ${identity.secret}` },
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS)
  });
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
 * Reboots with the firmware's tryboot flag: "0 tryboot" in the reboot parameter, which systemd passes to the kernel at
 * the very end. Written here rather than through `systemctl reboot '0 tryboot'`, which failed on the Pi 5.
 */
async function tryboot(): Promise<void> {
  await writeFile(REBOOT_PARAM, '0 tryboot\n');
  await runProgram(['/usr/bin/systemctl', 'reboot']);
}

/** Whether the firmware started this boot with tryboot. */
async function isTrialBoot(): Promise<boolean> {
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

export function updateIO(rauc: Rauc, log: (line: string) => void = print): UpdateIO {
  return {
    rauc,
    readText,
    writeState: (state: UpdateState) => replaceFile(STATE_FILE, `${JSON.stringify(state, null, 2)}\n`),
    registry: () => registryChannel(),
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
