// The apps on /data, for image-update.ts's Apps: a release that changed only the app (the web app and kiosk-server)
// reaches a Pi as a small signed archive instead of a whole bundle. Each lives in /data/the-max-mix/apps/<version>, with
// an `over` file naming the slot release it was put over. `current` and `previous` link to the one in use and the one
// before it, and a `trial` file is there while a new one is being tried. /run/the-max-mix/app names the app in use:
// the image's app-select sets it at boot from these, and the updater changes it (root only; kiosk-server only reads).
import { createHash, verify, X509Certificate } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { link, mkdir, readdir, readFile, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { ReadableStream as WebStream } from 'node:stream/web';
import type { Apps } from './image-update.ts';
import { monotonicNow } from './watchdog.ts';

const APPS = '/data/the-max-mix/apps';
/** The app in use (image/rootfs/usr/local/lib/the-max-mix/app-select). */
const IN_USE = '/run/the-max-mix/app';
const BUILT_IN = '/opt/the-max-mix';
/** The certificate the bundles are signed for; the app's manifest is signed with the same key. */
const KEYRING = '/etc/rauc/keyring.pem';
/** One updater at a time: the file names the pid of the one that runs. /run is emptied at each boot. */
const LOCK = '/run/the-max-mix/updating';
/** How often an updater that waits for the lock looks again. */
const LOCK_POLL_MS = 1000;
const DOWNLOAD_TIMEOUT_MS = 10 * 60_000;
/** Versions are `<ref>+<commit>`; anything else is not used as a folder name. */
const VERSION = /^\w[\w.+-]*$/;

/** Runs a program with fixed arguments; rejects when it fails (image-update-io.ts runProgram). */
type Run = (argv: string[]) => Promise<void>;

/** Where the store keeps things, and who asks; the tests use a folder of their own and pretend to be other runs. */
interface StoreOptions {
  apps?: string;
  lockFile?: string;
  pid?: number;
  /** Whether the process with this pid still runs. */
  isAlive?: (pid: number) => boolean;
  pollMs?: number;
}

const errorCode = (error: unknown): unknown => (error as NodeJS.ErrnoException | null)?.code;

/** Whether a process with this pid exists. One that may not be signalled (EPERM) exists too. */
export function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return errorCode(error) === 'EPERM';
  }
}

/**
 * The pid a lock file names, or null when it names none: an empty file, anything but digits, or 0 and 1. Number('') is
 * 0, and process.kill(0, 0) signals the caller's own process group, so it always succeeds: an empty file read that way
 * would hold the lock for ever.
 */
function lockHolder(text: string): number | null {
  if (!/^\d+\n?$/.test(text)) return null;
  const pid = Number(text);
  return Number.isSafeInteger(pid) && pid > 1 ? pid : null;
}

/** What a lock file says: the pid it names (null for none); null when there is no lock file. */
async function readLock(file: string): Promise<{ holder: number | null } | null> {
  try {
    return { holder: lockHolder(await readFile(file, 'utf8')) };
  } catch (error) {
    if (errorCode(error) === 'ENOENT') return null;
    throw error;
  }
}

/** Creates `file` as a link to `own` in one step: false when it is there already. It never exists empty. */
async function didLink(own: string, file: string): Promise<boolean> {
  try {
    await link(own, file);
    return true;
  } catch (error) {
    if (errorCode(error) === 'EEXIST') return false;
    throw error;
  }
}

/**
 * Removes a lock left by an updater that has ended. Several runs can find the same one at once, so only the one that
 * takes `<lock>.breaking` (the same way it takes the lock) may remove it, after it has read it again: the lock cannot
 * change meanwhile, as a new one appears only where there is none and a stale one has nobody to give it back. True when
 * the lock is gone; false while the updater that holds it runs, or another one clears it.
 */
async function didClearStale(file: string, own: string, isAlive: (pid: number) => boolean): Promise<boolean> {
  const isStale = (lock: { holder: number | null }) => lock.holder === null || !isAlive(lock.holder);
  const seen = await readLock(file);
  if (seen === null) return true;
  if (!isStale(seen)) return false;
  const breaker = `${file}.breaking`;
  if (!(await didLink(own, breaker))) {
    // An updater that crashed while it cleared the lock left this behind: the next try goes ahead.
    const clearing = await readLock(breaker);
    if (clearing !== null && isStale(clearing)) await rm(breaker, { force: true });
    return false;
  }
  try {
    const lock = await readLock(file);
    if (lock !== null && !isStale(lock)) return false;
    await rm(file, { force: true });
    return true;
  } finally {
    await rm(breaker, { force: true });
  }
}

/** Takes the lock once, with no wait: false when another running updater holds it. */
async function didLock(file: string, pid: number, isAlive: (pid: number) => boolean): Promise<boolean> {
  await mkdir(path.dirname(file), { recursive: true, mode: 0o755 });
  // The pid is written before the lock appears, so no updater ever reads an empty lock.
  const own = `${file}.${String(pid)}`;
  await writeFile(own, `${String(pid)}\n`, { mode: 0o644 });
  try {
    // Once more after a stale lock is out of the way; another updater may have been quicker.
    return (await didLink(own, file)) || ((await didClearStale(file, own, isAlive)) && (await didLink(own, file)));
  } finally {
    await rm(own, { force: true });
  }
}

/** Removes the lock when it is this updater's. */
async function unlock(file: string, pid: number): Promise<void> {
  const lock = await readLock(file);
  if (lock?.holder === pid) await rm(file, { force: true });
}

/** Points the link `file` at `target` in one step; with no target the link goes. */
async function relink(file: string, target: string | null): Promise<void> {
  if (target === null) {
    await rm(file, { force: true });
    return;
  }
  await mkdir(path.dirname(file), { recursive: true, mode: 0o755 });
  await rm(`${file}.new`, { force: true });
  await symlink(target, `${file}.new`);
  await rename(`${file}.new`, file);
}

/** Whether `signature` is `text`'s, by a certificate in RAUC's keyring. */
async function isSigned(text: string, signature: Buffer): Promise<boolean> {
  const pem = await readFile(KEYRING, 'utf8');
  const certificates = pem.match(/-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/g) ?? [];
  return certificates.some(certificate => {
    try {
      return verify('sha256', Buffer.from(text), new X509Certificate(certificate).publicKey, signature);
    } catch {
      return false;
    }
  });
}

/**
 * Downloads `url` to `file`; resolves to its size and SHA-256. It stops as soon as there is more than `maxSize`, so a
 * wrong archive never fills the card.
 */
async function download(url: string, file: string, maxSize: number): Promise<{ size: number; sha256: string }> {
  const response = await fetch(url, { signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS) });
  if (!response.ok || !response.body) throw new Error(`${url} answered ${response.status}.`);
  const hash = createHash('sha256');
  let size = 0;
  await pipeline(
    Readable.fromWeb(response.body as WebStream),
    async function* (chunks: AsyncIterable<Buffer>) {
      for await (const chunk of chunks) {
        size += chunk.length;
        if (size > maxSize) throw new Error('The app archive is bigger than its manifest says.');
        hash.update(chunk);
        yield chunk;
      }
    },
    createWriteStream(file, { mode: 0o600 })
  );
  return { size, sha256: hash.digest('hex') };
}

export function appsOnData(run: Run, options: StoreOptions = {}): Apps {
  const apps = options.apps ?? APPS;
  const lockFile = options.lockFile ?? LOCK;
  const pid = options.pid ?? process.pid;
  const isAlive = options.isAlive ?? isRunning;
  const pollMs = options.pollMs ?? LOCK_POLL_MS;

  const folder = (version: string): string => {
    if (!VERSION.test(version)) throw new Error(`${version} is not a version.`);
    return path.join(apps, version);
  };

  /** The version a link names, when its folder holds an app; null otherwise. */
  const linked = async (file: string): Promise<string | null> => {
    try {
      const target = await realpath(file);
      return path.dirname(target) === apps && VERSION.test(path.basename(target)) ? path.basename(target) : null;
    } catch {
      return null;
    }
  };

  /**
   * Downloads the archive, checks it against the signed manifest and unpacks it as `version`. The folder appears under
   * its name only once it is whole and on the card.
   */
  const fetchApp = async (
    url: string,
    expected: { sha256: string; size: number },
    version: string,
    over: string
  ): Promise<void> => {
    const target = folder(version);
    const unpacked = path.join(apps, '.new');
    const archive = path.join(apps, '.new.tar.gz');
    await mkdir(apps, { recursive: true, mode: 0o755 });
    await rm(unpacked, { recursive: true, force: true });
    try {
      const got = await download(url, archive, expected.size);
      if (got.size !== expected.size || got.sha256 !== expected.sha256) {
        throw new Error('The app archive is not the one its manifest names.');
      }
      await mkdir(unpacked, { mode: 0o755 });
      await run([
        '/usr/bin/tar',
        '--extract',
        '--gzip',
        '--no-same-owner',
        `--file=${archive}`,
        `--directory=${unpacked}`
      ]);
      await writeFile(path.join(unpacked, 'over'), `${over}\n`, { mode: 0o644 });
      await rm(target, { recursive: true, force: true });
      await rename(unpacked, target);
      await run(['/usr/bin/sync', '--file-system', apps]);
    } finally {
      await rm(archive, { force: true });
      await rm(unpacked, { recursive: true, force: true });
    }
  };

  /** Removes every app but those in `keep`, and what a broken download left. */
  const prune = async (keep: string[]): Promise<void> => {
    let names: string[];
    try {
      names = (await readdir(apps, { withFileTypes: true }))
        .filter(entry => entry.isDirectory())
        .map(entry => entry.name);
    } catch {
      return;
    }
    await Promise.all(
      names
        .filter(name => !keep.includes(name))
        .map(name => rm(path.join(apps, name), { recursive: true, force: true }))
    );
  };

  return {
    folder,
    inUse: () => linked(IN_USE),
    previous: () => linked(path.join(apps, 'previous')),
    over: async version => {
      try {
        return (await readFile(path.join(folder(version), 'over'), 'utf8')).trim();
      } catch {
        return null;
      }
    },
    isTrial: async () => {
      try {
        await readFile(path.join(apps, 'trial'));
        return true;
      } catch {
        return false;
      }
    },
    setTrial: async isTrial => {
      const marker = path.join(apps, 'trial');
      if (!isTrial) {
        await rm(marker, { force: true });
        return;
      }
      await mkdir(apps, { recursive: true, mode: 0o755 });
      await writeFile(marker, '', { flush: true });
    },
    isSigned,
    fetch: fetchApp,
    use: async (version, previous) => {
      await relink(path.join(apps, 'previous'), previous === null ? null : folder(previous));
      await relink(path.join(apps, 'current'), version === null ? null : folder(version));
      await relink(IN_USE, version === null ? BUILT_IN : folder(version));
    },
    prune,
    lock: async (waitMs = 0) => {
      const deadline = monotonicNow() + waitMs;
      // Each try is a few file operations: cheap enough to repeat every second while another updater finishes.
      // eslint-disable-next-line no-await-in-loop
      while (!(await didLock(lockFile, pid, isAlive))) {
        if (monotonicNow() >= deadline) return false;
        // eslint-disable-next-line no-await-in-loop
        await new Promise(resolve => setTimeout(resolve, pollMs));
      }
      return true;
    },
    unlock: () => unlock(lockFile, pid)
  };
}
