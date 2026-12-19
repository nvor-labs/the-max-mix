// @vitest-environment node
import { mkdtemp, readdir, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { updateIO, withMounted } from './image-update-io.ts';
import type { Rauc } from './rauc.ts';

const io = updateIO({} as Rauc);

/** An answer that never ends, and how far it was read. */
function endless() {
  const read = { pulls: 0, isCancelled: false };
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      read.pulls += 1;
      controller.enqueue(new Uint8Array(64 * 1024).fill(32));
    },
    cancel() {
      read.isCancelled = true;
    }
  });
  return { body, read };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('fetching the small files of a release', () => {
  it('reads text and bytes, and null for 404', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string) =>
        Promise.resolve(url.endsWith('gone') ? new Response('', { status: 404 }) : new Response('v1.0.1\n'))
      )
    );
    await expect(io.fetchText('https://example.com/bundle.txt')).resolves.toBe('v1.0.1\n');
    await expect(io.fetchBytes('https://example.com/sig')).resolves.toEqual(Buffer.from('v1.0.1\n'));
    await expect(io.fetchText('https://example.com/gone')).resolves.toBeNull();
    await expect(io.fetchBytes('https://example.com/gone')).resolves.toBeNull();
  });

  it('stops reading an answer that is too large, and closes it', async () => {
    for (const fetchOne of [io.fetchText, io.fetchBytes]) {
      const { body, read } = endless();
      vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(new Response(body)));
      // eslint-disable-next-line no-await-in-loop
      await expect(fetchOne('https://example.com/bundle.txt')).rejects.toThrow('is larger than');
      expect(read.isCancelled).toBe(true);
      expect(read.pulls).toBeLessThan(10);
    }
  });

  it('does not read an answer whose length says it is too large', async () => {
    const { body, read } = endless();
    const response = new Response(body, { headers: { 'Content-Length': String(1024 * 1024) } });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(response));
    await expect(io.fetchText('https://example.com/bundle.txt')).rejects.toThrow('is larger than');
    expect(read.pulls).toBeLessThan(2);
  });
});

/** A folder of the test's own for mount points, and the programs run, as a fake for runProgram that fails `fails`. */
async function mountPlace(fails = '') {
  const made = await mkdtemp(path.join(tmpdir(), 'mounted-'));
  const parent = await realpath(made);
  onTestFinished(() => rm(parent, { recursive: true, force: true }));
  const ran: string[] = [];
  const run = (argv: string[]) => {
    ran.push(argv.map(word => (word.startsWith(parent) ? 'MOUNT_POINT' : word)).join(' '));
    return argv[0] === fails ? Promise.reject(new Error(`${fails} failed`)) : Promise.resolve();
  };
  return { parent, ran, run, prefix: path.join(parent, 'boot-') };
}

describe('mounting a boot partition', () => {
  it('mounts it for the step, and unmounts it and removes the mount point after, also when the step fails', async () => {
    const { parent, ran, run, prefix } = await mountPlace();
    await expect(withMounted('/dev/sda1', () => Promise.resolve('done'), run, prefix)).resolves.toBe('done');
    await expect(withMounted('/dev/sda1', () => Promise.reject(new Error('no root')), run, prefix)).rejects.toThrow(
      'no root'
    );
    expect(ran).toEqual([
      '/usr/bin/mount /dev/sda1 MOUNT_POINT',
      '/usr/bin/umount MOUNT_POINT',
      '/usr/bin/mount /dev/sda1 MOUNT_POINT',
      '/usr/bin/umount MOUNT_POINT'
    ]);
    await expect(readdir(parent)).resolves.toEqual([]);
  });

  it('removes the mount point when the mount fails, and does not run the step', async () => {
    const { parent, ran, run, prefix } = await mountPlace('/usr/bin/mount');
    const step = vi.fn();
    await expect(withMounted('/dev/sda1', step, run, prefix)).rejects.toThrow('/usr/bin/mount failed');
    expect(step).not.toHaveBeenCalled();
    expect(ran).toEqual(['/usr/bin/mount /dev/sda1 MOUNT_POINT']);
    await expect(readdir(parent)).resolves.toEqual([]);
  });
});
