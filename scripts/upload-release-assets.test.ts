// @vitest-environment node
// Runs scripts/upload-release-assets.sh with stand-ins for gh and timeout, which log what they were asked and fail as
// often as each test says.
import { spawnSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { chmod, mkdir, readFile, rm, truncate, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';

const SCRIPT = path.join(import.meta.dirname, 'upload-release-assets.sh');

const folder = mkdtempSync(path.join(tmpdir(), 'upload-release-assets-'));
const bin = path.join(folder, 'bin');
/** The exit codes a file's next uploads end with, a line each; an upload with none left succeeds. */
const results = path.join(folder, 'results');
const log = path.join(folder, 'ran');

const STUBS = {
  gh: [
    '#!/bin/sh',
    'echo "gh $*" >> "$STUB_LOG"',
    'next="$STUB_RESULTS/$(basename "$4")"',
    '[ -s "$next" ] || exit 0',
    'status=$(head -n 1 "$next")',
    'sed 1d "$next" > "$next.left" && mv "$next.left" "$next"',
    'exit "$status"',
    ''
  ].join('\n'),
  // Only logs the limit: a test has gh end with 124, as the real one does when the time is up.
  timeout: '#!/bin/sh\necho "timeout $2" >> "$STUB_LOG"\nshift 2\nexec "$@"\n'
};

/** Uploads files of these names, whose first uploads end with these exit codes. `mib` is each file's size, and `slow`
 *  what the environment says slow is, if anything. */
async function upload(files: Record<string, number[]>, { mib = 0, slow }: { mib?: number; slow?: string } = {}) {
  const paths = await Promise.all(
    Object.entries(files).map(async ([name, codes]) => {
      await writeFile(path.join(results, name), codes.map(code => `${code}\n`).join(''));
      const file = path.join(folder, name);
      await writeFile(file, 'content');
      // No bytes on the disk for it: the script only reads the size.
      await truncate(file, Math.max(mib * 1_048_576, 7));
      return file;
    })
  );
  const { status, stdout } = spawnSync('/bin/bash', [SCRIPT, 'v1.2.3', ...paths], {
    encoding: 'utf8',
    env: {
      ...process.env,
      PATH: `${bin}:${process.env['PATH'] ?? ''}`,
      STUB_LOG: log,
      STUB_RESULTS: results,
      ...(slow !== undefined && { MIN_MIB_PER_SECOND: slow })
    }
  });
  return { status, stdout, ran: (await readFile(log, 'utf8')).split('\n').filter(Boolean) };
}

const command = (name: string) => `gh release upload v1.2.3 ${path.join(folder, name)} --clobber`;

beforeEach(async () => {
  await rm(log, { force: true });
  await mkdir(bin, { recursive: true });
  await mkdir(results, { recursive: true });
  await Promise.all(
    Object.entries(STUBS).map(async ([name, content]) => {
      await writeFile(path.join(bin, name), content);
      await chmod(path.join(bin, name), 0o755);
    })
  );
});

afterAll(async () => {
  await rm(folder, { recursive: true, force: true });
});

describe('upload-release-assets.sh', () => {
  it('uploads each file once when all goes well', async () => {
    const { status, stdout, ran } = await upload({ 'a.raucb': [], 'a.app.json': [] });
    expect(status).toBe(0);
    // Side by side, so in either order.
    const uploads = ran.filter(line => line.startsWith('gh '));
    expect(uploads).toHaveLength(2);
    expect(new Set(uploads)).toEqual(new Set([command('a.raucb'), command('a.app.json')]));
    expect(stdout).toContain('Uploaded a.raucb: ');
  });

  it('sends a stalled file again, and gives the last attempt as long as it needs', async () => {
    const { status, stdout, ran } = await upload({ 'a.raucb': [124, 124] });
    expect(status).toBe(0);
    const again = ['timeout 60', command('a.raucb')];
    expect(ran).toEqual([...again, ...again, command('a.raucb')]);
    expect(stdout).toContain('::warning::a.raucb was not up after 60s (attempt 1 of 3)');
    expect(stdout).toMatch(/Uploaded a\.raucb: .*, attempt 3/);
  });

  it('gives a large file longer, by what slow is', async () => {
    const { ran } = await upload({ 'a.raucb': [124] }, { mib: 160 });
    expect(ran[0]).toBe('timeout 80');
  });

  it('gives it longer still on a slower line, as the environment says', async () => {
    const { ran } = await upload({ 'a.raucb': [124] }, { mib: 160, slow: '2' });
    expect(ran[0]).toBe('timeout 140');
  });

  it.each(['0', 'fast'])('uploads nothing when slow is said to be "%s"', async slow => {
    await writeFile(log, '');
    const { status, ran } = await upload({ 'a.raucb': [] }, { slow });
    expect(status).toBe(1);
    expect(ran).toEqual([]);
  });

  it('fails when a file never goes up, even if the one after it did', async () => {
    const { status, stdout } = await upload({ 'a.img.zst': [1, 1, 1], 'b.img.zst': [] });
    expect(status).toBe(1);
    expect(stdout).toContain('::error::a.img.zst could not be uploaded to v1.2.3');
    expect(stdout).toContain('Uploaded b.img.zst: ');
  });
});
