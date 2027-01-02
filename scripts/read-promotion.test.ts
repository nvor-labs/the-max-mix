// @vitest-environment node
// Runs scripts/ci/read-promotion.sh on a repository made here, and the step of GitHub's promote.yml that makes the tag
// it reads, with a stand-in for gh that keeps the tag in that repository, and one for curl.
// cspell:ignore mktag
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parse } from 'yaml';

const folder = mkdtempSync(path.join(tmpdir(), 'read-promotion-'));
const repository = path.join(folder, 'repository');
const bin = path.join(folder, 'bin');
const script = path.join(import.meta.dirname, 'ci/read-promotion.sh');
const RELEASES = 'https://github.com/nvor-labs/the-max-mix/releases';
const workflow = path.join(import.meta.dirname, '../.github/workflows/promote.yml');

const git = (...args: string[]) =>
  // eslint-disable-next-line sonarjs/no-os-command-from-path -- the test's own git, in a folder of its own
  execFileSync('git', ['-c', 'user.name=Someone', '-c', 'user.email=someone@example.com', ...args], {
    cwd: repository,
    encoding: 'utf8',
    env: { PATH: process.env['PATH'], HOME: folder, GIT_CONFIG_NOSYSTEM: '1' }
  }).trim();

/** A commit with these tags on it: plain ones, and annotated ones with their messages, as signed ones have. */
function commit({ tags = [], annotated = {} }: { tags?: string[]; annotated?: Record<string, string> }) {
  git('commit', '--quiet', '--allow-empty', '--message=A change');
  for (const tag of tags) git('tag', tag);
  for (const [tag, message] of Object.entries(annotated)) git('tag', '--annotate', `--message=${message}`, tag);
  return git('rev-parse', 'HEAD');
}

/** Reads a stable tag, with GitHub sending releases/latest to this address now. */
function read(stable: string, sha: string, latest = `${RELEASES}/tag/v2.0.0`) {
  const { status, stdout, stderr } = spawnSync('/bin/bash', [script, stable, sha], {
    encoding: 'utf8',
    env: { PATH: `${bin}:${process.env['PATH'] ?? ''}`, REPOSITORY: `file://${repository}`, LATEST: latest }
  });
  const [beta = '', before = ''] = stdout.trim().split(' ', 2);
  return { status, beta, latest: before, stderr };
}

/** Runs the step as GitHub does, for this beta. */
function promote(beta: string) {
  const { jobs } = parse(readFileSync(workflow, 'utf8')) as { jobs: { promote: { steps: { run: string }[] } } };
  return spawnSync('/bin/bash', ['-e', '-c', jobs.promote.steps[0]?.run ?? 'exit 1'], {
    encoding: 'utf8',
    env: {
      PATH: `${bin}:${process.env['PATH'] ?? ''}`,
      BETA: beta,
      GH_REPO: 'someone/the-max-mix',
      PIPELINES: 'https://example.com/pipelines',
      REPOSITORY: repository
    }
  });
}

const commits = { signed: '', plain: '', several: '', other: '', none: '', gitlab: '', named: '', pressed: '' };

beforeAll(() => {
  mkdirSync(bin);
  const gh = String.raw`#!/usr/bin/env bash
set -euo pipefail
cd "$REPOSITORY"
field() { for value in "$@"; do if [[ $value == "$name="* ]]; then printf '%s' "${'$'}{value#*=}"; fi; done; }
case "$1 $2" in
  'release view') echo bundle.txt ;;
  'release list') echo v2.9.0 ;;
  'api repos/someone/the-max-mix/commits/'*) git rev-parse --quiet --verify "refs/tags/${'$'}{2##*/}^{commit}" ;;
  'api repos/someone/the-max-mix/compare/'*) echo identical ;;
  'api repos/someone/the-max-mix/contents/'*) echo 'the same workflows' ;;
  'api repos/someone/the-max-mix/git/tags')
    printf 'object %s\ntype %s\ntag %s\ntagger Someone <someone@example.com> 0 +0000\n\n%s\n' \
      "$(name=object field "$@")" "$(name=type field "$@")" "$(name=tag field "$@")" "$(name=message field "$@")" \
      | git mktag
    ;;
  'api repos/someone/the-max-mix/git/refs') git update-ref "$(name=ref field "$@")" "$(name=sha field "$@")" ;;
  *) echo "gh was asked: $*" >&2; exit 1 ;;
esac
`;
  writeFileSync(path.join(bin, 'gh'), gh);
  writeFileSync(path.join(bin, 'curl'), '#!/usr/bin/env bash\nprintf %s "$LATEST"\n');
  for (const name of ['gh', 'curl']) {
    chmodSync(path.join(bin, name), 0o755);
  }

  mkdirSync(repository);
  git('init', '--quiet');
  git('config', 'uploadpack.allowFilter', 'true');
  commits.signed = commit({ annotated: { 'v1.2.3-beta': 'release' }, tags: ['v1.2.3', 'approve/v1.2.3-beta'] });
  commits.plain = commit({ tags: ['v1.3.0-beta', 'v1.3.0'] });
  commits.several = commit({
    tags: ['v1.3.0-beta.2', 'v1.4.0-beta.2', 'v1.4.0-beta-mine', 'v1.4.01-beta', 'v2.0.0-beta'],
    annotated: { 'v1.4.0-beta.10': 'release', 'v1.4.0': 'release' }
  });
  commits.other = commit({ tags: ['v1.5.0-beta', 'v1.5.1'] });
  commits.none = commit({ tags: ['v1.6.0'] });
  commits.gitlab = commit({ tags: ['v1.7.0-beta'] });
  commits.named = commit({
    tags: ['v1.8.0-beta.2', 'v1.8.0-beta.3', 'v1.9.0-beta'],
    annotated: { 'v1.8.0': 'A release\n\nBeta: v1.8.0-beta.2', 'v1.9.0': 'A release\n\nBeta: v1.9.0-beta.2' }
  });
  commits.pressed = commit({ tags: ['v3.0.0-beta.2', 'v3.0.0-beta.3'] });
});

afterAll(() => rm(folder, { recursive: true, force: true }));

describe('read-promotion', () => {
  it('finds the beta with a signed tag, which is an object of its own, on the commit', () => {
    expect(read('v1.2.3', commits.signed)).toMatchObject({ status: 0, beta: 'v1.2.3-beta', stderr: '' });
  });

  it('finds the beta with a plain tag on the commit, and not a later one on another', () => {
    expect(read('v1.3.0', commits.plain)).toMatchObject({ status: 0, beta: 'v1.3.0-beta' });
  });

  it('takes the beta that the stable tag names, and not a later one on the same commit', () => {
    expect(read('v1.8.0', commits.named)).toMatchObject({ status: 0, beta: 'v1.8.0-beta.2' });
  });

  it('gives the beta that Promote was run with, from the tag it made', () => {
    const { status, stdout, stderr } = promote('v3.0.0-beta.2');
    expect(stderr).toBe('');
    expect(status, stdout).toBe(0);
    expect(read('v3.0.0', commits.pressed)).toMatchObject({ status: 0, beta: 'v3.0.0-beta.2' });
  });

  it('gives the release that was the latest when Promote was run, and not the one the Pis went back to since', () => {
    expect(read('v3.0.0', commits.pressed, `${RELEASES}/tag/v2.8.0`)).toMatchObject({ status: 0, latest: 'v2.9.0' });
  });

  it.each([
    ['the latest release', `${RELEASES}/tag/v2.8.0`, 'v2.8.0'],
    ['none when there is no release yet', RELEASES, 'none']
  ])('gives %s for a tag that was pushed by hand', (_what, address, latest) => {
    expect(read('v1.3.0', commits.plain, address)).toMatchObject({ status: 0, beta: 'v1.3.0-beta', latest });
  });

  it('fails when GitHub does not say which release is the latest', () => {
    expect(read('v1.3.0', commits.plain, '')).toMatchObject({ beta: '' });
    expect(read('v1.3.0', commits.plain, '').status).not.toBe(0);
  });

  it.each([
    ['that does not say which of several betas it promotes', 'v1.4.0', 'several', 'v1.4.0-beta.10 v1.4.0-beta.2'],
    ['that names a beta that is not on the commit', 'v1.9.0', 'named', 'v1.9.0-beta.2'],
    ['on a commit with no beta', 'v1.6.0', 'none', 'No beta of v1.6.0'],
    ['on a beta of another version', 'v1.5.1', 'other', 'No beta of v1.5.1'],
    ['that is not on GitHub, as one that was made in GitLab', 'v1.7.0', 'gitlab', 'v1.7.0 is not on GitHub'],
    ['that is on another commit on GitHub', 'v1.3.0', 'several', 'v1.3.0 is not on GitHub']
  ] as const)('refuses a stable tag %s', (_what, stable, on, message) => {
    const { status, beta, stderr } = read(stable, commits[on]);
    expect(status).not.toBe(0);
    expect(beta).toBe('');
    expect(stderr).toContain(message);
  });

  it('refuses a tag that is not a stable version', () => {
    expect(read('v1.2.3-beta', commits.signed).status).not.toBe(0);
  });
});
