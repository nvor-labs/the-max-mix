// @vitest-environment node
// Runs image/rootfs/usr/local/sbin/kiosk-soloist-update with stand-ins for curl, runuser and the commands that need
// root, so that it "downloads" the archive each test makes and installs nothing.
import { spawnSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { chmod, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';

const SCRIPT = path.join(import.meta.dirname, '../image/rootfs/usr/local/sbin/kiosk-soloist-update');

const folder = mkdtempSync(path.join(tmpdir(), 'kiosk-soloist-update-'));
const bin = path.join(folder, 'bin');
const calls = path.join(folder, 'calls');
const archive = path.join(folder, 'soloist.tar.gz');

const stubs = {
  uname: '#!/bin/sh\necho aarch64\n',
  // Logs its arguments and writes the test's archive to --output.
  curl: `#!/bin/sh\necho "curl $*" >> ${calls}\nwhile [ $# -gt 0 ]; do [ "$1" = --output ] && output=$2; shift; done\ncp ${archive} "$output"\n`,
  runuser: `#!/bin/sh\necho "runuser $*" >> ${calls}\necho "soloist 1.0"\n`,
  install: '#!/bin/sh\nexit 0\n',
  mv: '#!/bin/sh\nexit 0\n'
};

/** Packs `make`'s files in a folder of their own as the archive the next run downloads. */
async function packArchive(make: (content: string) => Promise<void>): Promise<void> {
  const content = path.join(folder, 'content');
  await rm(content, { recursive: true, force: true });
  await mkdir(content);
  await make(content);
  const packed = spawnSync('/usr/bin/tar', ['-czf', archive, '-C', content, 'soloist']);
  if (packed.status !== 0) throw new Error(packed.stderr.toString());
}

async function run(): Promise<{ status: number | null; stderr: string; calls: string[] }> {
  const result = spawnSync('/bin/bash', [SCRIPT], {
    env: { ...process.env, PATH: `${bin}:${process.env['PATH'] ?? ''}` }
  });
  const logged = (await readFile(calls, 'utf8')).split('\n').filter(Boolean);
  return { status: result.status, stderr: result.stderr.toString(), calls: logged };
}

beforeEach(async () => {
  await mkdir(bin, { recursive: true });
  await writeFile(calls, '');
  await Promise.all(
    Object.entries(stubs).map(async ([name, content]) => {
      await writeFile(path.join(bin, name), content);
      await chmod(path.join(bin, name), 0o755);
    })
  );
});

afterAll(async () => {
  await rm(folder, { recursive: true, force: true });
});

describe('kiosk-soloist-update', () => {
  it('limits the download and tries the build as the kiosk user', async () => {
    await packArchive(content => writeFile(path.join(content, 'soloist'), '#!/bin/sh\n'));
    const { status, calls: made } = await run();
    expect(status).toBe(0);
    expect(made[0]).toMatch(/^curl .*--max-filesize \S+ /);
    expect(made[1]).toMatch(/^runuser -u kiosk -- \S+\/soloist --version$/);
  });

  it('runs nothing from an archive whose soloist is not a plain file', async () => {
    await packArchive(async content => {
      await writeFile(path.join(content, 'elsewhere'), '#!/bin/sh\n');
      await symlink('elsewhere', path.join(content, 'soloist'));
    });
    const { status, stderr, calls: made } = await run();
    expect(status).toBe(1);
    expect(stderr).toContain('holds no soloist program');
    expect(made.filter(call => call.startsWith('runuser'))).toEqual([]);
  });
});
