// @vitest-environment node
// Runs image/rootfs/usr/local/bin/kiosk-display with a stand-in for wlr-randr and a backlight folder of the test's own.
import { spawnSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { chmod, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';

const SCRIPT = path.join(import.meta.dirname, '../image/rootfs/usr/local/bin/kiosk-display');

const folder = mkdtempSync(path.join(tmpdir(), 'kiosk-display-'));
const bin = path.join(folder, 'bin');
const backlights = path.join(folder, 'backlight');
const power = path.join(backlights, '11-0045', 'bl_power');
/** What wlr-randr was asked to do, a command on each line. */
const log = path.join(folder, 'ran');

/** Runs kiosk-display, and gives its exit status. */
function run(command: string, env: Record<string, string> = {}): number | null {
  return spawnSync('/bin/bash', [SCRIPT, command], {
    env: { PATH: `${bin}:/usr/bin:/bin`, KIOSK_BACKLIGHTS: backlights, ...env }
  }).status;
}

/** Has wlr-randr list one screen, DSI-2, and fail whatever else it is asked when `isFailing`. */
async function wlrRandr({ isFailing = false } = {}): Promise<void> {
  const list = String.raw`printf 'DSI-2 "a panel"\n  Enabled: yes\n'`;
  const file = path.join(bin, 'wlr-randr');
  await writeFile(
    file,
    `#!/bin/sh\n[ $# = 0 ] && { ${list}; exit; }\necho "$*" >> '${log}'\nexit ${isFailing ? 1 : 0}\n`
  );
  await chmod(file, 0o755);
}

const ran = async () => (await readFile(log, 'utf8')).split('\n').filter(Boolean);

beforeEach(async () => {
  await Promise.all([bin, backlights].map(name => rm(name, { recursive: true, force: true })));
  await mkdir(bin, { recursive: true });
  await mkdir(path.dirname(power), { recursive: true });
  await writeFile(power, '0\n');
  await writeFile(log, '');
  await wlrRandr();
});

afterAll(() => rm(folder, { recursive: true, force: true }));

describe('kiosk-display', () => {
  it("turns only the panel's light off, and leaves labwc its output", async () => {
    expect(run('off')).toBe(0);
    expect(await readFile(power, 'utf8')).toBe('4\n');
    expect(await ran()).toEqual([]);
  });

  it('turns the light on again, with the screen turned and scaled as the kiosk has it', async () => {
    run('off');
    expect(run('on', { KIOSK_SCREEN_ROTATION: '90', KIOSK_SCREEN_SCALE: '1.5' })).toBe(0);
    expect(await readFile(power, 'utf8')).toBe('0\n');
    expect(await ran()).toEqual(['--output DSI-2 --on --transform 90 --scale 1.5']);
  });

  it('turns the light on even when labwc refuses the rest', async () => {
    await wlrRandr({ isFailing: true });
    run('off');
    expect(run('on')).toBe(1);
    expect(await readFile(power, 'utf8')).toBe('0\n');
  });

  it('does nothing to a screen with no backlight', async () => {
    await rm(backlights, { recursive: true });
    expect(run('off')).toBe(0);
    expect(await ran()).toEqual([]);
  });
});
