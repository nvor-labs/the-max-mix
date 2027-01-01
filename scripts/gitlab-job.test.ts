// @vitest-environment node
// Runs scripts/mac-runner/gitlab-job.sh as GitLab Runner does, for jobs that run side by side: in a folder of its own
// in place of the machine's /run and /var, and with stand-ins for what needs root or systemd.
import { spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const folder = mkdtempSync(path.join(tmpdir(), 'gitlab-job-'));
const opt = path.join(folder, 'opt');
const bin = path.join(folder, 'bin');
const root = path.join(folder, 'root');
const builds = path.join(root, 'var/lib/mac-runner/builds');
const killed = path.join(folder, 'killed');

const SIGNED = 'a'.repeat(40);
const UNSIGNED = 'b'.repeat(40);
const BUILD_FAILURE = 7;
const SYSTEM_FAILURE = 8;

function stub(name: string, script: string) {
  writeFileSync(path.join(bin, name), `#!/usr/bin/env bash\n${script}\n`);
  chmodSync(path.join(bin, name), 0o755);
}

interface Job {
  id: number;
  commit: string;
  checkout?: string;
}

/** Runs one of the script's commands for a job, as GitLab Runner would. */
function gitlabJob(job: Job, ...args: string[]) {
  const response = path.join(folder, `job-${job.id}.json`);
  writeFileSync(response, JSON.stringify({ id: job.id, git_info: { sha: job.commit } }));
  const { status, stdout } = spawnSync('/bin/bash', [path.join(opt, 'gitlab-job.sh'), ...args], {
    encoding: 'utf8',
    env: {
      PATH: `${bin}:${process.env['PATH'] ?? ''}`,
      MAC_RUNNER_ROOT: root,
      JOB_RESPONSE_FILE: response,
      BUILD_FAILURE_EXIT_CODE: String(BUILD_FAILURE),
      SYSTEM_FAILURE_EXIT_CODE: String(SYSTEM_FAILURE),
      KILLED: killed,
      ...(job.checkout !== undefined && { CUSTOM_ENV_CI_PROJECT_DIR: job.checkout })
    }
  });
  return { status, stdout: stdout.trim() };
}

/** Runs a job's script, which says hello. */
function runScript(job: Job) {
  const script = path.join(folder, 'script.sh');
  writeFileSync(script, 'echo hello\n');
  return gitlabJob(job, 'run', script, 'step_script');
}

/** A checkout with a file in it, where GitLab Runner puts the one of the job in that slot. */
function checkout(slot: number): string {
  const at = path.join(builds, 'token', String(slot), 'nvor-labs/the-max-mix');
  mkdirSync(at, { recursive: true });
  writeFileSync(path.join(at, 'file'), '');
  return at;
}

beforeAll(() => {
  mkdirSync(opt);
  mkdirSync(bin);
  copyFileSync(path.join(import.meta.dirname, 'mac-runner/gitlab-job.sh'), path.join(opt, 'gitlab-job.sh'));
  writeFileSync(path.join(opt, 'allowed_signers'), '');
  // Lets in the one commit.
  writeFileSync(path.join(opt, 'check-signature.sh'), `#!/usr/bin/env bash\n[[ $3 == ${SIGNED} ]]\n`);
  chmodSync(path.join(opt, 'check-signature.sh'), 0o755);
  // install -d with an owner, which only root may set: the folders alone.
  stub('install', 'for folder; do [[ $folder != /* ]] || mkdir -p "$folder"; done');
  // systemd-run and sudo run what follows their options.
  stub('systemd-run', 'while [[ $1 == --* ]]; do shift; done; exec "$@"');
  stub('sudo', 'while [[ $1 == --* ]]; do shift; done; exec "$@"');
  stub('systemctl', 'echo "$*" >> "$KILLED"');
});

afterAll(() => rm(folder, { recursive: true, force: true }));

describe('gitlab-job', () => {
  it('runs the scripts of a job whose commit is let in, until its cleanup', () => {
    const job = { id: 1, commit: SIGNED };
    expect(gitlabJob(job, 'prepare', 'repository').status).toBe(0);
    expect(runScript(job)).toEqual({ status: 0, stdout: 'hello' });
    expect(gitlabJob(job, 'cleanup').status).toBe(0);
    expect(runScript(job).status).toBe(SYSTEM_FAILURE);
  });

  it('refuses a job whose commit is not let in, and runs none of its scripts', () => {
    const job = { id: 2, commit: UNSIGNED };
    expect(gitlabJob(job, 'prepare', 'repository').status).toBe(BUILD_FAILURE);
    expect(runScript(job).status).toBe(SYSTEM_FAILURE);
  });

  it("does not run a job on another job's approval, nor on its own for another commit", () => {
    const approved = { id: 3, commit: SIGNED };
    gitlabJob(approved, 'prepare', 'repository');
    expect(runScript({ id: 4, commit: SIGNED }).status).toBe(SYSTEM_FAILURE);
    expect(runScript({ id: 3, commit: UNSIGNED }).status).toBe(SYSTEM_FAILURE);
    gitlabJob(approved, 'cleanup');
  });

  it('leaves a job that runs beside it alone when it cleans up: its approval, its checkout and its processes', () => {
    const first = { id: 5, commit: SIGNED, checkout: checkout(0) };
    const second = { id: 6, commit: SIGNED, checkout: checkout(1) };
    gitlabJob(first, 'prepare', 'repository');
    gitlabJob(second, 'prepare', 'repository');

    expect(gitlabJob(first, 'cleanup').status).toBe(0);

    expect(existsSync(path.join(first.checkout, 'file'))).toBe(false);
    expect(existsSync(path.join(second.checkout, 'file'))).toBe(true);
    expect(runScript(second)).toEqual({ status: 0, stdout: 'hello' });
    expect(readFileSync(killed, 'utf8').trim().split('\n').at(-1)).toBe('kill --signal=KILL mac-runner-job-5-*.scope');
    gitlabJob(second, 'cleanup');
  });

  it('empties no folder outside the builds folder, whatever the job calls its checkout', () => {
    const outside = path.join(folder, 'outside');
    mkdirSync(outside);
    writeFileSync(path.join(outside, 'file'), '');
    const other = { id: 7, commit: SIGNED };
    gitlabJob(other, 'prepare', 'repository');
    const job = { id: 8, commit: SIGNED, checkout: outside };
    gitlabJob(job, 'prepare', 'repository');

    expect(gitlabJob(job, 'cleanup').status).toBe(0);

    expect(existsSync(path.join(outside, 'file'))).toBe(true);
    gitlabJob(other, 'cleanup');
  });

  it('empties the whole builds folder once no job is under way', () => {
    const left = checkout(2);
    const job = { id: 9, commit: SIGNED };
    gitlabJob(job, 'prepare', 'repository');

    expect(gitlabJob(job, 'cleanup').status).toBe(0);

    expect(existsSync(left)).toBe(false);
  });
});
