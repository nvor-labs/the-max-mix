// @vitest-environment node
import { lstat, mkdtemp, readFile, readlink, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { writeAtomic } from './atomic-file.ts';

const folders: string[] = [];

async function folder(): Promise<string> {
  const made = await mkdtemp(path.join(tmpdir(), 'atomic-file-'));
  folders.push(made);
  return made;
}

afterEach(async () => {
  await Promise.all(folders.splice(0).map(made => rm(made, { recursive: true, force: true })));
});

describe('writeAtomic', () => {
  it('replaces the file with the mode asked for, leaving nothing beside it', async () => {
    const file = path.join(await folder(), 'state.json');
    await writeFile(file, 'old', { mode: 0o644 });
    await writeAtomic(file, 'new', { mode: 0o600 });
    expect(await readFile(file, 'utf8')).toBe('new');
    expect((await stat(file)).mode & 0o777).toBe(0o600);
    await expect(stat(`${file}.tmp`)).rejects.toThrow('ENOENT');
  });

  it('starts afresh over a temporary file left behind, keeping the mode asked for', async () => {
    const file = path.join(await folder(), 'state.json');
    await writeFile(`${file}.tmp`, 'half of a longer file', { mode: 0o644 });
    await writeAtomic(file, 'whole', { mode: 0o600 });
    expect(await readFile(file, 'utf8')).toBe('whole');
    expect((await stat(file)).mode & 0o777).toBe(0o600);
  });

  it('never writes through a link left where the temporary file goes', async () => {
    const made = await folder();
    const file = path.join(made, 'timezone');
    const elsewhere = path.join(made, 'elsewhere');
    await writeFile(elsewhere, 'untouched');
    await symlink(elsewhere, `${file}.tmp`);
    await writeAtomic(file, 'Europe/Oslo\n', { mode: 0o644 });
    expect(await readFile(elsewhere, 'utf8')).toBe('untouched');
    expect(await readFile(file, 'utf8')).toBe('Europe/Oslo\n');
    expect((await lstat(file)).isSymbolicLink()).toBe(false);
    await expect(readlink(`${file}.tmp`)).rejects.toThrow('ENOENT');
  });

  it('rejects when the folder is missing', async () => {
    const file = path.join(await folder(), 'missing', 'state.json');
    await expect(writeAtomic(file, 'x', { mode: 0o600 })).rejects.toThrow('ENOENT');
  });
});
