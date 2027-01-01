// @vitest-environment node
// Runs scripts/ci/sign-wizard.sh with a stand-in for cosign, which notes what it was asked and what it was given.
// cspell:ignore cosign sigstore
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

const folder = mkdtempSync(path.join(tmpdir(), 'sign-wizard-'));
const bin = path.join(folder, 'bin');
const asked = path.join(folder, 'asked');
const archive = path.join(folder, 'wizard.tar.gz');
const script = path.join(import.meta.dirname, 'ci/sign-wizard.sh');

const ID_TOKEN = 'the-id-token';

function signWizard({ hasToken = true, verifies = true } = {}) {
  const { status, stdout, stderr } = spawnSync('/bin/bash', [script, archive, 'v1.2.3-beta'], {
    encoding: 'utf8',
    env: {
      PATH: `${bin}:${process.env['PATH'] ?? ''}`,
      ASKED: asked,
      VERIFIES: String(verifies),
      CI_SERVER_URL: 'https://gitlab.example',
      CI_PROJECT_URL: 'https://gitlab.example/group/project',
      ...(hasToken && { SIGSTORE_ID_TOKEN: ID_TOKEN })
    }
  });
  return { status, stdout: stdout.trim(), stderr };
}

const calls = () => readFileSync(asked, 'utf8').trim().split('\n');

beforeAll(() => {
  mkdirSync(bin);
  writeFileSync(archive, 'the wizard');
  // Notes each call with the id token it was given, and refuses to verify when told to.
  writeFileSync(
    path.join(bin, 'cosign'),
    `#!/usr/bin/env bash
echo "token=\${SIGSTORE_ID_TOKEN:-none} $*" >> "$ASKED"
[[ $1 != verify-blob || $VERIFIES == true ]]
`
  );
  chmodSync(path.join(bin, 'cosign'), 0o755);
});

beforeEach(() => {
  writeFileSync(asked, '');
});

afterAll(() => rm(folder, { recursive: true, force: true }));

describe('sign-wizard', () => {
  it('signs the archive with the id token, then checks it as this project at the tag, without the token', () => {
    const { status, stdout } = signWizard();
    expect(status).toBe(0);
    expect(stdout).toMatch(/^Signed: .*wizard\.tar\.gz\.sigstore\.json \([0-9a-f]{64}\)$/);
    expect(calls()).toEqual([
      `token=${ID_TOKEN} sign-blob --yes --new-bundle-format --bundle ${archive}.sigstore.json ${archive}`,
      `token=none verify-blob --new-bundle-format --bundle ${archive}.sigstore.json ` +
        '--certificate-oidc-issuer https://gitlab.example ' +
        `--certificate-identity https://gitlab.example/group/project//.gitlab-ci.yml@refs/tags/v1.2.3-beta ${archive}`
    ]);
  });

  it('fails when the signature does not check out', () => {
    const { status, stdout } = signWizard({ verifies: false });
    expect(status).not.toBe(0);
    expect(stdout).not.toContain('Signed:');
  });

  it('signs nothing without an id token', () => {
    const { status, stderr } = signWizard({ hasToken: false });
    expect(status).toBe(1);
    expect(stderr).toContain('No SIGSTORE_ID_TOKEN');
    expect(readFileSync(asked, 'utf8')).toBe('');
  });
});
