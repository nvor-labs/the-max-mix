// @vitest-environment node
// Runs the parts of scripts/mac-runner/machine.sh that differ for the runner at Oracle: the stop of an idle instance and
// the firewall. In a folder of its own in place of the machine's /run and /etc, with stand-ins for what needs root.
// cspell:ignore softstop mmin ocid nftables
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync
} from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';

const folder = mkdtempSync(path.join(tmpdir(), 'mac-runner-oracle-'));
const calls = path.join(folder, 'calls');
const used = path.join(folder, 'root/run/mac-runner/used');
const approved = path.join(folder, 'root/run/mac-runner/approved');

const two = (value: number) => String(value).padStart(2, '0');

function write(file: string, text: string) {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, text);
}

/** A program that notes how it was called, and then does `script`. */
function stub(name: string, script = '', at = 'bin') {
  const file = path.join(folder, at, name);
  write(file, `#!/usr/bin/env bash\necho "${name} $*" >> "$CALLS"\n${script}\n`);
  chmodSync(file, 0o755);
}

/** A time some minutes ago, in the machine's own clock, as `uptime -s` writes it. */
function minutesAgo(minutes: number): string {
  const at = new Date(Date.now() - minutes * 60_000);
  const day = `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())}`;
  return `${day} ${two(at.getHours())}:${two(at.getMinutes())}:${two(at.getSeconds())}`;
}

/** The instance started this long ago, and Oracle takes its stop or not. */
function instance(startedMinutesAgo: number, { takesStop = true } = {}) {
  stub('uptime', `echo '${minutesAgo(startedMinutesAgo)}'`);
  // machine.sh's own power(), which calls Oracle, needs the instance's metadata first.
  stub('curl', takesStop ? 'echo ocid1.instance.test' : 'exit 22');
}

function lastJob(minutes: number) {
  write(used, '');
  const at = new Date(Date.now() - minutes * 60_000);
  utimesSync(used, at, at);
}

function machine(...args: string[]) {
  const script = path.join(folder, 'machine.sh');
  const { status } = spawnSync('/bin/bash', [script, ...args], {
    encoding: 'utf8',
    env: {
      PATH: `${path.join(folder, 'bin')}:${process.env['PATH'] ?? ''}`,
      MAC_RUNNER_ROOT: path.join(folder, 'root'),
      CALLS: calls
    }
  });
  return status;
}

const called = () => (existsSync(calls) ? readFileSync(calls, 'utf8').trim().split('\n') : []);
const services = () => called().filter(call => call.startsWith('systemctl '));
const stops = () => called().filter(call => call.startsWith('oci '));

beforeEach(() => {
  for (const left of readdirSync(folder)) rmSync(path.join(folder, left), { recursive: true });
  copyFileSync(path.join(import.meta.dirname, 'mac-runner/machine.sh'), path.join(folder, 'machine.sh'));
  stub('systemctl');
  stub('logger');
  stub('oci', '', 'root/opt/oci-cli/bin');
  instance(60);
});

afterAll(() => rm(folder, { recursive: true, force: true }));

describe('machine.sh idle oracle', () => {
  it("stops the instance through Oracle's API a quarter of an hour after its last job, and never restarts it", () => {
    lastJob(16);
    expect(machine('idle', 'oracle')).toBe(0);
    expect(stops()).toEqual([
      'oci --auth instance_principal compute instance action --instance-id ocid1.instance.test --action SOFTSTOP'
    ]);
    expect(services()).toEqual(['systemctl stop gitlab-runner']);
  });

  it('leaves it on after a job that just ended, and while one is under way', () => {
    lastJob(5);
    expect(machine('idle', 'oracle')).toBe(0);
    lastJob(60);
    write(path.join(approved, '1'), 'commit');
    expect(machine('idle', 'oracle')).toBe(0);
    expect([...stops(), ...services()]).toEqual([]);
  });

  it('counts from the start of an instance that no job came to', () => {
    instance(5);
    expect(machine('idle', 'oracle')).toBe(0);
    expect(stops()).toEqual([]);
    rmSync(used);
    instance(16);
    expect(machine('idle', 'oracle')).toBe(0);
    expect(stops()).toHaveLength(1);
  });

  it('takes jobs again when Oracle does not take the stop', () => {
    instance(60, { takesStop: false });
    lastJob(16);
    expect(machine('idle', 'oracle')).not.toBe(0);
    expect(services()).toEqual(['systemctl stop gitlab-runner', 'systemctl start gitlab-runner']);
  });
});

describe('machine.sh update oracle', () => {
  it("puts the firewall beside Oracle's own rules, and has the timer stop the instance", () => {
    for (const name of ['apt-get', 'apt-cache', 'cosign', 'gh']) stub(name);
    stub('pip', '', 'root/opt/oci-cli/bin');
    const etc = path.join(folder, 'root/etc');
    mkdirSync(path.join(etc, 'systemd/system'), { recursive: true });

    expect(machine('update', 'oracle')).toBe(0);

    const rules = readFileSync(path.join(etc, 'mac-runner.nft'), 'utf8');
    expect(rules).toMatch(/^table inet runner\ndelete table inet runner\ntable inet runner \{/);
    expect(rules).not.toContain('flush');
    expect(rules).not.toContain('169.254');
    expect(rules).toContain('reject');
    // The service that removes everyone's rules when it stops.
    expect(services().join('\n')).not.toMatch(/ nftables/);
    const timer = readFileSync(path.join(etc, 'systemd/system/mac-runner-idle.service'), 'utf8');
    expect(timer).toContain('machine.sh idle oracle\n');
  });
});

describe('machine.sh idle gitlab', () => {
  it('restarts the machine on the Mac, and leaves one alone that has run nothing', () => {
    expect(machine('idle', 'gitlab')).toBe(0);
    expect(services()).toEqual([]);
    lastJob(16);
    expect(machine('idle', 'gitlab')).toBe(0);
    expect(services()).toEqual(['systemctl stop gitlab-runner', 'systemctl reboot']);
    expect(stops()).toEqual([]);
  });
});
