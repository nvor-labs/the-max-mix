// @vitest-environment node
import { existsSync } from 'node:fs';
import { cp, mkdir, mkdtemp, readdir, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import {
  CARD_CONFIG,
  cardFolder,
  connectionFileName,
  connectionFileNames,
  DATA_PATHS,
  defaultHostname,
  ensureIdentity,
  ensureKioskName,
  FRESH_CARD,
  importImager,
  didImportOwnConfig,
  keyFileValue,
  canGrow,
  nmConnection,
  parseNetworkConfig,
  parseUserData,
  partitionPlace,
  prepareData,
  RESET_FLAG,
  RESET_STAGE,
  justFlashed
} from './kiosk-first-boot.ts';
import type { Result } from './run-command.ts';

const FIXTURES = fileURLToPath(new URL('imager-fixtures', import.meta.url));
const fixture = (name: string, file: string) => readFile(path.join(FIXTURES, name, file), 'utf8');
const ME = { uid: process.getuid?.() ?? 0, gid: process.getgid?.() ?? 0 };

/** An empty folder for one test, removed after it. */
async function folder(): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), 'kiosk-first-boot-'));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  return root;
}

describe('parseUserData', () => {
  it("reads Imager 2's host name, account and SSH keys", async () => {
    expect(parseUserData(await fixture('imager-2', 'user-data'))).toEqual({
      hostname: 'the-max-mix-4',
      user: 'admin',
      sshKeys: [
        'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIFixtureKeyForTestsOnlyNotARealKey0000000001 nikolai@laptop',
        'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIFixtureKeyForTestsOnlyNotARealKey0000000002 nikolai@phone'
      ]
    });
  });

  it("reads Imager 1's users list", async () => {
    expect(parseUserData(await fixture('imager-1', 'user-data'))).toEqual({
      hostname: 'the-max-mix',
      user: 'admin',
      sshKeys: ['ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIFixtureKeyForTestsOnlyNotARealKey0000000003 nikolai@old-laptop']
    });
  });

  it('lowers the host name, and takes an account with no keys', async () => {
    expect(parseUserData(await fixture('imager-2-open', 'user-data'))).toEqual({
      hostname: 'kitchen-kiosk',
      user: 'pi',
      sshKeys: []
    });
  });

  it('skips a host name the Pi could not have, and anything that is not user-data', () => {
    expect(parseUserData('hostname: "bad name; rm -rf /"\n')).toEqual({ sshKeys: [] });
    expect(parseUserData('hostname: -dash\n')).toEqual({ sshKeys: [] });
    expect(parseUserData('users:\n- default\n- name: admin\n  ssh_authorized_keys: ["a", 1, ""]\n')).toEqual({
      user: 'admin',
      sshKeys: ['a']
    });
    expect(parseUserData('')).toEqual({ sshKeys: [] });
    expect(parseUserData('- a list\n')).toEqual({ sshKeys: [] });
  });
});

describe('parseNetworkConfig', () => {
  it("reads Imager 2's network, its passphrase exactly as typed", async () => {
    expect(parseNetworkConfig(await fixture('imager-2', 'network-config'))).toEqual([
      { ssid: 'Home Wi-Fi', password: ' correct horse "battery" ', isHidden: false }
    ]);
  });

  it('reads a hidden open network', async () => {
    expect(parseNetworkConfig(await fixture('imager-2-open', 'network-config'))).toEqual([
      { ssid: 'Café/Guest', isHidden: true }
    ]);
  });

  it("reads Imager 1's, past the renderer among the interfaces", async () => {
    const key = '8c0ffee5d1b2a3c4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c';
    expect(parseNetworkConfig(await fixture('imager-1', 'network-config'))).toEqual([
      { ssid: 'Home Wi-Fi', password: key, isHidden: false }
    ]);
  });

  it('reads netplan without its top-level network, and a password under auth', () => {
    const config = 'wifis:\n  wlan0:\n    access-points:\n      Lab:\n        auth:\n          password: secret12\n';
    expect(parseNetworkConfig(config)).toEqual([{ ssid: 'Lab', password: 'secret12', isHidden: false }]);
    expect(parseNetworkConfig('network:\n  version: 2\n  ethernets:\n    eth0:\n      dhcp4: true\n')).toEqual([]);
    expect(parseNetworkConfig('')).toEqual([]);
  });
});

describe('nmConnection', () => {
  it('writes a profile NetworkManager joins the network with', () => {
    const uuid = '2b0c6f4e-7a1d-4c5e-9b8f-0d1e2f3a4b5c';
    expect(nmConnection({ ssid: 'Home Wi-Fi', password: 'secret12', isHidden: false }, uuid)).toBe(
      [
        '[connection]',
        'id=Home Wi-Fi',
        `uuid=${uuid}`,
        'type=wifi',
        '',
        '[wifi]',
        'mode=infrastructure',
        'ssid=Home Wi-Fi',
        '',
        '[wifi-security]',
        'key-mgmt=wpa-psk',
        'psk=secret12',
        '',
        '[ipv4]',
        'method=auto',
        '',
        '[ipv6]',
        'addr-gen-mode=default',
        'method=auto',
        ''
      ].join('\n')
    );
  });

  it('leaves the security out for an open network, and marks a hidden one', () => {
    const profile = nmConnection({ ssid: 'Café/Guest', isHidden: true });
    expect(profile).toContain('ssid=Café/Guest\nhidden=true\n');
    expect(profile).not.toContain('wifi-security');
  });

  it("escapes what GLib's key files would read otherwise", () => {
    expect(keyFileValue(' correct horse "battery" ')).toBe(String.raw`\scorrect horse "battery"\s`);
    expect(keyFileValue('a\\b\nc\td')).toBe(String.raw`a\\b\nc\td`);
    expect(keyFileValue('  ')).toBe(String.raw`\s\s`);
  });

  it('names the file after the network, safely', () => {
    expect(connectionFileName('Café/Guest')).toBe('Café_Guest.nmconnection');
    expect(connectionFileName('..')).toBe('_.nmconnection');
    expect(connectionFileName('')).toBe('wifi.nmconnection');
  });

  it('gives networks whose names come out the same a file each', () => {
    expect(connectionFileNames(['Home/5G', 'Home_5G', 'Home_5G-2', 'Lab'])).toEqual([
      'Home_5G.nmconnection',
      'Home_5G-2.nmconnection',
      'Home_5G-2-2.nmconnection',
      'Lab.nmconnection'
    ]);
    expect(connectionFileNames(['Home_5G-2', 'Home/5G', 'Home_5G'])).toEqual([
      'Home_5G-2.nmconnection',
      'Home_5G.nmconnection',
      'Home_5G-3.nmconnection'
    ]);
  });
});

/** A copy of an Imager fixture as a card's first partition, with a file of the card's own beside it. */
async function card(name: string): Promise<string> {
  const copy = path.join(await folder(), 'card');
  await cp(path.join(FIXTURES, name), copy, { recursive: true });
  await writeFile(path.join(copy, 'config.txt'), 'arm_64bit=1\n');
  return copy;
}

/** A command runner that answers every command, after `onRun`, and keeps a list of them. */
function recording(onRun?: (argv: string[]) => Promise<void> | void) {
  const calls: string[] = [];
  const run = async (argv: string[]): Promise<Result> => {
    calls.push(argv.join(' '));
    await onRun?.(argv);
    return { code: 0, stdout: '', stderr: '' };
  };
  return { run, calls };
}

/** A command runner whose every command fails. */
const failing = (): Promise<Result> => Promise.resolve({ code: 1, stdout: '', stderr: 'sfdisk: device busy\n' });

describe('importImager', () => {
  it("puts Imager's settings on /data and deletes them from the card", async () => {
    const boot = await card('imager-2');
    const data = await folder();

    expect(await importImager(boot, data, { owner: ME, run: recording().run })).toEqual({
      hostname: 'the-max-mix-4',
      sshKeys: 2,
      wifi: ['Home Wi-Fi']
    });
    expect(await readFile(path.join(data, DATA_PATHS.hostname), 'utf8')).toBe('the-max-mix-4\n');
    const keys = path.join(data, DATA_PATHS.nikolaiHome, '.ssh', 'authorized_keys');
    expect((await readFile(keys, 'utf8')).split('\n')).toHaveLength(3);
    expect((await stat(keys)).mode & 0o777).toBe(0o600);
    expect((await stat(path.dirname(keys))).mode & 0o777).toBe(0o700);
    const profile = path.join(data, DATA_PATHS.connections, 'Home Wi-Fi.nmconnection');
    expect(await readFile(profile, 'utf8')).toContain(String.raw`psk=\scorrect horse "battery"\s`);
    expect((await stat(profile)).mode & 0o777).toBe(0o600);
    // Only the card's other files are left.
    expect(await readdir(boot)).toEqual(['config.txt']);
  });

  it('takes in a card with Wi-Fi only, and leaves the keys alone', async () => {
    const boot = await card('imager-2-open');
    const data = await folder();

    expect(await importImager(boot, data, { owner: ME, run: recording().run })).toEqual({
      hostname: 'kitchen-kiosk',
      sshKeys: 0,
      wifi: ['Café/Guest']
    });
    expect(await readdir(path.join(data, DATA_PATHS.connections))).toEqual(['Café_Guest.nmconnection']);
    await expect(stat(path.join(data, DATA_PATHS.nikolaiHome))).rejects.toThrow('ENOENT');
  });

  it('takes in what it can read, skipping a file that is not YAML', async () => {
    const boot = await card('imager-2');
    await writeFile(path.join(boot, 'user-data'), 'user: [unclosed\n');
    const warn = vi.spyOn(console, 'warn').mockReturnValue();
    onTestFinished(() => {
      warn.mockRestore();
    });

    expect(await importImager(boot, await folder(), { owner: ME, run: recording().run })).toEqual({
      sshKeys: 0,
      wifi: ['Home Wi-Fi']
    });
    expect(warn).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('user-data'));
    expect(await readdir(boot)).toEqual(['config.txt']);
  });

  it('does nothing without Imager files', async () => {
    const boot = await folder();
    await writeFile(path.join(boot, 'config.txt'), '');
    expect(await importImager(boot, await folder(), { owner: ME, run: recording().run })).toBeUndefined();
    expect(await readdir(boot)).toEqual(['config.txt']);
  });

  it("has /data synced before it deletes the card's copies, so a power cut loses neither", async () => {
    const boot = await card('imager-2');
    const data = await folder();
    const profile = path.join(data, DATA_PATHS.connections, 'Home Wi-Fi.nmconnection');
    const seen: { card: string[]; isOnData: boolean }[] = [];
    const { run, calls } = recording(async () => {
      seen.push({ card: (await readdir(boot)).toSorted((a, b) => a.localeCompare(b)), isOnData: existsSync(profile) });
    });

    await importImager(boot, data, { owner: ME, run });
    expect(calls).toEqual(['sync']);
    expect(seen).toEqual([{ card: ['config.txt', 'meta-data', 'network-config', 'user-data'], isOnData: true }]);
    expect(await readdir(boot)).toEqual(['config.txt']);
  });

  it('writes a profile for each of two networks whose names make the same file name', async () => {
    const boot = await folder();
    await writeFile(
      path.join(boot, 'network-config'),
      [
        'network:',
        '  version: 2',
        '  wifis:',
        '    wlan0:',
        '      access-points:',
        '        "Home/5G":',
        '          password: "first-password"',
        '        "Home_5G":',
        '          password: "second-password"',
        ''
      ].join('\n')
    );
    const data = await folder();

    expect((await importImager(boot, data, { owner: ME, run: recording().run }))?.wifi).toEqual(['Home/5G', 'Home_5G']);
    const connections = path.join(data, DATA_PATHS.connections);
    expect((await readdir(connections)).toSorted((a, b) => a.localeCompare(b))).toEqual([
      'Home_5G-2.nmconnection',
      'Home_5G.nmconnection'
    ]);
    const [first, second] = await Promise.all(
      ['Home_5G.nmconnection', 'Home_5G-2.nmconnection'].map(name => readFile(path.join(connections, name), 'utf8'))
    );
    expect(first).toContain('ssid=Home/5G\n');
    expect(first).toContain('psk=first-password\n');
    expect(second).toContain('ssid=Home_5G\n');
    expect(second).toContain('psk=second-password\n');
  });
});

describe('didImportOwnConfig', () => {
  it("moves the screen's config.txt lines from the card to /data, once", async () => {
    const root = await folder();
    const [boot, data] = [path.join(root, 'card'), path.join(root, 'data')];
    await mkdir(boot);
    const lines = 'dtoverlay=vc4-kms-dsi-waveshare-panel,10_1_inch,dsi0\n';
    await writeFile(path.join(boot, CARD_CONFIG), lines);

    const seen: string[][] = [];
    const { run, calls } = recording(async () => {
      seen.push([...(await readdir(boot)), await readFile(path.join(data, DATA_PATHS.ownConfig), 'utf8')]);
    });

    await expect(didImportOwnConfig(boot, data, { run })).resolves.toBe(true);
    await expect(readFile(path.join(data, DATA_PATHS.ownConfig), 'utf8')).resolves.toBe(lines);
    await expect(readdir(boot)).resolves.toEqual([]);
    // /data was synced while the card still had its copy, so a power cut loses neither.
    expect(calls).toEqual(['sync']);
    expect(seen).toEqual([[CARD_CONFIG, lines]]);

    // Lines changed on /data since are left alone: the card has nothing more to give.
    await writeFile(path.join(data, DATA_PATHS.ownConfig), 'camera_auto_detect=0\n');
    await expect(didImportOwnConfig(boot, data, { run })).resolves.toBe(false);
    await expect(readFile(path.join(data, DATA_PATHS.ownConfig), 'utf8')).resolves.toBe('camera_auto_detect=0\n');
  });
});

describe('defaultHostname', () => {
  it('ends in the last 4 hex digits of the serial number', () => {
    expect(defaultHostname('100000003a9b7c2d\0')).toBe('the-max-mix-7c2d');
  });

  it('is plain the-max-mix without a serial number', () => {
    expect(defaultHostname()).toBe('the-max-mix');
    expect(defaultHostname('')).toBe('the-max-mix');
  });
});

describe('ensureKioskName', () => {
  it("gives a friend's kiosk its name by its host name, once", async () => {
    const data = await folder();
    expect(await ensureKioskName(data, 'the-max-mix-101')).toBe('The Norbeats');
    expect(await readFile(path.join(data, DATA_PATHS.kioskName), 'utf8')).toBe('The Norbeats\n');
    // Kept: a later host name does not rename it.
    expect(await ensureKioskName(data, 'the-max-mix-104')).toBe('The Norbeats');
  });

  it('names every other kiosk after its host name, once', async () => {
    const data = await folder();
    expect(await ensureKioskName(data, 'the-max-mix-4')).toBe('The Max Mix 4');
    expect(await readFile(path.join(data, DATA_PATHS.kioskName), 'utf8')).toBe('The Max Mix 4\n');
    expect(await ensureKioskName(data, 'kitchen')).toBe('The Max Mix 4');
  });

  it('names a kiosk after the host name entered in Imager, which is taken in first', async () => {
    const boot = await card('imager-2');
    const userData = path.join(boot, 'user-data');
    await writeFile(userData, (await readFile(userData, 'utf8')).replaceAll('the-max-mix-4', 'the-max-mix-102'));
    const data = await folder();
    await importImager(boot, data, { owner: ME, run: recording().run });
    // As the first boot does it (nameThePi): the host name kept on /data, then the name from it.
    const hostname = await ensureIdentity(data, '', '10000000abcd1234\0');
    expect(hostname).toBe('the-max-mix-102');
    expect(await ensureKioskName(data, hostname)).toBe('Motha.Board');
  });
});

describe('ensureIdentity', () => {
  it('keeps the machine ID systemd made up for the first boot, and returns the name on /data', async () => {
    const data = await folder();
    const id = '0123456789abcdef0123456789abcdef';
    await mkdir(path.dirname(path.join(data, DATA_PATHS.hostname)), { recursive: true });
    await writeFile(path.join(data, DATA_PATHS.hostname), 'kitchen\n');
    expect(await ensureIdentity(data, `${id}\n`, '10000000abcd1234\0')).toBe('kitchen');
    expect(await readFile(path.join(data, DATA_PATHS.machineId), 'utf8')).toBe(`${id}\n`);

    expect(await ensureIdentity(data, 'ffffffffffffffffffffffffffffffff')).toBe('kitchen');
    // Made once only.
    expect(await readFile(path.join(data, DATA_PATHS.machineId), 'utf8')).toBe(`${id}\n`);
  });

  it('names a Pi nobody named after its serial number, once', async () => {
    const data = await folder();
    expect(await ensureIdentity(data, '', '10000000abcd1E2f\0')).toBe('the-max-mix-1e2f');
    expect(await readFile(path.join(data, DATA_PATHS.hostname), 'utf8')).toBe('the-max-mix-1e2f\n');
    expect(await ensureIdentity(data, '', '10000000ffffffff\0')).toBe('the-max-mix-1e2f');
  });

  it('makes a machine ID up when systemd has none', async () => {
    const data = await folder();
    await ensureIdentity(data, '');
    expect(await readFile(path.join(data, DATA_PATHS.machineId), 'utf8')).toMatch(/^[0-9a-f]{32}\n$/);
  });
});

/** A card in /sys/class/block (the card's size and the data partition's place, in sectors) and its /dev entry. */
async function blockDevices(place: { start: number; size: number; diskSize: number }) {
  const root = await folder();
  const sys = path.join(root, 'sys');
  const disk = path.join(root, 'devices', 'mmcblk0');
  await mkdir(path.join(disk, 'mmcblk0p6'), { recursive: true });
  await writeFile(path.join(disk, 'size'), `${place.diskSize}\n`);
  await writeFile(path.join(disk, 'mmcblk0p6', 'partition'), '6\n');
  await writeFile(path.join(disk, 'mmcblk0p6', 'start'), `${place.start}\n`);
  await writeFile(path.join(disk, 'mmcblk0p6', 'size'), `${place.size}\n`);
  await mkdir(sys);
  await symlink(disk, path.join(sys, 'mmcblk0'));
  await symlink(path.join(disk, 'mmcblk0p6'), path.join(sys, 'mmcblk0p6'));
  await mkdir(path.join(root, 'dev'));
  const partition = path.join(root, 'dev', 'mmcblk0p6');
  await writeFile(partition, '');
  // As /dev/disk/by-partlabel/data links to the partition.
  const label = path.join(root, 'dev', 'data');
  await symlink(partition, label);
  return { sys, partition: label, mountpoint: path.join(root, 'mnt') };
}

/**
 * A fake of the commands prepareData runs: blkid finds `filesystem`, mkfs empties the mount point. `onRun` sees each
 * command before it runs.
 */
function fakeCommands(mountpoint: string, filesystem: string, onRun?: (command: string) => Promise<void> | void) {
  const calls: string[] = [];
  const run = async (argv: string[], stdin?: string): Promise<Result> => {
    const [command = ''] = argv;
    calls.push([...argv, ...(stdin === undefined ? [] : [`<${stdin.trim()}`])].join(' ').replaceAll(mountpoint, 'MNT'));
    await onRun?.(command);
    if (command === 'blkid') {
      return filesystem ? { code: 0, stdout: `${filesystem}\n`, stderr: '' } : { code: 2, stdout: '', stderr: '' };
    }
    if (command === 'mkfs.ext4') {
      await rm(mountpoint, { recursive: true, force: true });
      await mkdir(mountpoint);
    }
    return { code: 0, stdout: '', stderr: '' };
  };
  return { run, calls };
}

/** Writes each of `files` (path: content) under `root`. */
async function writeAll(root: string, files: Record<string, string>): Promise<void> {
  await Promise.all(
    Object.entries(files).map(async ([file, content]) => {
      await mkdir(path.dirname(path.join(root, file)), { recursive: true });
      await writeFile(path.join(root, file), content);
    })
  );
}

/** Every file under `root`, as path: content. */
async function readAll(root: string): Promise<Record<string, string>> {
  const entries = await readdir(root, { recursive: true, withFileTypes: true });
  const files = entries.filter(entry => entry.isFile()).map(entry => path.join(entry.parentPath, entry.name));
  const contents = await Promise.all(
    files.map(async file => [path.relative(root, file), await readFile(file, 'utf8')] as const)
  );
  return Object.fromEntries(contents);
}

/** What a reset keeps, and what it does not. */
const KEPT = {
  [DATA_PATHS.hostname]: 'kitchen\n',
  [DATA_PATHS.kioskEnv]: 'KIOSK_VIDEO_MODE=1280x800@60\n',
  [DATA_PATHS.ownConfig]: 'dtoverlay=vc4-kms-dsi-waveshare-panel,10_1_inch,dsi0\n',
  [DATA_PATHS.kioskName]: 'The Max Mix 4\n',
  [DATA_PATHS.claudeSetup]: 'on\n',
  [DATA_PATHS.testSetup]: '{"people":null}\n',
  [DATA_PATHS.testBonds]: '{}\n'
};
const WIPED = {
  [DATA_PATHS.machineId]: '0123456789abcdef0123456789abcdef\n',
  'network/system-connections/Home.nmconnection': '[connection]\n'
};

describe('prepareData', () => {
  const SECTORS_16_GB = 31_116_288;
  const FLASHED = { start: 7_340_032, size: 2048, diskSize: SECTORS_16_GB };
  const GROWN = { ...FLASHED, size: SECTORS_16_GB - FLASHED.start - 33 };

  it('reads where the partition sits', async () => {
    const devices = await blockDevices(FLASHED);
    expect(await partitionPlace(devices.partition, devices.sys)).toEqual({
      disk: '/dev/mmcblk0',
      number: 6,
      ...FLASHED
    });
    expect(canGrow({ disk: '', number: 6, ...FLASHED })).toBe(true);
    expect(canGrow({ disk: '', number: 6, ...GROWN })).toBe(false);
  });

  it('grows and formats a partition with no filesystem', async () => {
    const devices = await blockDevices(FLASHED);
    await mkdir(devices.mountpoint);
    const { run, calls } = fakeCommands(devices.mountpoint, '');

    expect(await prepareData(devices.partition, devices.mountpoint, { run, sys: devices.sys })).toEqual({
      isGrown: true,
      isFormatted: true,
      isReset: false,
      isFreshCard: false
    });
    expect(calls).toEqual([
      'sfdisk --relocate gpt-bak-std /dev/mmcblk0',
      'sfdisk --no-reread --no-tell-kernel -N 6 /dev/mmcblk0 <, +',
      'partx --update --nr 6 /dev/mmcblk0',
      `blkid --probe --output value --match-tag TYPE ${devices.partition}`,
      `mkfs.ext4 -F -q -L data ${devices.partition}`,
      `mount -t ext4 ${devices.partition} MNT`,
      'sync'
    ]);
  });

  it('only mounts a partition that is ready', async () => {
    const devices = await blockDevices(GROWN);
    await mkdir(devices.mountpoint);
    const boot = await folder();
    const { run, calls } = fakeCommands(devices.mountpoint, 'ext4');

    expect(
      await prepareData(devices.partition, devices.mountpoint, { run, sys: devices.sys, cards: [boot], kiosk: ME })
    ).toEqual({
      isGrown: false,
      isFormatted: false,
      isReset: false,
      isFreshCard: false
    });
    expect(calls).toEqual([
      `blkid --probe --output value --match-tag TYPE ${devices.partition}`,
      `mount -t ext4 ${devices.partition} MNT`
    ]);
    expect(await readdir(boot)).toEqual([]);
  });

  it('formats it again after a reset, keeping the name, kiosk.env and config.txt on the card while it does', async () => {
    const devices = await blockDevices(GROWN);
    const data = devices.mountpoint;
    await writeAll(data, { [RESET_FLAG]: '', ...KEPT, ...WIPED });
    const boot = await folder();
    await writeFile(path.join(boot, 'autoboot.txt'), '[all]\n');
    let staged: Record<string, string> = {};
    const { run, calls } = fakeCommands(data, 'ext4', async command => {
      if (command === 'mkfs.ext4') staged = await readAll(path.join(boot, RESET_STAGE));
    });

    expect(await prepareData(devices.partition, data, { run, sys: devices.sys, cards: [boot], kiosk: ME })).toEqual({
      isGrown: false,
      isFormatted: true,
      isReset: true,
      isFreshCard: false
    });
    // The card held every kept file, and said it held them all, before anything formatted /data.
    expect(staged).toEqual({ ...KEPT, complete: '' });
    expect(calls).toEqual([
      `blkid --probe --output value --match-tag TYPE ${devices.partition}`,
      `mount -t ext4 ${devices.partition} MNT`,
      'sync',
      'sync',
      'umount MNT',
      `mkfs.ext4 -F -q -L data ${devices.partition}`,
      `mount -t ext4 ${devices.partition} MNT`,
      'sync',
      'sync'
    ]);
    expect(await readAll(data)).toEqual(KEPT);
    expect(await readdir(boot)).toEqual(['autoboot.txt']);
    // The setup kept for testing holds sign-ins and keys.
    const modeOf = async (file: string) => (await stat(path.join(data, file))).mode & 0o777;
    expect(await modeOf(DATA_PATHS.testSetup)).toBe(0o600);
    expect(await modeOf(DATA_PATHS.testBonds)).toBe(0o600);
    expect(await modeOf(DATA_PATHS.kioskName)).toBe(0o644);
  });

  it('keeps no link in place of a file, nor one too large for the card', async () => {
    const devices = await blockDevices(GROWN);
    const data = devices.mountpoint;
    await writeAll(data, {
      [RESET_FLAG]: '',
      [DATA_PATHS.hostname]: 'kitchen\n',
      [DATA_PATHS.testBonds]: 'x'.repeat(2 * 1024 * 1024 + 1),
      'ssh/ssh_host_ed25519_key': 'a private key'
    });
    await mkdir(path.dirname(path.join(data, DATA_PATHS.testSetup)), { recursive: true });
    await symlink(path.join(data, 'ssh/ssh_host_ed25519_key'), path.join(data, DATA_PATHS.testSetup));
    const { run } = fakeCommands(data, 'ext4');
    await prepareData(devices.partition, data, { run, sys: devices.sys, cards: [await folder()], kiosk: ME });
    expect(await readAll(data)).toEqual({ [DATA_PATHS.hostname]: 'kitchen\n' });
  });

  it('finishes a reset cut short once the card held the kept files, whatever /data holds by then', async () => {
    // The power went during the format: /data may be half formatted, or formatted with nothing on it yet.
    const devices = await blockDevices(GROWN);
    const data = devices.mountpoint;
    await writeAll(data, WIPED);
    const boot = await folder();
    await writeAll(path.join(boot, RESET_STAGE), { ...KEPT, complete: '' });
    const { run, calls } = fakeCommands(data, '');

    expect(await prepareData(devices.partition, data, { run, sys: devices.sys, cards: [boot], kiosk: ME })).toEqual({
      isGrown: false,
      isFormatted: true,
      isReset: true,
      isFreshCard: false
    });
    expect(calls).toEqual([
      `mkfs.ext4 -F -q -L data ${devices.partition}`,
      `mount -t ext4 ${devices.partition} MNT`,
      'sync',
      'sync'
    ]);
    expect(await readAll(data)).toEqual(KEPT);
    expect(await readdir(boot)).toEqual([]);
  });

  it('starts a reset again when the power went before the card held all the kept files', async () => {
    const devices = await blockDevices(GROWN);
    const data = devices.mountpoint;
    await writeAll(data, { [RESET_FLAG]: '', ...KEPT, ...WIPED });
    const boot = await folder();
    // Half written, and never marked complete: /data still has everything.
    await writeAll(path.join(boot, RESET_STAGE), { [DATA_PATHS.hostname]: 'kit' });
    const { run } = fakeCommands(data, 'ext4');

    expect(
      (await prepareData(devices.partition, data, { run, sys: devices.sys, cards: [boot], kiosk: ME })).isReset
    ).toBe(true);
    expect(await readAll(data)).toEqual(KEPT);
    expect(await readdir(boot)).toEqual([]);
  });

  it('keeps /data, and the reset for the next boot, when the kept files have nowhere to go', async () => {
    const devices = await blockDevices(GROWN);
    const data = devices.mountpoint;
    await writeAll(data, { [RESET_FLAG]: '', ...KEPT, ...WIPED });
    // A card that cannot hold the folder: a file where it would be mounted.
    const notAFolder = path.join(await folder(), 'card');
    await writeFile(notAFolder, '');
    const error = vi.spyOn(console, 'error').mockReturnValue();
    onTestFinished(() => {
      error.mockRestore();
    });

    for (const cards of [[], [notAFolder]]) {
      const { run, calls } = fakeCommands(data, 'ext4');
      // eslint-disable-next-line no-await-in-loop -- one after the other, on the same /data
      expect(await prepareData(devices.partition, data, { run, sys: devices.sys, cards, kiosk: ME })).toEqual({
        isGrown: false,
        isFormatted: false,
        isReset: false,
        isFreshCard: false
      });
      expect(calls.some(call => call.startsWith('mkfs'))).toBe(false);
      // eslint-disable-next-line no-await-in-loop -- one after the other, on the same /data
      expect(await readAll(data)).toEqual({ [RESET_FLAG]: '', ...KEPT, ...WIPED });
    }
    expect(error).toHaveBeenCalledTimes(2);
  });

  it("formats a card just flashed over the kiosk it was before, and takes the flash image's mark off only then", async () => {
    // Imager wrote only the image, which ends before the data partition: the old kiosk's is still there, grown already.
    const devices = await blockDevices(GROWN);
    const data = devices.mountpoint;
    await mkdir(path.join(data, 'home/kiosk/.cache'), { recursive: true });
    await writeAll(data, { [DATA_PATHS.hostname]: 'the-max-mix-4\n' });
    const boot = await folder();
    const mark = path.join(boot, FRESH_CARD);
    await writeFile(mark, 'Flashed with THE MAX MIX dev\n');
    await writeFile(path.join(boot, 'autoboot.txt'), '[all]\n');
    const marked: string[] = [];
    const { run, calls } = fakeCommands(data, 'ext4', command => {
      if (existsSync(mark)) marked.push(command);
    });

    expect(await prepareData(devices.partition, data, { run, sys: devices.sys, cards: [boot], kiosk: ME })).toEqual({
      isGrown: false,
      isFormatted: true,
      isReset: false,
      isFreshCard: true
    });
    expect(calls).toEqual([
      `mkfs.ext4 -F -q -L data ${devices.partition}`,
      `mount -t ext4 ${devices.partition} MNT`,
      'sync',
      'sync'
    ]);
    // A power cut before the new filesystem was synced leaves the mark, so the next boot formats it again.
    expect(marked).toEqual(['mkfs.ext4', 'mount', 'sync']);
    expect(await readdir(data)).toEqual([]);
    expect(await readdir(boot)).toEqual(['autoboot.txt']);
  });

  it('grows the filesystem of a partition that grew', async () => {
    const devices = await blockDevices(FLASHED);
    await mkdir(devices.mountpoint);
    const { run, calls } = fakeCommands(devices.mountpoint, 'ext4');

    await prepareData(devices.partition, devices.mountpoint, { run, sys: devices.sys });
    expect(calls.at(-1)).toBe(`resize2fs ${devices.partition}`);
  });

  it('stops when a command fails', async () => {
    const devices = await blockDevices(FLASHED);
    const prepared = prepareData(devices.partition, devices.mountpoint, { run: failing, sys: devices.sys });
    await expect(prepared).rejects.toThrow(
      'sfdisk --relocate gpt-bak-std /dev/mmcblk0 failed (1): sfdisk: device busy'
    );
  });
});

describe('justFlashed', () => {
  it("finds the cards with the flash image's mark on them, and leaves it there", async () => {
    const [empty, flashed] = await Promise.all([folder(), folder()]);
    await writeFile(path.join(flashed, FRESH_CARD), 'Flashed with THE MAX MIX dev\n');
    await writeFile(path.join(flashed, 'autoboot.txt'), '[all]\n');

    await expect(justFlashed([empty, flashed])).resolves.toEqual([flashed]);
    expect((await readdir(flashed)).toSorted((a, b) => a.localeCompare(b))).toEqual(['autoboot.txt', FRESH_CARD]);
  });

  it('skips a mark that could not be taken off, so a card is never formatted at every boot', async () => {
    const flashed = await folder();
    // A folder where the mark should be, which rm without recursive refuses, as it would anything on a read-only card.
    await mkdir(path.join(flashed, FRESH_CARD));
    const error = vi.spyOn(console, 'error').mockReturnValue();
    onTestFinished(() => {
      error.mockRestore();
    });
    await expect(justFlashed([flashed])).resolves.toEqual([]);
  });
});

describe('cardFolder', () => {
  it('takes a folder as it is', async () => {
    const boot = await folder();
    const mounted: string[] = [];
    expect(await cardFolder(boot, recording().run, mounted)).toBe(boot);
    expect(mounted).toEqual([]);
  });

  it('mounts a partition in a folder of its own, and removes that folder when it does not mount', async () => {
    const places = await folder();
    const partition = path.join(await folder(), 'partition');
    await writeFile(partition, '');
    const mounted: string[] = [];
    const { run, calls } = recording();
    const folderOf = await cardFolder(partition, run, mounted, places);
    expect(mounted).toEqual([folderOf]);
    expect(calls).toEqual([`mount -t vfat ${partition} ${folderOf}`]);

    await expect(cardFolder(partition, failing, mounted, places)).rejects.toThrow('device busy');
    expect(mounted).toEqual([folderOf]);
    expect(await readdir(places)).toEqual([path.basename(folderOf ?? '')]);
  });

  it('has nothing for a card that is not there', async () => {
    const missing = path.join(await folder(), 'missing');
    expect(await cardFolder(missing, recording().run, [])).toBeUndefined();
  });
});

describe('kiosk-first-boot.service', () => {
  it('is done with the data partition before its disk check and its mount, which each want it to themselves', async () => {
    const systemd = new URL('../../image/rootfs/etc/systemd/system/', import.meta.url);
    const unit = await readFile(new URL('kiosk-first-boot.service', systemd), 'utf8');
    const before = /^Before=(.*)$/m.exec(unit)?.[1]?.split(' ');
    // systemd's own unit for the check of fstab's PARTLABEL=data.
    expect(before).toContain(String.raw`systemd-fsck@dev-disk-by\x2dpartlabel-data.service`);
    expect(before).toContain('data.mount');
  });
});
