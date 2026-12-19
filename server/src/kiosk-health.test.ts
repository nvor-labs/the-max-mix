// @vitest-environment node
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const IMAGE = new URL('../../image/', import.meta.url).pathname;
const SYSTEMD = path.join(IMAGE, 'rootfs/etc/systemd/system');
const FALLBACK = '/usr/local/lib/the-max-mix/health-fallback';

const unit = (name: string) => readFileSync(path.join(SYSTEMD, name), 'utf8');
const TRYBOOT = '/proc/device-tree/chosen/bootloader/tryboot';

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

  it('also runs when a boot drops to the emergency shell, which goes on whatever it does', () => {
    expect(unit('emergency.service.d/kiosk-trial-reboot.conf')).toMatch(
      new RegExp(`^\\[Service\\]\\nExecStartPre=-${FALLBACK}$`, 'm')
    );
  });

  /**
   * Runs the whole script with the tryboot flag holding `flag` and a systemctl that logs its arguments and fails its
   * first `failures` calls: the exit code and each call's arguments.
   */
  async function runFallback(flag: number[], failures = 0): Promise<{ code: number; calls: string[] }> {
    const systemctl = path.join(folder, 'systemctl');
    const calls = path.join(folder, 'calls');
    await writeFile(calls, '');
    await writeFile(systemctl, `#!/bin/sh\necho "$*" >> ${calls}\n[ "$(wc -l < ${calls})" -gt ${failures} ]\n`);
    await chmod(systemctl, 0o755);
    const flagFile = await tryboot(flag);
    const script = readFileSync(path.join(IMAGE, 'rootfs', FALLBACK), 'utf8')
      .replaceAll('/usr/bin/systemctl', () => systemctl)
      .replaceAll(TRYBOOT, () => flagFile);
    let code = 0;
    try {
      execFileSync('/bin/sh', ['-c', script], { stdio: 'pipe' });
    } catch (error) {
      code = (error as { status: number }).status;
    }
    return { code, calls: (await readFile(calls, 'utf8')).split('\n').filter(Boolean) };
  }

  it('reboots a trial boot into the previous slot', async () => {
    expect(await runFallback([0, 0, 0, 1])).toEqual({ code: 0, calls: ['reboot --no-block'] });
  });

  it('forces the reboot when an ordinary one cannot be started', async () => {
    expect(await runFallback([0, 0, 0, 1], 2)).toEqual({
      code: 0,
      calls: ['reboot --no-block', 'reboot --force --no-block', 'reboot --force --force']
    });
  });

  it('leaves an ordinary boot as it is', async () => {
    expect(await runFallback([0, 0, 0, 0])).toEqual({ code: 0, calls: [] });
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
