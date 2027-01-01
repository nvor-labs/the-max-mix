// @vitest-environment node
// Runs scripts/ci/openbao-key.sh with a stand-in for curl, which answers as OpenBao does and notes what it was asked.
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

const folder = mkdtempSync(path.join(tmpdir(), 'openbao-key-'));
const bin = path.join(folder, 'bin');
const asked = path.join(folder, 'asked');
const repository = path.dirname(import.meta.dirname);

const ID_TOKEN = 'the-id-token';
const BAO_TOKEN = 'the-openbao-token';
const KEY = 'a2V5';

/** What OpenBao answers a login and a read with, where a status other than 0 is curl's for a refusal, and the job's
 *  id token, which it has unless this says otherwise. */
interface Run {
  login?: { status: number; body: string };
  secret?: { status: number; body: string };
  idToken?: string | undefined;
  /** A secret to read in place of the signing key, as path#key. */
  named?: string;
}

function openbaoKey(run: Run = {}) {
  const idToken = 'idToken' in run ? run.idToken : ID_TOKEN;
  const login = run.login ?? { status: 0, body: JSON.stringify({ auth: { client_token: BAO_TOKEN } }) };
  const secret = run.secret ?? {
    status: 0,
    body: JSON.stringify({ data: { data: { signing_key_base64: KEY } } })
  };
  const { status, stdout, stderr } = spawnSync(
    '/bin/bash',
    ['scripts/ci/openbao-key.sh', 'gitlab-the-max-mix', ...(run.named === undefined ? [] : [run.named])],
    {
      cwd: repository,
      encoding: 'utf8',
      env: {
        PATH: `${bin}:${process.env['PATH'] ?? ''}`,
        ASKED: asked,
        LOGIN_STATUS: String(login.status),
        LOGIN_BODY: login.body,
        SECRET_STATUS: String(secret.status),
        SECRET_BODY: secret.body,
        ...(idToken !== undefined && { OPENBAO_ID_TOKEN: idToken })
      }
    }
  );
  return { status, stdout: stdout.trim(), stderr };
}

const requests = () => readFileSync(asked, 'utf8');

beforeAll(() => {
  mkdirSync(bin);
  // Notes its arguments and what is piped to it, each on a line of its own, then answers by the address asked for.
  writeFileSync(
    path.join(bin, 'curl'),
    `#!/usr/bin/env bash
echo "args: $*" >> "$ASKED"
sed 's/^/stdin: /' >> "$ASKED"
case "$*" in
  */v1/auth/gitlab/login) echo "$LOGIN_BODY"; exit "$LOGIN_STATUS" ;;
  */v1/auth/token/revoke-self) exit 0 ;;
  */v1/secret/data/*) echo "$SECRET_BODY"; exit "$SECRET_STATUS" ;;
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

describe('openbao-key', () => {
  it('prints the key and nothing else, read from the path the secrets map names', () => {
    expect(openbaoKey()).toEqual({ status: 0, stdout: KEY, stderr: '' });
    expect(requests()).toMatch(/^args: .* https:\/\/[a-z.]+\/v1\/secret\/data\/the-max-mix\/rauc$/m);
  });

  it('reads the secret it is given by name, in place of the signing key', () => {
    const secret = { status: 0, body: JSON.stringify({ data: { data: { token: 'a-token' } } }) };
    expect(openbaoKey({ named: 'the-max-mix/github-release#token', secret })).toEqual({
      status: 0,
      stdout: 'a-token',
      stderr: ''
    });
    expect(requests()).toMatch(/^args: .* https:\/\/[a-z.]+\/v1\/secret\/data\/the-max-mix\/github-release$/m);
  });

  it('asks for nothing when the name is not a path and a key', () => {
    const { status, stderr } = openbaoKey({ named: 'the-max-mix' });
    expect(status).toBe(1);
    expect(stderr).toContain('Usage:');
    expect(requests()).toBe('');
  });

  it("logs in as the role with the job's id token, and gives its OpenBao token back afterwards", () => {
    openbaoKey();
    const [login = '', , revoke = ''] = requests().split('args: ', 4).slice(1);
    const [address = '', ...body] = login.split('\n');
    expect(address).toMatch(/ https:\/\/[a-z.]+\/v1\/auth\/gitlab\/login$/);
    expect(JSON.parse(body.map(line => line.replace(/^stdin: /, '')).join(''))).toEqual({
      role: 'gitlab-the-max-mix',
      jwt: ID_TOKEN
    });
    expect(revoke.split('\n', 1)[0]).toMatch(/--request POST https:\/\/[a-z.]+\/v1\/auth\/token\/revoke-self$/);
  });

  it('puts neither token in a command line', () => {
    openbaoKey();
    const commandLines = requests()
      .split('\n')
      .filter(line => line.startsWith('args: '))
      .join('\n');
    expect(commandLines).not.toContain(ID_TOKEN);
    expect(commandLines).not.toContain(BAO_TOKEN);
    expect(requests()).toContain(`stdin: header = "X-Vault-Token: ${BAO_TOKEN}"`);
  });

  it('asks for nothing without an id token', () => {
    const { status, stdout, stderr } = openbaoKey({ idToken: undefined });
    expect({ status, stdout }).toEqual({ status: 1, stdout: '' });
    expect(stderr).toContain('No OPENBAO_ID_TOKEN');
    expect(requests()).toBe('');
  });

  it('says what OpenBao said when it refuses the login, and reads nothing', () => {
    const refusal = JSON.stringify({ errors: ['error validating claims: claim "ref_protected" does not match'] });
    const { status, stdout, stderr } = openbaoKey({ login: { status: 22, body: refusal } });
    expect({ status, stdout }).toEqual({ status: 1, stdout: '' });
    expect(stderr).toContain('ref_protected');
    expect(stderr).toContain('OpenBao did not let this job in as gitlab-the-max-mix');
    expect(requests()).not.toContain('/v1/secret/');
  });

  it('fails when the path holds no such key', () => {
    const { status, stdout, stderr } = openbaoKey({
      secret: { status: 0, body: JSON.stringify({ data: { data: {} } }) }
    });
    expect(status).toBe(1);
    expect(stdout).not.toContain(KEY);
    expect(stderr).toContain('OpenBao gave no signing_key_base64 at secret/the-max-mix/rauc');
  });
});
