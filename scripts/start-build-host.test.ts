// @vitest-environment node
// Runs scripts/ci/start-build-host.sh with stand-ins for Oracle's command line, which gives one state after another, and
// for sleep.
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';

const folder = mkdtempSync(path.join(tmpdir(), 'start-build-host-'));
const states = path.join(folder, 'states');
const calls = path.join(folder, 'calls');

function stub(name: string, script: string) {
  writeFileSync(path.join(folder, name), `#!/usr/bin/env bash\n${script}\n`);
  chmodSync(path.join(folder, name), 0o755);
}
stub('sleep', '');
// The last state stays.
stub(
  'oci',
  `echo "$*" >> "$CALLS"
[[ $3 == get ]] || { echo STARTING; exit 0; }
state=$(head -n 1 "$STATES")
if (($(wc -l < "$STATES") > 1)); then rest=$(tail -n +2 "$STATES"); echo "$rest" > "$STATES"; fi
[[ $state != none ]] || exit 1
echo "$state"`
);

/** Runs the script for a host that is in these states, one at each look, and says how often it was started. */
function run(...seen: string[]) {
  writeFileSync(states, `${seen.join('\n')}\n`);
  writeFileSync(calls, '');
  const { status } = spawnSync('/bin/bash', [path.join(import.meta.dirname, 'ci/start-build-host.sh'), 'the-host'], {
    encoding: 'utf8',
    env: { PATH: `${folder}:${process.env['PATH'] ?? ''}`, STATES: states, CALLS: calls }
  });
  const starts = readFileSync(calls, 'utf8')
    .split('\n')
    .filter(call => call.startsWith('compute instance action --instance-id the-host --action START'));
  return { status, starts: starts.length };
}

afterAll(() => rm(folder, { recursive: true, force: true }));

describe('start-build-host', () => {
  it('starts a host that is off', () => {
    expect(run('STOPPED')).toEqual({ status: 0, starts: 1 });
  });

  it('waits for a host that is stopping, and for an answer that does not come, and then starts it', () => {
    expect(run('STOPPING', 'none', 'STOPPED')).toEqual({ status: 0, starts: 1 });
  });

  it('leaves a host that stays on alone, and starts one that stops in the meantime', () => {
    expect(run('RUNNING')).toEqual({ status: 0, starts: 0 });
    expect(run('RUNNING', 'RUNNING', 'STOPPING', 'STOPPED')).toEqual({ status: 0, starts: 1 });
  });

  it('fails when it never gets to start it', () => {
    expect(run('none')).toEqual({ status: 1, starts: 0 });
  });
});
