// @vitest-environment node
// Runs scripts/ci/publish-signature.sh with a stand-in for curl, which answers as GitHub does and notes what it was
// asked.
// cspell:ignore sigstore
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

const folder = mkdtempSync(path.join(tmpdir(), 'publish-signature-'));
const bin = path.join(folder, 'bin');
const asked = path.join(folder, 'asked');
const wizard = path.join(folder, 'wizard.tar.gz');
const signature = path.join(folder, 'wizard.tar.gz.sigstore.json');
const theirs = path.join(folder, 'theirs.tar.gz');
const script = path.join(import.meta.dirname, 'ci/publish-signature.sh');

const TAG = 'v1.2.3-beta';
const TOKEN = 'the-github-token';
const NAME = `wizard-${TAG}.tar.gz.sigstore.json`;

/** What GitHub has: whether the release is complete, its wizard's bytes, and the files on it. And whether the job
 *  has the token, which it has unless this says otherwise. */
interface Github {
  isComplete?: boolean;
  wizard?: string;
  assets?: { id: number; name: string }[];
  hasToken?: boolean;
}

function publish(command: 'wait' | 'upload', github: Github = {}) {
  writeFileSync(theirs, github.wizard ?? 'the wizard');
  const { status, stdout, stderr } = spawnSync(
    '/bin/bash',
    [script, command, TAG, command === 'wait' ? wizard : signature],
    {
      encoding: 'utf8',
      env: {
        PATH: `${bin}:${process.env['PATH'] ?? ''}`,
        ASKED: asked,
        WAIT_MINUTES: '1',
        WAIT_SECONDS: '0',
        COMPLETE: String(github.isComplete ?? true),
        THEIRS: theirs,
        RELEASE: JSON.stringify({ id: 7, assets: github.assets ?? [] }),
        ...((github.hasToken ?? true) && { GITHUB_RELEASE_TOKEN: TOKEN })
      }
    }
  );
  return { status, stdout: stdout.trim(), stderr };
}

const requests = () => readFileSync(asked, 'utf8');
const commandLines = () =>
  requests()
    .split('\n')
    .filter(line => line.startsWith('args: '));

beforeAll(() => {
  mkdirSync(bin);
  writeFileSync(wizard, 'the wizard');
  writeFileSync(signature, '{"a":"signature"}');
  // Notes its arguments and what is piped to it, then answers by the address asked for.
  writeFileSync(
    path.join(bin, 'curl'),
    `#!/usr/bin/env bash
echo "args: $*" >> "$ASKED"
case "$*" in
  *--config\\ -*) sed 's/^/stdin: /' >> "$ASKED" ;;
esac
case "$*" in
  */bundle.txt) [[ $COMPLETE == true ]] || exit 22 ;;
  */releases/download/*.tar.gz) cat "$THEIRS" ;;
  */releases/tags/*) echo "$RELEASE" ;;
  *--request\\ DELETE*/releases/assets/*) ;;
  *uploads.github.com/*) echo '{}' ;;
  *) exit 99 ;;
esac
`
  );
  chmodSync(path.join(bin, 'curl'), 0o755);
});

beforeEach(() => {
  writeFileSync(asked, '');
});

afterAll(() => rm(folder, { recursive: true, force: true }));

describe('publish-signature wait', () => {
  it("passes when GitHub's complete release has the wizard that was signed", () => {
    const { status, stdout } = publish('wait');
    const digest = createHash('sha256').update('the wizard').digest('hex');
    expect({ status, stdout }).toEqual({
      status: 0,
      stdout: `GitHub's release ${TAG} has the wizard that was signed here: ${digest}`
    });
  });

  it("fails when GitHub's wizard is other bytes", () => {
    const { status, stderr } = publish('wait', { wizard: 'another wizard' });
    expect(status).toBe(1);
    expect(stderr).toContain('is not the one signed here');
  });

  it('gives up on a release that never becomes complete, without looking at its wizard', () => {
    const { status, stderr } = publish('wait', { isComplete: false });
    expect(status).toBe(1);
    expect(stderr).toContain(`GitHub has no complete release ${TAG}`);
    expect(requests()).not.toContain('.tar.gz');
  });

  it('needs no token and sends none', () => {
    expect(publish('wait', { hasToken: false }).status).toBe(0);
    expect(requests()).not.toContain('Authorization');
  });
});

describe('publish-signature upload', () => {
  it("uploads the signature to the tag's release under the wizard's name", () => {
    const { status, stdout } = publish('upload');
    expect({ status, stdout }).toEqual({
      status: 0,
      stdout: `Published: https://github.com/nvor-labs/the-max-mix/releases/download/${TAG}/${NAME}`
    });
    const [release = '', upload = '', ...others] = commandLines();
    expect(release).toMatch(
      new RegExp(` https://api\\.github\\.com/repos/nvor-labs/the-max-mix/releases/tags/${TAG}$`)
    );
    expect(upload).toContain(`--data-binary @${signature}`);
    expect(upload).toMatch(
      new RegExp(` https://uploads\\.github\\.com/repos/nvor-labs/the-max-mix/releases/7/assets\\?name=${NAME}$`)
    );
    expect(others).toEqual([]);
  });

  it('takes away the signature an earlier run left, and no other file', () => {
    const assets = [
      { id: 1, name: `wizard-${TAG}.tar.gz` },
      { id: 2, name: NAME }
    ];
    expect(publish('upload', { assets }).status).toBe(0);
    const deletes = commandLines().filter(line => line.includes('--request DELETE'));
    expect(deletes).toHaveLength(1);
    expect(deletes[0]).toMatch(/\/releases\/assets\/2$/);
    expect(commandLines().at(-1)).toContain('uploads.github.com');
  });

  it('keeps the token out of every command line', () => {
    publish('upload');
    expect(commandLines().join('\n')).not.toContain(TOKEN);
    expect(requests()).toContain(`stdin: header = "Authorization: Bearer ${TOKEN}"`);
  });

  it('asks for nothing without a token', () => {
    const { status, stderr } = publish('upload', { hasToken: false });
    expect(status).toBe(1);
    expect(stderr).toContain('No GITHUB_RELEASE_TOKEN');
    expect(requests()).toBe('');
  });
});
