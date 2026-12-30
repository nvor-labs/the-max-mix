// Gets an image-based Pi's data partition ready on every boot, before it is mounted (kiosk-first-boot.service), and takes
// in what Raspberry Pi Imager's customisation wrote to the card. Root is read-only, so everything a Pi keeps of its own
// lives on /data, which image/persist.list binds over the paths that hold it (DATA_PATHS below are the ones written here).
//   node kiosk-first-boot.ts [--data <partition>] [--card <folder or FAT partition>]...
//
// 1. The partition grows to the end of the card: a flashed image ends where the image did. Once only, as it then reaches
//    the end.
// 2. It is formatted (ext4, label data) when it holds no filesystem, on a card just flashed (the flash image puts
//    FRESH_CARD on the card's first partition), and on the boot after kiosk-reset, which leaves RESET_FLAG on it. Imager
//    writes only the image, which ends before the data partition, so a card that was a kiosk before still holds its old
//    one: FRESH_CARD has it formatted all the same, so that every card starts as a new kiosk. A reset keeps the Pi's
//    name, its kiosk.env, its config.txt lines, who guides its setup and a setup kept for testing (RESET_KEEPS), and
//    wipes the rest. Each step is written down before the next, so a power cut at any point leaves the next boot to finish
//    the job: FRESH_CARD comes off the card only once the new filesystem is synced, and a reset copies what it keeps onto
//    the card (RESET_STAGE) before it formats.
// 3. Imager's user-data and network-config (cloud-init's format, which the flash image's Imager list asks for) become
//    the Pi's own: the host name, the nikolai account's SSH keys, and the Wi-Fi as a NetworkManager profile. Imager writes
//    them to the card's first partition (rpi-imager's downloadthread.cpp), the autoboot one, which nothing else mounts,
//    so --card defaults to it. The card's copies are then deleted, as they hold the Wi-Fi password, so the next boot
//    finds nothing to take in. So do the config.txt lines of the screen chosen in Imager (CARD_CONFIG), which the
//    flash image for that screen carries: they become /data/the-max-mix/config.txt.
// 4. The Pi's identity: a machine ID the first time, and the host name from /data, which the kernel gets here because
//    systemd set it from the image's /etc/hostname before /data was there. A Pi flashed without Imager's settings names
//    itself the-max-mix-<the last 4 hex digits of its serial number>, so every Pi has its own name with nothing set up.
// 5. The kiosk's name, picked the first time and kept on /data, so neither an update nor a later change renames it: a
//    friend's kiosk, flashed with a host name such as the-max-mix-101, gets its own (shared/src/brand.ts FRIEND_NAMES);
//    every other kiosk is named after its host name, such as The Max Mix 4. Soloist, the app and everything else go by
//    the one kept name.
import { randomBytes, randomUUID } from 'node:crypto';
import type { Stats } from 'node:fs';
import { constants } from 'node:fs';
import { access, chown, mkdir, mkdtemp, open, readFile, realpath, rm, rmdir, stat, writeFile } from 'node:fs/promises';
import type { FileHandle } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { parse } from 'yaml';
import { cleanBrandName, kioskNameFor } from '../../shared/src/brand.ts';
import { writeAtomic } from './atomic-file.ts';
import { isMachineId } from './machine-id.ts';
import { runCommand } from './run-command.ts';
import type { Run } from './run-command.ts';
import { SERIAL_NUMBER } from './serial.ts';

/** What the Pi keeps on /data, relative to it. persist.list binds each one over the path in its comment. */
export const DATA_PATHS = {
  /** /etc/hostname */
  hostname: 'identity/hostname',
  /** /etc/machine-id */
  machineId: 'identity/machine-id',
  /** /etc/NetworkManager/system-connections */
  connections: 'network/system-connections',
  /** /home/nikolai, in the folder it had on /data while the account was called admin, so its keys stay */
  nikolaiHome: 'home/admin',
  /** /data/the-max-mix/kiosk.env, the Pi's own settings (KIOSK_VIDEO_MODE and so on) */
  kioskEnv: 'the-max-mix/kiosk.env',
  /** /data/the-max-mix/config.txt, the Pi's own lines for the boot firmware's config.txt (image-update.ts OWN_CONFIG) */
  ownConfig: 'the-max-mix/config.txt',
  /** /data/the-max-mix/kiosk-name, the kiosk's name (shared/src/brand.ts kioskNameFor), kiosk-name.ts */
  kioskName: 'the-max-mix/kiosk-name',
  /** /data/the-max-mix/claude-setup, whether Claude guides the setup, claude-setup.ts */
  claudeSetup: 'the-max-mix/claude-setup',
  /** /data/the-max-mix/test-setup/saved.json, the owner's setup kept for testing the wizard, test-setup.ts */
  testSetup: 'the-max-mix/test-setup/saved.json',
  /** /data/the-max-mix/test-bonds.json, its Bluetooth keys, kiosk-bonds.ts */
  testBonds: 'the-max-mix/test-bonds.json'
} as const;

/** kiosk-reset leaves this on /data; the next boot formats it again. */
export const RESET_FLAG = '.kiosk-reset';
/**
 * The flash image (image/build.sh card) puts this on the card's first partition, which Imager writes afresh with each
 * flash; the first boot takes it off once it has formatted the data partition and synced it, so the next boot formats
 * nothing, and a power cut before then has the next boot format it again.
 */
export const FRESH_CARD = 'the-max-mix-fresh-card';
/**
 * The flash image for a screen that needs its own config.txt lines (image/screens.json) puts them in this file on the
 * card's first partition, and in slot A's config.txt (image/build.sh screen_card). The first boot moves the file to
 * /data, from where the updater writes the lines into every later slot.
 */
export const CARD_CONFIG = 'the-max-mix-config.txt';
/**
 * What a reset keeps: the Pi's name and its settings, which belong to the Pi and its screen, not to its owner. Its
 * config.txt lines are among them: without a screen's dtoverlay the Pi shows nothing after its next update. So is
 * whether Claude guides the setup, which a reset is there to start. And the owner's own setup, but only while they have
 * the debug console keep it for testing that start (test-setup.ts): it holds their sign-ins, so nobody else may read it.
 */
const RESET_KEEPS: readonly { file: string; mode: number; isKiosks?: true }[] = [
  { file: DATA_PATHS.hostname, mode: 0o644 },
  { file: DATA_PATHS.kioskEnv, mode: 0o644 },
  { file: DATA_PATHS.ownConfig, mode: 0o644 },
  { file: DATA_PATHS.kioskName, mode: 0o644 },
  { file: DATA_PATHS.claudeSetup, mode: 0o644 },
  { file: DATA_PATHS.testSetup, mode: 0o600, isKiosks: true },
  { file: DATA_PATHS.testBonds, mode: 0o600 }
];
/** The most a kept file may hold, as they all go onto the card's first partition (32 MiB) for a while. */
const MAX_KEPT = 2 * 1024 * 1024;
/**
 * Where a reset keeps RESET_KEEPS while it formats the data partition: a folder on the card's first partition, the one
 * place off /data that is written to and outlives a power cut (root is read-only, and the boot slots are the image's).
 * A few small files in a folder of their own, so the root folder beside autoboot.txt gains and loses one entry only.
 * The folder counts only once STAGE_DONE is in it; the next boot finishes a reset from it, or drops one without it.
 */
export const RESET_STAGE = 'the-max-mix-reset';
/** Written into RESET_STAGE once every kept file is on the card and synced, and taken out first when it goes. */
const STAGE_DONE = 'complete';

/** An account's IDs. */
interface Owner {
  uid: number;
  gid: number;
}

/** The nikolai account (sysusers.d in the image), whose SSH keys Imager's are. */
const NIKOLAI = { uid: 1000, gid: 1000 } as const;
/** The kiosk account (there too), which kiosk-server and the app run as. */
const KIOSK = { uid: 1001, gid: 1001 } as const;
/** The files Imager's customisation writes to the card (cloud-init's NoCloud data). */
const IMAGER_FILES = ['user-data', 'network-config', 'meta-data'] as const;
/** The GPT keeps a copy of itself in the last 33 sectors; a partition that ends within this many sectors (1 MiB) of
 * the end of the card has nothing left to grow into. */
const GROW_SLACK_SECTORS = 2048;
const FORMAT_TIMEOUT_MS = 180_000;
/** What a Pi is called when nobody named it: this, a hyphen and the end of its serial number. */
const HOSTNAME_PREFIX = 'the-max-mix';

/** What Imager's user-data asks for. Anything left empty in Imager is missing. */
interface UserData {
  hostname?: string;
  /** The account named in Imager; the image's account is always nikolai, which gets these keys. */
  user?: string;
  sshKeys: string[];
}

interface WifiNetwork {
  ssid: string;
  /** The passphrase, or the 64 hexadecimal digits of the key; missing for an open network. */
  password?: string;
  isHidden: boolean;
}

/** A host name the Pi can have: one label of letters, digits and hyphens, not starting or ending with a hyphen. */
function isHostname(name: string): boolean {
  return name.length <= 63 && /^[a-z0-9-]+$/i.test(name) && !name.startsWith('-') && !name.endsWith('-');
}

/** The file's details, or null when it is not there. */
async function statOrNull(file: string): Promise<Stats | null> {
  try {
    return await stat(file);
  } catch {
    return null;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined;
}

/**
 * The host name, account and SSH keys in Imager's user-data. Imager 2 writes `user:` (one account); older versions wrote
 * a `users:` list. Passwords are ignored: the nikolai account has none and SSH takes keys only.
 */
export function parseUserData(document: string): UserData {
  const data: unknown = parse(document);
  if (!isRecord(data)) return { sshKeys: [] };
  const users: unknown[] = Array.isArray(data['users']) ? data['users'] : [];
  // A `users:` list may start with the word default, the image's own account.
  const user = [data['user'], ...users].find(entry => isRecord(entry));
  const listed = isRecord(user) ? user['ssh_authorized_keys'] : undefined;
  const keys: unknown[] = Array.isArray(listed) ? listed : [];
  const hostname = text(data['hostname']);
  const name = isRecord(user) ? text(user['name']) : undefined;
  return {
    ...(hostname !== undefined && isHostname(hostname) && { hostname: hostname.toLowerCase() }),
    ...(name !== undefined && { user: name }),
    sshKeys: keys.map(key => text(key)).filter((key): key is string => key !== undefined && !/[\r\n]/.test(key))
  };
}

/** The Wi-Fi networks in Imager's network-config (netplan version 2), with or without its top-level `network:`. */
export function parseNetworkConfig(document: string): WifiNetwork[] {
  const data: unknown = parse(document);
  const network = isRecord(data) && isRecord(data['network']) ? data['network'] : data;
  const wifis = isRecord(network) && isRecord(network['wifis']) ? network['wifis'] : {};
  // Older Imager versions put `renderer: networkd` among the interfaces, so only the ones with access points count.
  return Object.values(wifis).flatMap(wifi => {
    const points = isRecord(wifi) && isRecord(wifi['access-points']) ? wifi['access-points'] : {};
    return Object.entries(points).flatMap(([ssid, point]): WifiNetwork[] => {
      if (ssid === '' || !isRecord(point)) return [];
      const auth = isRecord(point['auth']) ? point['auth'] : {};
      // As typed: spaces at either end are part of a passphrase.
      const password = [point['password'], auth['password']].find(value => typeof value === 'string' && value !== '');
      const isHidden = point['hidden'] === true;
      return typeof password !== 'string' || auth['key-management'] === 'none'
        ? [{ ssid, isHidden }]
        : [{ ssid, password, isHidden }];
    });
  });
}

/**
 * A value as GLib's key files (NetworkManager's .nmconnection files) read it: spaces at either end, which the reader
 * would drop, are written as \s.
 */
export function keyFileValue(value: string): string {
  const escaped = value
    .replaceAll('\\', '\\\\')
    .replaceAll('\n', '\\n')
    .replaceAll('\r', '\\r')
    .replaceAll('\t', '\\t');
  let start = 0;
  let end = escaped.length;
  while (start < end && escaped[start] === ' ') start += 1;
  while (end > start && escaped[end - 1] === ' ') end -= 1;
  return `${'\\s'.repeat(start)}${escaped.slice(start, end)}${'\\s'.repeat(escaped.length - end)}`;
}

/** The NetworkManager profile (keyfile) for a Wi-Fi network, which joins it whenever it is in range. */
export function nmConnection(wifi: WifiNetwork, uuid: string = randomUUID()): string {
  const ssid = keyFileValue(wifi.ssid);
  const lines = [
    '[connection]',
    `id=${ssid}`,
    `uuid=${uuid}`,
    'type=wifi',
    '',
    '[wifi]',
    'mode=infrastructure',
    `ssid=${ssid}`
  ];
  if (wifi.isHidden) lines.push('hidden=true');
  if (wifi.password) lines.push('', '[wifi-security]', 'key-mgmt=wpa-psk', `psk=${keyFileValue(wifi.password)}`);
  lines.push('', '[ipv4]', 'method=auto', '', '[ipv6]', 'addr-gen-mode=default', 'method=auto', '');
  return lines.join('\n');
}

/** The profile's file name: the network's name, with what a file name cannot hold replaced. */
export function connectionFileName(ssid: string): string {
  const name = ssid.replaceAll(/[/\\\0]/g, '_').replace(/^\.+/, '_');
  return `${name || 'wifi'}.nmconnection`;
}

/**
 * The profiles' file names, one for each network in turn: a name that an earlier network already has (Home/5G and
 * Home_5G both make Home_5G) gets -2, -3 and so on, the first number free.
 */
export function connectionFileNames(networks: readonly string[]): string[] {
  const taken = new Set<string>();
  return networks.map(network => {
    const base = connectionFileName(network).slice(0, -'.nmconnection'.length);
    let name = `${base}.nmconnection`;
    let number = 2;
    while (taken.has(name)) {
      name = `${base}-${number}.nmconnection`;
      number += 1;
    }
    taken.add(name);
    return name;
  });
}

async function readOptional(file: string): Promise<string | undefined> {
  try {
    return await readFile(file, 'utf8');
  } catch {
    return undefined;
  }
}

/** writeAtomic, into a folder made if need be. The move itself is on the card after the next sync. */
async function writeInFolder(file: string, content: string, mode: number): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true, mode: 0o755 });
  await writeAtomic(file, content, { mode });
}

/**
 * Has everything written so far reach the card: the data partition's files and the card partition's alike. A slow card
 * gets as long as a format does.
 */
async function sync(run: Run): Promise<void> {
  await must(run, ['sync'], undefined, FORMAT_TIMEOUT_MS);
}

/** What importImager took in, for the journal. */
interface Imported {
  hostname?: string;
  sshKeys: number;
  wifi: string[];
}

/** `document` as `read` reads it; `fallback` when there is none or it is not YAML, which is logged. */
function readOr<T>(name: string, document: string | undefined, read: (document: string) => T, fallback: T): T {
  if (document === undefined) return fallback;
  try {
    return read(document);
  } catch (error) {
    console.warn(
      `Skipped Imager's ${name}, which is not YAML: ${error instanceof Error ? error.message : String(error)}`
    );
    return fallback;
  }
}

/**
 * Takes in Imager's files from the card folder `card` onto the data partition mounted at `data`, then deletes them from
 * the card. Undefined when the card has none. `owner` is the nikolai account's, for its SSH keys (tests pass their own).
 */
export async function importImager(
  card: string,
  data: string,
  { owner = NIKOLAI, run = runCommand }: { owner?: Owner; run?: Run } = {}
): Promise<Imported | undefined> {
  const userData = await readOptional(path.join(card, 'user-data'));
  const networkConfig = await readOptional(path.join(card, 'network-config'));
  if (userData === undefined && networkConfig === undefined) return undefined;
  const user: UserData = readOr('user-data', userData, parseUserData, { sshKeys: [] });
  const wifi = readOr('network-config', networkConfig, parseNetworkConfig, []);

  if (user.hostname) await writeInFolder(path.join(data, DATA_PATHS.hostname), `${user.hostname}\n`, 0o644);
  if (user.sshKeys.length > 0) {
    const home = path.join(data, DATA_PATHS.nikolaiHome);
    const ssh = path.join(home, '.ssh');
    const keys = path.join(ssh, 'authorized_keys');
    await mkdir(ssh, { recursive: true, mode: 0o700 });
    await writeInFolder(keys, `${user.sshKeys.join('\n')}\n`, 0o600);
    await Promise.all([home, ssh, keys].map(owned => chown(owned, owner.uid, owner.gid)));
  }
  const connections = path.join(data, DATA_PATHS.connections);
  const names = connectionFileNames(wifi.map(network => network.ssid));
  // NetworkManager reads a profile only when it is root's and nobody else can read it (it holds the password).
  await Promise.all(
    wifi.map((network, index) =>
      writeInFolder(path.join(connections, names[index] ?? ''), nmConnection(network), 0o600)
    )
  );

  // The card's copies go once everything is on /data, synced: they hold the Wi-Fi password, and would be taken in
  // again.
  await sync(run);
  await Promise.all(IMAGER_FILES.map(name => rm(path.join(card, name), { force: true })));
  return {
    ...(user.hostname !== undefined && { hostname: user.hostname }),
    sshKeys: user.sshKeys.length,
    wifi: wifi.map(network => network.ssid)
  };
}

/**
 * Moves the screen's config.txt lines from the card folder `card` (CARD_CONFIG) onto the data partition mounted at
 * `data`. False when the card has none.
 */
export async function didImportOwnConfig(
  card: string,
  data: string,
  { run = runCommand }: { run?: Run } = {}
): Promise<boolean> {
  const file = path.join(card, CARD_CONFIG);
  const lines = await readOptional(file);
  if (lines === undefined) return false;
  await writeInFolder(path.join(data, DATA_PATHS.ownConfig), lines, 0o644);
  await sync(run);
  // Off the card once it is on /data, so that a later boot does not put it over lines changed there since.
  await rm(file, { force: true });
  return true;
}

/**
 * The name a Pi with no name of its own gets: the-max-mix-<the last 4 hex digits of its serial number>, or plain
 * the-max-mix when the serial number cannot be read.
 */
export function defaultHostname(serial = ''): string {
  const digits = serial.replaceAll('\0', '').trim().toLowerCase();
  return /^[0-9a-f]{4,}$/.test(digits) ? `${HOSTNAME_PREFIX}-${digits.slice(-4)}` : HOSTNAME_PREFIX;
}

/**
 * The machine ID and the host name, kept on /data: a machine ID is made the first time (`current`, the one systemd made up
 * for this boot while /data was not there, so the first boot's journal keeps its ID), and so is a host name when /data has
 * none (Imager's, taken in before this, comes first), from `serial`. Returns the host name, for the kernel.
 */
export async function ensureIdentity(data: string, current?: string, serial?: string): Promise<string> {
  const machineId = path.join(data, DATA_PATHS.machineId);
  if (!isMachineId((await readOptional(machineId))?.trim() ?? '')) {
    const now = current?.trim() ?? '';
    await writeInFolder(machineId, `${isMachineId(now) ? now : randomBytes(16).toString('hex')}\n`, 0o444);
  }
  const hostnameFile = path.join(data, DATA_PATHS.hostname);
  const hostname = (await readOptional(hostnameFile))?.trim() ?? '';
  if (isHostname(hostname)) return hostname;
  const made = defaultHostname(serial);
  await writeInFolder(hostnameFile, `${made}\n`, 0o644);
  return made;
}

/** The kiosk's name, kept on /data once it is given: by `hostname` (kioskNameFor) when /data has none. */
export async function ensureKioskName(data: string, hostname: string): Promise<string> {
  const file = path.join(data, DATA_PATHS.kioskName);
  const kept = cleanBrandName((await readOptional(file)) ?? '');
  if (kept) return kept;
  const given = kioskNameFor(hostname);
  await writeInFolder(file, `${given}\n`, 0o644);
  return given;
}

/** Where a partition sits on its card, in 512-byte sectors (from /sys/class/block). */
interface PartitionPlace {
  /** The card, such as /dev/mmcblk0. */
  disk: string;
  number: number;
  start: number;
  size: number;
  diskSize: number;
}

/** True when the partition does not yet reach the end of the card. */
export function canGrow(place: PartitionPlace): boolean {
  return place.diskSize - (place.start + place.size) > GROW_SLACK_SECTORS;
}

/** Where the partition `device` (such as /dev/mmcblk0p6, or a link to it) sits, from `sys` (/sys/class/block). */
export async function partitionPlace(device: string, sys = '/sys/class/block'): Promise<PartitionPlace> {
  const name = path.basename(await realpath(device));
  // /sys/class/block/<partition> links into its card's folder.
  const partitionFolder = await realpath(path.join(sys, name));
  const disk = path.basename(path.dirname(partitionFolder));
  const read = async (...parts: string[]) => {
    const content = await readFile(path.join(sys, ...parts), 'utf8');
    return Number(content.trim());
  };
  return {
    disk: `/dev/${disk}`,
    number: await read(name, 'partition'),
    start: await read(name, 'start'),
    size: await read(name, 'size'),
    diskSize: await read(disk, 'size')
  };
}

async function must(run: Run, argv: string[], stdin?: string, timeoutMs?: number): Promise<string> {
  const result = await run(argv, stdin, timeoutMs);
  if (result.code !== 0) throw new Error(`${argv.join(' ')} failed (${result.code}): ${result.stderr.trim()}`);
  return result.stdout;
}

/** The partition's filesystem type, or '' when it holds none (blkid answers 2). */
async function filesystemOf(run: Run, partition: string): Promise<string> {
  const result = await run(['blkid', '--probe', '--output', 'value', '--match-tag', 'TYPE', partition]);
  return result.code === 0 ? result.stdout.trim() : '';
}

/** Grows the partition to the end of its card: the GPT's backup copy moves to the card's end first. */
async function grow(run: Run, place: PartitionPlace): Promise<void> {
  await must(run, ['sfdisk', '--relocate', 'gpt-bak-std', place.disk]);
  // ", +": the same start, as big as it can be. --no-reread: the card's other partitions are in use.
  await must(run, ['sfdisk', '--no-reread', '--no-tell-kernel', '-N', String(place.number), place.disk], ', +\n');
  await must(run, ['partx', '--update', '--nr', String(place.number), place.disk]);
}

async function format(run: Run, partition: string): Promise<void> {
  await must(run, ['mkfs.ext4', '-F', '-q', '-L', 'data', partition], undefined, FORMAT_TIMEOUT_MS);
}

/** A reset's kept files, as path (relative to /data) and content. */
type Kept = [file: string, content: string][];

/**
 * A file to keep, or undefined when there is none, it is a link or it is too large: the kiosk user can write in the
 * folder of one of them, and this runs as root, which must not be led to copy another file for that user to read.
 */
async function readKept(file: string): Promise<string | undefined> {
  let handle: FileHandle | undefined;
  try {
    handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const info = await handle.stat();
    return info.isFile() && info.size <= MAX_KEPT ? await handle.readFile('utf8') : undefined;
  } catch {
    return undefined;
  } finally {
    await handle?.close();
  }
}

/** The files a reset keeps, read from `root`: the data partition's mount point, or RESET_STAGE. */
async function keptFiles(root: string): Promise<Kept> {
  const contents = await Promise.all(RESET_KEEPS.map(({ file }) => readKept(path.join(root, file))));
  return RESET_KEEPS.flatMap(({ file }, index): Kept => {
    const content = contents[index];
    return content === undefined ? [] : [[file, content]];
  });
}

/** Puts the kept files back on the new data partition, each with its mode and owner (`kiosk`: the kiosk account). */
async function putBack(root: string, kept: Kept, kiosk: Owner): Promise<void> {
  await Promise.all(
    kept.map(async ([name, content]) => {
      const { mode = 0o600, isKiosks = false } = RESET_KEEPS.find(({ file }) => file === name) ?? {};
      const file = path.join(root, name);
      await writeInFolder(file, content, mode);
      if (isKiosks) await chown(file, kiosk.uid, kiosk.gid);
    })
  );
}

/**
 * The kept files of a reset cut short, from RESET_STAGE in the card folder `card`: undefined when there is none. A
 * folder without STAGE_DONE is dropped, as its reset never formatted anything (or had finished, and was clearing it).
 */
async function stagedFiles(card: string): Promise<Kept | undefined> {
  const folder = path.join(card, RESET_STAGE);
  if (!(await statOrNull(folder))) return undefined;
  if (await statOrNull(path.join(folder, STAGE_DONE))) return keptFiles(folder);
  try {
    await rm(folder, { recursive: true, force: true });
  } catch (error) {
    // Left for a later boot: without STAGE_DONE it counts for nothing.
    console.error(`Could not take an unfinished ${RESET_STAGE} off ${card}: ${String(error)}`);
  }
  return undefined;
}

/** Copies the kept files into RESET_STAGE on the card folder `card`, marking it complete once they are all synced. */
async function stage(run: Run, card: string, kept: Kept): Promise<void> {
  const folder = path.join(card, RESET_STAGE);
  await rm(folder, { recursive: true, force: true });
  for (const [file, content] of kept) {
    // eslint-disable-next-line no-await-in-loop -- a few small files, one after the other on the card
    await mkdir(path.dirname(path.join(folder, file)), { recursive: true });
    // eslint-disable-next-line no-await-in-loop -- see above
    await writeFile(path.join(folder, file), content, { flush: true });
  }
  await mkdir(folder, { recursive: true });
  await sync(run);
  await writeFile(path.join(folder, STAGE_DONE), '', { flush: true });
  await sync(run);
}

/** Takes RESET_STAGE off the card folder `card`, STAGE_DONE first, so that no later boot finishes a reset from half. */
async function clearStage(run: Run, card: string): Promise<void> {
  const folder = path.join(card, RESET_STAGE);
  if (!(await statOrNull(folder))) return;
  await rm(path.join(folder, STAGE_DONE), { force: true });
  await sync(run);
  await rm(folder, { recursive: true, force: true });
}

/**
 * The card folders with FRESH_CARD on them: the card was just flashed. The mark stays until prepareData has formatted
 * the data partition, and counts only where it can then be taken off, so a card it can't be taken off is never
 * formatted at every boot.
 */
export async function justFlashed(folders: readonly string[]): Promise<string[]> {
  const fresh: string[] = [];
  for (const folder of folders) {
    // eslint-disable-next-line no-await-in-loop -- one card at a time
    const mark = await statOrNull(path.join(folder, FRESH_CARD));
    if (!mark) continue;
    try {
      if (!mark.isFile()) throw new Error('it is not a file');
      // eslint-disable-next-line no-await-in-loop -- one card at a time
      await access(folder, constants.W_OK);
      fresh.push(folder);
    } catch (error) {
      console.error(`Could not take ${FRESH_CARD} off ${folder}, so the data partition is kept: ${String(error)}`);
    }
  }
  return fresh;
}

/**
 * The files a reset keeps, once they are on the card folder `card` (RESET_STAGE), when the data partition mounted at
 * `data` has RESET_FLAG on it. Undefined when it has none, or when they could not be copied: /data is then kept, and
 * the reset waits for a later boot.
 */
async function startReset(run: Run, data: string, card: string | undefined): Promise<Kept | undefined> {
  if (!(await statOrNull(path.join(data, RESET_FLAG)))) return undefined;
  const kept = await keptFiles(data);
  try {
    if (card === undefined) throw new Error('there is no card');
    await stage(run, card, kept);
    return kept;
  } catch (error) {
    console.error(`Could not copy what a reset keeps onto the card, so the data partition is kept: ${String(error)}`);
    return undefined;
  }
}

/** Takes FRESH_CARD off the card folders `fresh`, once their data partition is formatted and synced. */
async function forgetFlash(run: Run, fresh: readonly string[]): Promise<void> {
  if (fresh.length === 0) return;
  await Promise.all(fresh.map(folder => rm(path.join(folder, FRESH_CARD), { force: true })));
  await sync(run);
}

/** What prepareData did, for the journal. */
interface Prepared {
  isGrown: boolean;
  isFormatted: boolean;
  isReset: boolean;
  isFreshCard: boolean;
}

/**
 * Grows and formats the data partition as needed, and mounts it at `mountpoint` for the import; the caller unmounts it,
 * and systemd then mounts it at /data as usual. `cards` are the card folders: one with FRESH_CARD on it was just
 * flashed, so whatever the partition holds is a kiosk's from before, and it is formatted; the first holds RESET_STAGE.
 *
 * Every step is on the card before the next starts, so a power cut leaves the next boot a working kiosk:
 * - FRESH_CARD comes off only once the new filesystem is synced, and before anything is written to it. A cut before
 *   then formats an empty /data again; after it, the import (whose card files go only once /data is synced) runs again.
 * - A reset copies what it keeps into RESET_STAGE, and marks it complete, before it unmounts /data. A cut while it
 *   copies leaves /data and RESET_FLAG as they were, and the half copy is dropped. From the mark on, the next boot
 *   formats /data again, whatever is left of it, and puts the files back from the card; the copy goes only once they are
 *   synced on /data. Without a card to copy them to, /data is kept, RESET_FLAG and all, and the reset waits.
 */
export async function prepareData(
  partition: string,
  mountpoint: string,
  {
    run = runCommand,
    sys,
    cards = [],
    kiosk = KIOSK
  }: { run?: Run; sys?: string; cards?: readonly string[]; kiosk?: Owner } = {}
): Promise<Prepared> {
  const place = await partitionPlace(partition, sys);
  const isGrown = canGrow(place);
  if (isGrown) await grow(run, place);
  const mount = () => must(run, ['mount', '-t', 'ext4', partition, mountpoint]);
  const unmount = () => must(run, ['umount', mountpoint]);

  const fresh = await justFlashed(cards);
  const [stageCard] = cards;
  const staged = stageCard === undefined ? undefined : await stagedFiles(stageCard);
  let kept: Kept | undefined;
  let isFormatted = true;
  if (staged && fresh.length === 0) {
    kept = staged;
  } else if (fresh.length === 0 && (await filesystemOf(run, partition)) !== '') {
    await mount();
    kept = await startReset(run, mountpoint, stageCard);
    if (kept) {
      await unmount();
    } else {
      isFormatted = false;
      // ext4 grows while mounted.
      if (isGrown) await must(run, ['resize2fs', partition], undefined, FORMAT_TIMEOUT_MS);
    }
  }

  if (isFormatted) {
    await format(run, partition);
    await mount();
    await putBack(mountpoint, kept ?? [], kiosk);
    await sync(run);
    if (stageCard !== undefined) await clearStage(run, stageCard);
    await forgetFlash(run, fresh);
  }
  return { isGrown, isFormatted, isReset: kept !== undefined, isFreshCard: fresh.length > 0 };
}

/** Gives the Pi its identity and its name, from the data partition mounted at `data`. */
async function nameThePi(data: string): Promise<void> {
  const hostname = await ensureIdentity(data, await readOptional('/etc/machine-id'), await readOptional(SERIAL_NUMBER));
  await writeFile('/proc/sys/kernel/hostname', hostname);
  console.log(`Host name ${hostname}`);
  console.log(`Kiosk name ${await ensureKioskName(data, hostname)}`);
}

/**
 * A card folder, or a FAT partition (mounted in a new folder in `places` for the import, `mounted` collects it to
 * unmount).
 */
export async function cardFolder(
  card: string,
  run: Run,
  mounted: string[],
  places = '/run'
): Promise<string | undefined> {
  const info = await statOrNull(card);
  if (!info) return undefined;
  if (info.isDirectory()) return card;
  const folder = await mkdtemp(path.join(places, 'kiosk-first-boot-card-'));
  try {
    await must(run, ['mount', '-t', 'vfat', card, folder]);
  } catch (error) {
    await rmdir(folder);
    throw error;
  }
  mounted.push(folder);
  return folder;
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      data: { type: 'string', default: '/dev/disk/by-partlabel/data' },
      card: { type: 'string', multiple: true, default: ['/dev/disk/by-partlabel/autoboot'] }
    }
  });
  const run = runCommand;
  const mountpoint = await mkdtemp('/run/kiosk-first-boot-data-');
  const mounted = [mountpoint];
  try {
    const cards: [card: string, folder: string][] = [];
    for (const card of values.card) {
      // One card at a time, in the order given: each may mount a partition.
      // eslint-disable-next-line no-await-in-loop
      const folder = await cardFolder(card, run, mounted);
      if (folder) cards.push([card, folder]);
    }
    const prepared = await prepareData(values.data, mountpoint, { run, cards: cards.map(([, folder]) => folder) });
    if (prepared.isGrown) console.log('Grew the data partition to the end of the card');
    if (prepared.isReset) {
      console.log('Reset: formatted the data partition, keeping the name and the settings');
    } else if (prepared.isFormatted) {
      console.log(
        prepared.isFreshCard ? 'Formatted the data partition of a card just flashed' : 'Formatted the data partition'
      );
    }

    for (const [card, folder] of cards) {
      // eslint-disable-next-line no-await-in-loop
      if (await didImportOwnConfig(folder, mountpoint, { run })) {
        console.log(`Took in the screen's config.txt lines from ${card}`);
      }
      // eslint-disable-next-line no-await-in-loop
      const imported = await importImager(folder, mountpoint, { run });
      if (!imported) continue;
      // Never the Wi-Fi password: only what was taken in.
      const wifi = imported.wifi.length > 0 ? imported.wifi.join(', ') : 'none';
      console.log(
        `Took in Raspberry Pi Imager's settings from ${card}: host name ${imported.hostname ?? 'none'}, ` +
          `${imported.sshKeys} SSH key(s), Wi-Fi ${wifi}`
      );
    }

    await nameThePi(mountpoint);
  } finally {
    // rmdir, never rm -r: a folder that did not unmount still holds the partition's files.
    await Promise.all(
      mounted.map(async folder => {
        await run(['umount', folder]);
        try {
          await rmdir(folder);
        } catch {
          // Still mounted: left for the reboot to clear.
        }
      })
    );
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
