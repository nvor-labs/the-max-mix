// @vitest-environment node
// Runs scripts/mac-runner/check-signature.sh on a repository made here, with real signatures by two keys: one that the
// runner trusts and one that it doesn't.
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const SCRIPT = path.join(import.meta.dirname, 'mac-runner/check-signature.sh');

const folder = mkdtempSync(path.join(tmpdir(), 'check-signature-'));
const repository = path.join(folder, 'repository');
const signers = path.join(folder, 'allowed_signers');

/** Runs a program without the settings of whoever runs the tests, who may sign every commit. */
function run(command: string, args: readonly string[]): string {
  const { status, stdout, stderr } = spawnSync(command, args, {
    encoding: 'utf8',
    env: {
      PATH: process.env['PATH'],
      HOME: folder,
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_CONFIG_GLOBAL: path.join(folder, 'gitconfig')
    }
  });
  if (status !== 0) throw new Error(`${command} ${args.join(' ')}: ${stderr}`);
  return stdout.trim();
}

const git = (...args: string[]) => run('git', ['-C', repository, ...args]);

type Key = 'mine' | 'theirs';
const signedBy = (key: Key) => ['-c', `user.signingkey=${path.join(folder, key)}`];

/** Makes an empty commit, signed by `key` if there is one, and gives its hash. */
function commit(key?: Key): string {
  if (key) git(...signedBy(key), 'commit', '--quiet', '--allow-empty', '--message=change', '--gpg-sign');
  else git('commit', '--quiet', '--allow-empty', '--message=change');
  return git('rev-parse', 'HEAD');
}

function check(hash: string) {
  const { status, stdout } = spawnSync('/bin/bash', [SCRIPT, `file://${repository}`, signers, hash], {
    encoding: 'utf8'
  });
  return { isLetIn: status === 0, stdout: stdout.trim() };
}

beforeAll(() => {
  mkdirSync(repository);
  writeFileSync(
    path.join(folder, 'gitconfig'),
    '[user]\nname = Someone\nemail = someone@example.com\n[gpg]\nformat = ssh\n'
  );
  for (const key of ['mine', 'theirs']) {
    run('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-C', key, '-f', path.join(folder, key)]);
  }
  writeFileSync(signers, `me namespaces="git" ${readFileSync(path.join(folder, 'mine.pub'), 'utf8')}`);
  git('init', '--quiet');
  // As GitHub does.
  git('config', 'uploadpack.allowAnySHA1InWant', 'true');
  git('config', 'uploadpack.allowFilter', 'true');
});

afterAll(() => rm(folder, { recursive: true, force: true }));

describe('check-signature', () => {
  it('lets in a commit signed with a trusted key', () => {
    const hash = commit('mine');
    expect(check(hash)).toEqual({ isLetIn: true, stdout: `${hash} is signed with a key this runner trusts` });
  });

  it('refuses a commit that is unsigned, signed with another key, or not there', () => {
    expect(check(commit()).isLetIn).toBe(false);
    expect(check(commit('theirs')).isLetIn).toBe(false);
    expect(check('1'.repeat(40)).isLetIn).toBe(false);
  });

  it('refuses an unsigned commit on top of a signed one', () => {
    commit('mine');
    expect(check(commit()).isLetIn).toBe(false);
  });

  it("lets in someone else's commit with a trusted key's tag on it, and not the commit after it", () => {
    const hash = commit('theirs');
    git(...signedBy('mine'), 'tag', '--sign', '--message=approve', 'approve/theirs', hash);
    expect(check(hash)).toEqual({ isLetIn: true, stdout: `${hash} is approved by the signed tag approve/theirs` });
    expect(check(commit('theirs')).isLetIn).toBe(false);
  });

  it('refuses a commit whose tags are unsigned or signed with another key', () => {
    const hash = commit();
    git('tag', 'light', hash);
    git('tag', '--annotate', '--message=release', 'unsigned', hash);
    git(...signedBy('theirs'), 'tag', '--sign', '--message=approve', 'approve/mine', hash);
    expect(check(hash).isLetIn).toBe(false);
  });
});
