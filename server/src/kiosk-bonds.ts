// The Bluetooth keys of a setup kept for testing the wizard (test-setup.ts), run as root by kiosk-bonds@.service, as
// BlueZ's folder is root's alone:
//   node kiosk-bonds.ts save      keep the keys of every paired device beside those kept before
//   node kiosk-bonds.ts restore   give BlueZ the kept keys of the devices it is not paired with, restarting it
//   node kiosk-bonds.ts forget    delete them
// They stay with root, in a file a factory reset keeps (kiosk-first-boot.ts RESET_KEEPS), and are never logged.
import { mkdir, readdir, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { writeAtomic } from './atomic-file.ts';
import { runCommand } from './run-command.ts';
import type { Run } from './run-command.ts';

/** BlueZ's folder: one for each adapter, with one for each device, whose `info` holds its keys once it is paired. */
const BLUEZ = '/var/lib/bluetooth';
/** Where they are kept (DATA_PATHS.testBonds on the data partition). */
const BONDS_FILE = '/data/the-max-mix/test-bonds.json';
const ADDRESS = /^[0-9A-F]{2}:[0-9A-F]{2}:[0-9A-F]{2}:[0-9A-F]{2}:[0-9A-F]{2}:[0-9A-F]{2}$/;
/** The sections of an `info` that only a paired device has. */
const KEYS = /^\[(LinkKey|LongTermKey|PeripheralLongTermKey|SlaveLongTermKey|IdentityResolvingKey)\]$/m;

interface BondsIO {
  bluez: string;
  file: string;
  run: Run;
}

const ON_THE_PI: BondsIO = { bluez: BLUEZ, file: BONDS_FILE, run: runCommand };

/** Each paired device's `info`, by its path from BlueZ's folder: `<adapter>/<device>`. */
type Bonds = Record<string, string>;

/** The folders in `folder` that are named by an address; none when it is not there. */
async function addresses(folder: string): Promise<string[]> {
  try {
    const entries = await readdir(folder, { withFileTypes: true });
    return entries.filter(entry => entry.isDirectory() && ADDRESS.test(entry.name)).map(entry => entry.name);
  } catch {
    return [];
  }
}

async function readInfo(file: string): Promise<string> {
  try {
    return await readFile(file, 'utf8');
  } catch {
    return '';
  }
}

/** The keys BlueZ has now. */
async function currentBonds(bluez: string): Promise<Bonds> {
  const adapters = await addresses(bluez);
  const devices = await Promise.all(
    adapters.map(async adapter => (await addresses(path.join(bluez, adapter))).map(device => `${adapter}/${device}`))
  );
  const infos = await Promise.all(
    devices.flat().map(async device => [device, await readInfo(path.join(bluez, device, 'info'))] as const)
  );
  return Object.fromEntries(infos.filter(([, info]) => KEYS.test(info)));
}

async function keptBonds(file: string): Promise<Bonds> {
  try {
    const kept = JSON.parse(await readFile(file, 'utf8')) as Record<string, unknown>;
    return Object.fromEntries(
      Object.entries(kept).filter(
        (entry): entry is [string, string] =>
          typeof entry[1] === 'string' &&
          entry[0].split('/').length === 2 &&
          entry[0].split('/').every(address => ADDRESS.test(address))
      )
    );
  } catch {
    return {};
  }
}

export async function saveBonds({ bluez, file }: BondsIO = ON_THE_PI): Promise<void> {
  const bonds = await currentBonds(bluez);
  if (Object.keys(bonds).length === 0) return;
  await writeAtomic(file, `${JSON.stringify({ ...(await keptBonds(file)), ...bonds })}\n`, { mode: 0o600 });
}

export async function restoreBonds({ bluez, file, run }: BondsIO = ON_THE_PI): Promise<void> {
  const [kept, current] = await Promise.all([keptBonds(file), currentBonds(bluez)]);
  const missing = Object.entries(kept).filter(([device]) => !Object.hasOwn(current, device));
  if (missing.length === 0) return;
  // BlueZ reads the keys as it starts, and writes its own files as it stops.
  await run(['systemctl', 'stop', 'bluetooth.service']);
  try {
    for (const [device, info] of missing) {
      const folder = path.join(bluez, device);
      // eslint-disable-next-line no-await-in-loop -- a few small files
      await mkdir(folder, { recursive: true, mode: 0o700 });
      // eslint-disable-next-line no-await-in-loop -- see above
      await writeAtomic(path.join(folder, 'info'), info, { mode: 0o600 });
    }
  } finally {
    await run(['systemctl', 'start', 'bluetooth.service']);
  }
}

export async function forgetBonds({ file }: Pick<BondsIO, 'file'> = ON_THE_PI): Promise<void> {
  await rm(file, { force: true });
}

async function main(): Promise<void> {
  const steps: Record<string, () => Promise<void>> = {
    save: () => saveBonds(),
    restore: () => restoreBonds(),
    forget: () => forgetBonds()
  };
  const step = steps[process.argv[2] ?? ''];
  if (step) {
    await step();
  } else {
    console.error('Usage: kiosk-bonds.ts save|restore|forget');
    process.exitCode = 2;
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
