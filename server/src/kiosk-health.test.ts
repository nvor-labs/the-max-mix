// @vitest-environment node
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const IMAGE = new URL('../../image/', import.meta.url).pathname;
const SYSTEMD = path.join(IMAGE, 'rootfs/etc/systemd/system');
const FALLBACK = '/usr/local/lib/the-max-mix/health-fallback';

const unit = (name: string) => readFileSync(path.join(SYSTEMD, name), 'utf8');

/** Runs the fallback script's is_trial_boot on `file`, as the shell the unit starts it with. */
function isTrialBoot(file: string): boolean {
  const script = readFileSync(path.join(IMAGE, 'rootfs', FALLBACK), 'utf8');
  const at = script.indexOf('is_trial_boot() {');
  const end = script.indexOf('\n}\n', at);
  try {
    execFileSync('/bin/sh', ['-c', `${script.slice(at, end + 2)}\nis_trial_boot "$1"`, 'is_trial_boot', file]);
    return true;
  } catch {
    return false;
  }
}

describe('kiosk-health-fallback', () => {
  let folder = '';
  let files = 0;

  beforeEach(async () => {
    folder = await mkdtemp(path.join(tmpdir(), 'tryboot-'));
  });

  afterEach(async () => {
    await rm(folder, { recursive: true, force: true });
  });

  /** A chosen/bootloader/tryboot file holding `bytes`. */
  async function tryboot(bytes: number[]): Promise<string> {
    files += 1;
    const file = path.join(folder, `tryboot-${files}`);
    await writeFile(file, new Uint8Array(bytes));
    return file;
  }

  it('runs whenever kiosk-health fails or hangs', () => {
    const health = unit('kiosk-health.service');
    expect(health).toMatch(/^OnFailure=kiosk-health-fallback\.service$/m);
    expect(health).toMatch(/^RuntimeMaxSec=\S+$/m);
    const fallback = unit('kiosk-health-fallback.service');
    expect(fallback).toContain(`ExecStart=${FALLBACK}\n`);
    expect(fallback).not.toMatch(/^\[Install\]/m);
  });

  it('reads the firmware tryboot flag as a big-endian device-tree number', async () => {
    expect(isTrialBoot(await tryboot([0, 0, 0, 1]))).toBe(true);
  });

  it('never takes an ordinary boot for a trial boot', async () => {
    expect(isTrialBoot(await tryboot([0, 0, 0, 0]))).toBe(false);
    expect(isTrialBoot(await tryboot([1, 0, 0, 0]))).toBe(false);
    expect(isTrialBoot(await tryboot([0, 0, 1]))).toBe(false);
    expect(isTrialBoot(path.join(folder, 'missing'))).toBe(false);
  });
});
