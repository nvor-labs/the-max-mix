// @vitest-environment node
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cmdlineWithMachineId, didWriteMachineId } from './machine-id.ts';

const ID = '0123456789abcdef0123456789abcdef';
const OTHER = 'fedcba9876543210fedcba9876543210';
const LINE = 'root=PARTLABEL=root-b console=tty3 rootwait ro quiet video=HDMI-A-1:1280x800@60';

describe('cmdlineWithMachineId', () => {
  it('adds the ID after the rest of the line, and replaces another', () => {
    expect(cmdlineWithMachineId(LINE, ID)).toBe(`${LINE} systemd.machine_id=${ID}`);
    expect(cmdlineWithMachineId(`systemd.machine_id=${OTHER} ${LINE}\n`, ID)).toBe(`${LINE} systemd.machine_id=${ID}`);
  });
});

describe('didWriteMachineId', () => {
  let folder = '';
  let cmdline = '';
  let kept = '';
  beforeEach(async () => {
    folder = await mkdtemp(path.join(tmpdir(), 'machine-id-'));
    cmdline = path.join(folder, 'cmdline.txt');
    kept = path.join(folder, 'machine-id');
    await writeFile(cmdline, `${LINE}\n`);
  });
  afterEach(() => rm(folder, { recursive: true, force: true }));

  it('writes the ID the Pi keeps, once', async () => {
    await writeFile(kept, `${ID}\n`);
    await expect(didWriteMachineId(cmdline, kept)).resolves.toBe(true);
    await expect(readFile(cmdline, 'utf8')).resolves.toBe(`${LINE} systemd.machine_id=${ID}\n`);
    await expect(didWriteMachineId(cmdline, kept)).resolves.toBe(false);
  });

  it('leaves the line as it is without a kept ID, or with one that systemd would refuse', async () => {
    await expect(didWriteMachineId(cmdline, kept)).resolves.toBe(false);
    for (const odd of ['', 'uninitialized\n', '0'.repeat(32), `${ID} init=/bin/sh`]) {
      // eslint-disable-next-line no-await-in-loop -- each is written over the last.
      await writeFile(kept, odd);
      // eslint-disable-next-line no-await-in-loop
      await expect(didWriteMachineId(cmdline, kept)).resolves.toBe(false);
    }
    await expect(readFile(cmdline, 'utf8')).resolves.toBe(`${LINE}\n`);
  });

  it('fails when the command line cannot be read, rather than writing one with nothing else in it', async () => {
    await writeFile(kept, `${ID}\n`);
    await rm(cmdline);
    await expect(didWriteMachineId(cmdline, kept)).rejects.toThrow('ENOENT');
  });
});
