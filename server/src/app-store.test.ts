// @vitest-environment node
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { appsOnData, isRunning } from './app-store.ts';

/**
 * A store in a folder of the test's own, removed after it. `store(pid)` is the store as the updater with that pid sees
 * it; only the pids in `running` count as running.
 */
async function place() {
  const made = await mkdtemp(path.join(tmpdir(), 'app-store-'));
  // The real path: macOS's temporary folder is behind a link.
  const root = await realpath(made);
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  const lockFile = path.join(root, 'run', 'updating');
  const running = new Set<number>();
  const store = (pid: number, isAlive = (holder: number) => running.has(holder)) =>
    appsOnData(() => Promise.resolve(), { apps: path.join(root, 'apps'), lockFile, pid, isAlive, pollMs: 10 });
  return { root, lockFile, running, store };
}

describe('the updater lock', () => {
  it('takes over a lock file that names no process: empty, garbage, or the pids 0 and 1', async () => {
    const { lockFile, store } = await place();
    await mkdir(path.dirname(lockFile), { recursive: true });
    // Everything counts as running, so only what the file says can make the lock stale.
    const updater = store(4242, () => true);
    for (const content of ['', '\n', 'nope\n', '12abc\n', '0\n', '1\n', '-5\n', '99999999999999999999\n']) {
      // One file at a time.
      // eslint-disable-next-line no-await-in-loop
      await writeFile(lockFile, content);
      // eslint-disable-next-line no-await-in-loop
      await expect(updater.lock(), JSON.stringify(content)).resolves.toBe(true);
      // eslint-disable-next-line no-await-in-loop
      await expect(readFile(lockFile, 'utf8')).resolves.toBe('4242\n');
    }
  });

  it('refuses while a running updater holds it, and takes it over once that one has ended', async () => {
    const { lockFile, running, store } = await place();
    running.add(100);
    running.add(200);
    await expect(store(100).lock()).resolves.toBe(true);
    await expect(store(200).lock()).resolves.toBe(false);
    // 100 crashed: its lock is still there, but it names a process that is gone.
    running.delete(100);
    await expect(store(200).lock()).resolves.toBe(true);
    await expect(readFile(lockFile, 'utf8')).resolves.toBe('200\n');
  });

  it('lets exactly one of several updater runs take a stale lock at the same time', { repeats: 50 }, async () => {
    const { lockFile, running, store } = await place();
    const pids = [301, 302, 303, 304, 305, 306, 307, 308];
    for (const pid of pids) running.add(pid);
    await store(300).lock();
    // 300 is gone, and eight updater runs start at once.
    const results = await Promise.all(pids.map(pid => store(pid).lock()));
    expect(results.filter(Boolean)).toHaveLength(1);
    const winner = pids[results.indexOf(true)];
    await expect(readFile(lockFile, 'utf8')).resolves.toBe(`${String(winner)}\n`);
    // Nothing is left beside the lock.
    await expect(readdir(path.dirname(lockFile))).resolves.toEqual(['updating']);
  });

  it('gets past an updater that crashed while it cleared a stale lock', async () => {
    const { lockFile, running, store } = await place();
    running.add(1001);
    await mkdir(path.dirname(lockFile), { recursive: true });
    await writeFile(lockFile, '999\n');
    await writeFile(`${lockFile}.breaking`, '998\n');
    await expect(store(1001).lock()).resolves.toBe(false);
    await expect(store(1001).lock()).resolves.toBe(true);
  });

  it('lets exactly one of several updater runs take a free lock at the same time', async () => {
    const { running, store } = await place();
    const pids = [401, 402, 403, 404, 405, 406];
    for (const pid of pids) running.add(pid);
    const results = await Promise.all(pids.map(pid => store(pid).lock()));
    expect(results.filter(Boolean)).toHaveLength(1);
  });

  it('removes only its own lock', async () => {
    const { running, store } = await place();
    running.add(500);
    running.add(600);
    const first = store(500);
    const second = store(600);
    await first.lock();
    await second.unlock();
    await expect(second.lock()).resolves.toBe(false);
    await first.unlock();
    await expect(second.lock()).resolves.toBe(true);
  });

  it('waits for the lock when asked to, and gives up at the end of the wait', async () => {
    const { running, store } = await place();
    running.add(700);
    running.add(800);
    const first = store(700);
    await first.lock();
    const second = store(800);
    await expect(second.lock(50)).resolves.toBe(false);
    const waiting = second.lock(5000);
    setTimeout(() => void first.unlock(), 30);
    await expect(waiting).resolves.toBe(true);
  });

  it('keeps waiting for the lock when the wall clock jumps forward, as it does when NTP syncs at boot', async () => {
    const { running, store } = await place();
    running.add(710);
    running.add(810);
    const first = store(710);
    await first.lock();
    let wall = Date.now();
    vi.spyOn(Date, 'now').mockImplementation(() => (wall += 60 * 60_000));
    const waiting = store(810).lock(5000);
    setTimeout(() => void first.unlock(), 30);
    await expect(waiting).resolves.toBe(true);
  });

  it('counts a process as running when it exists, even one it may not signal, and not once it has ended', async () => {
    expect(isRunning(process.pid)).toBe(true);
    // pid 1 is init, which a user may not signal (EPERM) and root may.
    expect(isRunning(1)).toBe(true);
    const child = execFile(process.execPath, ['-e', '']);
    await once(child, 'exit');
    expect(isRunning(child.pid ?? 0)).toBe(false);
  });
});

describe('downloading an app', () => {
  it('stops reading as soon as the archive is bigger than its manifest says, and leaves nothing behind', async () => {
    const { root, store } = await place();
    let pulls = 0;
    const chunk = new Uint8Array(64 * 1024);
    const body = new ReadableStream<Uint8Array>({
      pull: controller => {
        pulls += 1;
        // Far more than the manifest says: 64 MB.
        if (pulls > 1000) controller.close();
        else controller.enqueue(chunk);
      }
    });
    vi.stubGlobal('fetch', () => Promise.resolve(new Response(body)));
    onTestFinished(() => {
      vi.unstubAllGlobals();
    });
    const expected = { sha256: 'a'.repeat(64), size: 100_000 };
    await expect(store(900).fetch('https://example.test/app.tar.gz', expected, 'v1.0.1+bbb', 'v1+aaa')).rejects.toThrow(
      'The app archive is bigger than its manifest says.'
    );
    // Two chunks pass the size; the stream may have read a few ahead.
    expect(pulls).toBeLessThan(10);
    await expect(readdir(path.join(root, 'apps'))).resolves.toEqual([]);
  });
});
