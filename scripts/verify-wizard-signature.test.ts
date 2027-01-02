// @vitest-environment node
// Runs scripts/ci/verify-wizard-signature.sh with a stand-in for cosign, which takes or refuses who signed as cosign
// does.
// cspell:ignore cosign sigstore
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const folder = mkdtempSync(path.join(tmpdir(), 'verify-wizard-'));
const bin = path.join(folder, 'bin');
const asked = path.join(folder, 'asked');
const script = path.join(import.meta.dirname, 'ci/verify-wizard-signature.sh');

const PROJECT = 'https://gitlab.com/vorkinn-group/the-max-mix';
const signedAt = (ref: string) => `${PROJECT}//.gitlab-ci.yml@refs/${ref}`;

/** Checks the wizard of this beta, with a signature that is good and was made by this identity. */
function verify(beta: string, signer = signedAt(`tags/${beta}`)) {
  rmSync(asked, { force: true });
  const { status, stderr } = spawnSync('/bin/bash', [script, beta, 'wizard.tar.gz', 'wizard.tar.gz.sigstore.json'], {
    encoding: 'utf8',
    env: { PATH: `${bin}:${process.env['PATH'] ?? ''}`, ASKED: asked, SIGNER: signer }
  });
  return { status, stderr, call: existsSync(asked) ? readFileSync(asked, 'utf8').trim().split('\n') : [] };
}

beforeAll(() => {
  mkdirSync(bin);
  // Notes each argument on a line of its own, and takes the signer's identity as cosign does: whole, or as a pattern.
  const cosign = String.raw`#!/usr/bin/env bash
printf '%s\n' "$@" > "$ASKED"
while (($#)); do
  case $1 in
    --certificate-identity) [[ $SIGNER == "$2" ]]; exit ;;
    --certificate-identity-regexp) [[ $SIGNER =~ $2 ]]; exit ;;
  esac
  shift
done
exit 1
`;
  writeFileSync(path.join(bin, 'cosign'), cosign);
  chmodSync(path.join(bin, 'cosign'), 0o755);
});

afterAll(() => rm(folder, { recursive: true, force: true }));

describe('verify-wizard-signature', () => {
  it('has cosign check the archive against the signature, as signed by GitLab', () => {
    const { status, call } = verify('v1.2.3-beta');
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

  it("takes a later beta's wizard, signed for that beta", () => {
    expect(verify('v1.2.3-beta.2').status).toBe(0);
  });

  it.each([
    ['another beta of the same version', signedAt('tags/v1.2.3-beta.3')],
    ['the first beta of the version', signedAt('tags/v1.2.3-beta')],
    ['a beta of another version', signedAt('tags/v1.2.2-beta.2')],
    ['a tag that only starts like the beta', signedAt('tags/v1.2.3-beta.20')],
    ['the stable tag', signedAt('tags/v1.2.3')],
    ['a branch', signedAt('heads/v1.2.3-beta.2')],
    ['another pipeline file', `${PROJECT}//other.yml@refs/tags/v1.2.3-beta.2`],
    ['another project', 'https://gitlab.com/someone/the-max-mix//.gitlab-ci.yml@refs/tags/v1.2.3-beta.2'],
    ['a project whose path only starts like this one', `${PROJECT}-fork//.gitlab-ci.yml@refs/tags/v1.2.3-beta.2`],
    ['another host', 'https://gitlab.com.example/vorkinn-group/the-max-mix//.gitlab-ci.yml@refs/tags/v1.2.3-beta.2'],
    ['a dot read as any character', signedAt('tags/v1x2.3-beta.2')]
  ])('refuses a wizard signed for %s', (_what, signer) => {
    expect(verify('v1.2.3-beta.2', signer).status).not.toBe(0);
  });

  it.each(['v1.2.3', 'main', ''])('asks cosign nothing for %j, which is no beta', beta => {
    const { status, stderr, call } = verify(beta);
    expect(status).not.toBe(0);
    expect(stderr).toContain("A beta release's tag looks like");
    expect(call).toEqual([]);
  });
});
