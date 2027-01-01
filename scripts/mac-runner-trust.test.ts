// @vitest-environment node
// Runs `machine.sh trust` of scripts/mac-runner on a copy in a folder of its own, in place of the machine's
// /opt/mac-runner, with real public keys: an SSH key and a passkey's, as the dashboard writes it.
// cspell:ignore nistp spki vorkinn
import { spawnSync } from 'node:child_process';
import { generateKeyPairSync } from 'node:crypto';
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';

const folder = mkdtempSync(path.join(tmpdir(), 'mac-runner-trust-'));
const opt = path.join(folder, 'opt');
const keysFile = path.join(opt, 'allowed_keys.pub');
const signersFile = path.join(opt, 'allowed_signers');

const SIGNER = 'me namespaces="git" ';

/** Runs a program with nothing of whoever runs the tests but where the programs are. */
function run(command: string, args: readonly string[], input?: string) {
  const { status, stdout, stderr } = spawnSync(command, args, {
    encoding: 'utf8',
    input,
    env: { PATH: process.env['PATH'] }
  });
  return { status, stdout, stderr };
}

/** Makes an SSH key and gives its public line, with the newline at its end. */
function sshKey(name: string): string {
  const file = path.join(folder, name);
  const { status, stderr } = run('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-C', name, '-f', file]);
  if (status !== 0) throw new Error(`ssh-keygen: ${stderr}`);
  return readFileSync(`${file}.pub`, 'utf8');
}

/** A passkey's public line, as the dashboard shows it: the site is in the key and the credential in the comment. */
function passkeyLine(): string {
  const sshString = (value: string | Buffer) => {
    const bytes = Buffer.from(value);
    const length = Buffer.alloc(4);
    length.writeUInt32BE(bytes.length);
    return Buffer.concat([length, bytes]);
  };
  const { publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const blob = Buffer.concat([
    sshString('sk-ecdsa-sha2-nistp256@openssh.com'),
    sshString('nistp256'),
    sshString(publicKey.export({ format: 'der', type: 'spki' }).subarray(-65)),
    sshString('github.vorkinn.org')
  ]);
  return `sk-ecdsa-sha2-nistp256@openssh.com ${blob.toString('base64')} passkey:dGVzdA\n`;
}

/** Runs `machine.sh trust gitlab` with `keys` on its standard input, as setup.sh does. */
function trust(keys: string) {
  return run('/bin/bash', [path.join(opt, 'machine.sh'), 'trust', 'gitlab'], keys);
}

const trusted = () => ({ keys: readFileSync(keysFile, 'utf8'), signers: readFileSync(signersFile, 'utf8') });
/** What is in the folder: nothing may be left beside the script and the two lists. */
const files = () => new Set(readdirSync(opt));
const THE_LISTS_AND_THE_SCRIPT = new Set(['allowed_keys.pub', 'allowed_signers', 'machine.sh']);

mkdirSync(opt);
copyFileSync(path.join(import.meta.dirname, 'mac-runner/machine.sh'), path.join(opt, 'machine.sh'));
const old = sshKey('old');
const mine = sshKey('mine');
const passkey = passkeyLine();

// What `setup.sh create gitlab old.pub` left.
beforeEach(() => {
  writeFileSync(keysFile, old);
  writeFileSync(signersFile, `${SIGNER}${old}`);
});

afterAll(() => rm(folder, { recursive: true, force: true }));

describe('machine.sh trust', () => {
  it('replaces the trusted keys with the ones given', () => {
    // An empty line between them, as between two files.
    const { status, stdout } = trust(`${mine}\n${passkey}`);
    expect(status).toBe(0);
    expect(trusted()).toEqual({ keys: `${mine}${passkey}`, signers: `${SIGNER}${mine}${SIGNER}${passkey}` });
    // A fingerprint for each, to compare with one's own.
    expect(stdout).toMatch(/SHA256:\S+ mine \(ED25519\)\n.*SHA256:\S+ passkey:dGVzdA \(ECDSA-SK\)/);
    expect(files()).toEqual(THE_LISTS_AND_THE_SCRIPT);
  });

  it('changes nothing when a line is not a key', () => {
    const before = trusted();
    for (const bad of ['not a key\n', 'ssh-ed25519 AAAA mine\n', `${SIGNER}${mine}`, '# a comment\n']) {
      expect(trust(`${mine}${bad}${passkey}`).status).not.toBe(0);
      expect(trusted()).toEqual(before);
    }
    expect(files()).toEqual(THE_LISTS_AND_THE_SCRIPT);
  });

  it('changes nothing when given no keys', () => {
    const before = trusted();
    expect(trust('').status).not.toBe(0);
    expect(trust('\n\n').status).not.toBe(0);
    expect(trusted()).toEqual(before);
  });
});
