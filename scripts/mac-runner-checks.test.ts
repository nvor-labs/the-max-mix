// @vitest-environment node
// Runs the idle check of scripts/mac-runner/checks-machine.sh, in a folder of its own in place of the machine's /run,
// with stand-ins for Docker and systemd.
// cspell:ignore mmin
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeEach, expect, it } from 'vitest';

const folder = mkdtempSync(path.join(tmpdir(), 'mac-runner-checks-'));
const calls = path.join(folder, 'calls');
const used = path.join(folder, 'root/run/checks-used');

function stub(name: string, script: string) {
  const file = path.join(folder, 'bin', name);
  writeFileSync(file, `#!/usr/bin/env bash\n${script}\n`);
  chmodSync(file, 0o755);
}

function idle() {
  const script = path.join(import.meta.dirname, 'mac-runner/checks-machine.sh');
  const { status } = spawnSync('/bin/bash', [script, 'idle'], {
    env: {
      PATH: `${path.join(folder, 'bin')}:${process.env['PATH'] ?? ''}`,
      MAC_RUNNER_ROOT: path.join(folder, 'root'),
      CALLS: calls
    }
  });
  expect(status).toBe(0);
  return existsSync(calls) ? readFileSync(calls, 'utf8').trim() : '';
}

function lastJob(minutes: number) {
  writeFileSync(used, '');
  const at = new Date(Date.now() - minutes * 60_000);
  utimesSync(used, at, at);
}

beforeEach(() => {
  rmSync(calls, { force: true });
  rmSync(used, { force: true });
  mkdirSync(path.join(folder, 'bin'), { recursive: true });
  mkdirSync(path.join(folder, 'root/run'), { recursive: true });
  stub('docker', '');
  stub('logger', '');
  stub('systemctl', 'echo "systemctl $*" >> "$CALLS"');
});

afterAll(() => {
  rmSync(folder, { recursive: true, force: true });
});

it('restarts the machine a quarter of an hour after its last job', () => {
  lastJob(5);
  expect(idle()).toBe('');
  lastJob(16);
  expect(idle()).toBe('systemctl reboot');
});

it('leaves a machine alone that has run nothing since it started', () => {
  expect(idle()).toBe('');
});

it('counts from now for as long as a job is under way', () => {
  lastJob(60);
  stub('docker', 'echo 0123456789ab');
  expect(idle()).toBe('');
  stub('docker', '');
  expect(idle()).toBe('');
});
