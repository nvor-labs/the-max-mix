// @vitest-environment node
// Runs scripts/ci/check-release-tag.sh on a repository made here, which stands in for GitHub's.
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const folder = mkdtempSync(path.join(tmpdir(), 'check-release-tag-'));
const script = path.join(import.meta.dirname, 'ci/check-release-tag.sh');
const env = { PATH: process.env['PATH'], HOME: folder, GIT_CONFIG_NOSYSTEM: '1', REPOSITORY: folder };

const git = (...args: string[]) =>
  // eslint-disable-next-line sonarjs/no-os-command-from-path -- the test's own git, in a folder of its own
  execFileSync('git', ['-c', 'user.name=Someone', '-c', 'user.email=someone@example.com', ...args], {
    cwd: folder,
    encoding: 'utf8',
    env
  }).trim();

function commit() {
  git('commit', '--quiet', '--allow-empty', '--message=A change');
  return git('rev-parse', 'HEAD');
}

function check(tag: string, sha: string) {
  const { status, stderr } = spawnSync('/bin/bash', [script, tag, sha], { encoding: 'utf8', env });
  return { status, stderr };
}

const commits = { first: '', second: '', branch: '' };

beforeAll(() => {
  git('init', '--quiet', '--initial-branch=main');
  commits.first = commit();
  git('tag', '--annotate', '--message=release', 'v1.2.3-beta');
  commits.second = commit();
  git('tag', 'v1.3.0-beta.2');
  git('switch', '--quiet', '--create', 'branch');
  commits.branch = commit();
  git('tag', 'v1.4.0-beta');
  git('switch', '--quiet', 'main');
});

afterAll(() => rm(folder, { recursive: true, force: true }));

describe('check-release-tag', () => {
  it.each([
    ['a signed tag, which is an object of its own', 'v1.2.3-beta', 'first'],
    ['a plain tag', 'v1.3.0-beta.2', 'second']
  ] as const)('takes %s on main', (_what, tag, on) => {
    expect(check(tag, commits[on]).status).toBe(0);
  });

  it.each([
    ['is not on GitHub, as one that was made in GitLab', 'v1.5.0-beta', 'second', 'not on GitHub'],
    ['is on another commit on GitHub', 'v1.2.3-beta', 'second', 'not on GitHub'],
    ['is not on main', 'v1.4.0-beta', 'branch', 'not on main'],
    ['is no beta', 'v1.2.3', 'first', 'looks like']
  ] as const)('refuses a tag that %s', (_what, tag, on, message) => {
    const { status, stderr } = check(tag, commits[on]);
    expect(status).not.toBe(0);
    expect(stderr).toContain(message);
  });
});
