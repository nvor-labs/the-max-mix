// @vitest-environment node
// Runs scripts/ci/verify-wizard-signature.sh with a stand-in for cosign, and tries its pattern on identities.
// cspell:ignore cosign sigstore
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const folder = mkdtempSync(path.join(tmpdir(), 'verify-wizard-'));
const bin = path.join(folder, 'bin');
const asked = path.join(folder, 'asked');
const script = path.join(import.meta.dirname, 'ci/verify-wizard-signature.sh');

function verify(isGood: boolean) {
  writeFileSync(asked, '');
  const { status } = spawnSync('/bin/bash', [script, 'wizard.tar.gz', 'wizard.tar.gz.sigstore.json'], {
    encoding: 'utf8',
    env: { PATH: `${bin}:${process.env['PATH'] ?? ''}`, ASKED: asked, GOOD: String(isGood) }
  });
  return { status, call: readFileSync(asked, 'utf8').trim().split('\n') };
}

/** The pattern the script gives cosign, which reads it as Go does: the same here. */
function identityPattern(): RegExp {
  const { call } = verify(true);
  const at = call.indexOf('--certificate-identity-regexp');
  // eslint-disable-next-line security/detect-non-literal-regexp -- the script's own pattern is what is under test
  return new RegExp(call[at + 1] ?? 'no pattern');
}

const PROJECT = 'https://gitlab.com/vorkinn-group/the-max-mix';

beforeAll(() => {
  mkdirSync(bin);
  // Notes each argument on a line of its own, and says what it is told to.
  writeFileSync(
    path.join(bin, 'cosign'),
    '#!/usr/bin/env bash\nprintf \'%s\\n\' "$@" > "$ASKED"\n[[ $GOOD == true ]]\n'
  );
  chmodSync(path.join(bin, 'cosign'), 0o755);
});

afterAll(() => rm(folder, { recursive: true, force: true }));

describe('verify-wizard-signature', () => {
  it('has cosign check the archive against the signature, as signed by GitLab', () => {
    const { status, call } = verify(true);
    expect(status).toBe(0);
    expect(call.slice(0, 6)).toEqual([
      'verify-blob',
      '--new-bundle-format',
      '--bundle',
      'wizard.tar.gz.sigstore.json',
      '--certificate-oidc-issuer',
      'https://gitlab.com'
    ]);
    expect(call.at(-1)).toBe('wizard.tar.gz');
  });

  it('fails when cosign does', () => {
    expect(verify(false).status).not.toBe(0);
  });

  it("takes this project's pipeline file at a beta tag", () => {
    const pattern = identityPattern();
    expect(pattern.test(`${PROJECT}//.gitlab-ci.yml@refs/tags/v1.2.3-beta`)).toBe(true);
    expect(pattern.test(`${PROJECT}//.gitlab-ci.yml@refs/tags/v1.2.3-beta.2`)).toBe(true);
  });

  it.each([
    ['a branch', `${PROJECT}//.gitlab-ci.yml@refs/heads/main`],
    ['a stable tag', `${PROJECT}//.gitlab-ci.yml@refs/tags/v1.2.3`],
    ['a tag that only starts like a beta', `${PROJECT}//.gitlab-ci.yml@refs/tags/v1.2.3-beta-mine`],
    ['another pipeline file', `${PROJECT}//other.yml@refs/tags/v1.2.3-beta`],
    ['another project', 'https://gitlab.com/someone/the-max-mix//.gitlab-ci.yml@refs/tags/v1.2.3-beta'],
    ['a project whose path only starts like this one', `${PROJECT}-fork//.gitlab-ci.yml@refs/tags/v1.2.3-beta`],
    ['another host', 'https://gitlab.com.example/vorkinn-group/the-max-mix//.gitlab-ci.yml@refs/tags/v1.2.3-beta'],
    [
      'a dot read as any character',
      'https://gitlabxcom/vorkinn-group/the-max-mix//.gitlab-ci.yml@refs/tags/v1.2.3-beta'
    ]
  ])('refuses %s', (_what, identity) => {
    expect(identityPattern().test(identity)).toBe(false);
  });
});
