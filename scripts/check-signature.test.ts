// @vitest-environment node
// Runs scripts/mac-runner/check-signature.sh on a repository made here, with real signatures by two keys: one that the
// runner trusts and one that it doesn't. And with tags signed as a browser's passkey signs, which OpenSSH reads too.
// cspell:ignore nistp SSHSIG webauthn mpint spki vorkinn
import { spawnSync } from 'node:child_process';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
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
function run(command: string, args: readonly string[], input?: string): string {
  const { status, stdout, stderr } = spawnSync(command, args, {
    encoding: 'utf8',
    input,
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

const RP_ID = 'github.vorkinn.org';
const uint32 = (n: number) => {
  const bytes = Buffer.alloc(4);
  bytes.writeUInt32BE(n);
  return bytes;
};
const sshString = (value: string | Buffer) => {
  const bytes = Buffer.from(value);
  return Buffer.concat([uint32(bytes.length), bytes]);
};
/** A positive number as SSH writes it: no leading zeros, but one where the first bit is set. */
const mpint = (bytes: Buffer) => {
  let start = 0;
  while (start < bytes.length - 1 && bytes[start] === 0) start++;
  const short = bytes.subarray(start);
  return sshString((short[0] ?? 0) & 0x80 ? Buffer.concat([Buffer.from([0]), short]) : short);
};

function makePasskey() {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const point = publicKey.export({ format: 'der', type: 'spki' }).subarray(-65);
  const blob = Buffer.concat([
    sshString('sk-ecdsa-sha2-nistp256@openssh.com'),
    sshString('nistp256'),
    sshString(point),
    sshString(RP_ID)
  ]);
  return { privateKey, blob, line: `sk-ecdsa-sha2-nistp256@openssh.com ${blob.toString('base64')} passkey:dGVzdA\n` };
}
type Passkey = ReturnType<typeof makePasskey>;

/** Signs as a browser does for the site `rpId`, in the form OpenSSH checks (its PROTOCOL.u2f). */
function signWithPasskey(key: Passkey, payload: string, rpId = RP_ID): string {
  const head = Buffer.concat([sshString('git'), sshString(''), sshString('sha512')]);
  const digest = createHash('sha512').update(payload).digest();
  const challenge = Buffer.concat([Buffer.from('SSHSIG'), head, sshString(digest)]);
  const origin = `https://${rpId}`;
  const client = Buffer.from(
    `{"type":"webauthn.get","challenge":"${challenge.toString('base64url')}","origin":"${origin}","crossOrigin":false}`
  );
  // 0x1d: present, verified, and a passkey that is synced.
  const flagsAndCounter = Buffer.concat([Buffer.from([0x1d]), uint32(0)]);
  const signed = Buffer.concat([
    createHash('sha256').update(rpId).digest(),
    flagsAndCounter,
    createHash('sha256').update(client).digest()
  ]);
  const raw = sign('sha256', signed, { key: key.privateKey, dsaEncoding: 'ieee-p1363' });
  const r = mpint(raw.subarray(0, 32));
  const s = mpint(raw.subarray(32));
  const signature = Buffer.concat([
    sshString('webauthn-sk-ecdsa-sha2-nistp256@openssh.com'),
    sshString(Buffer.concat([r, s])),
    flagsAndCounter,
    sshString(origin),
    sshString(client),
    sshString('')
  ]);
  const whole = Buffer.concat([Buffer.from('SSHSIG'), uint32(1), sshString(key.blob), head, sshString(signature)]);
  const lines = whole.toString('base64').match(/.{1,70}/g) ?? [];
  return ['-----BEGIN SSH SIGNATURE-----', ...lines, '-----END SSH SIGNATURE-----'].join('\n');
}

/** An annotated tag's text before its signature, as git writes it. */
const tagText = (name: string, hash: string) =>
  `object ${hash}\ntype commit\ntag ${name}\ntagger x <x@example.com> 1798837200 +0000\n\n${name}\n`;

/** Stores a tag's text with a signature after it, and gives the tag its name. */
function storeTag(name: string, text: string, signature: string) {
  const tag = run('git', ['-C', repository, 'hash-object', '-t', 'tag', '-w', '--stdin'], `${text}${signature}`);
  git('update-ref', `refs/tags/${name}`, tag);
}

/** Puts a tag on the commit `hash`, signed by the passkey `key` as the site `rpId` would have it sign. */
function passkeyTag(key: Passkey, name: string, hash: string, rpId?: string) {
  const text = tagText(name, hash);
  storeTag(name, text, signWithPasskey(key, text, rpId));
}

const passkey = makePasskey();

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
  writeFileSync(
    signers,
    `me namespaces="git" ${readFileSync(path.join(folder, 'mine.pub'), 'utf8')}me namespaces="git" ${passkey.line}`
  );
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

  it("lets in a commit with a trusted passkey's tag on it", () => {
    const hash = commit();
    passkeyTag(passkey, 'v1.0.0-beta', hash);
    expect(check(hash)).toEqual({ isLetIn: true, stdout: `${hash} is approved by the signed tag v1.0.0-beta` });
  });

  it('refuses a passkey it does not know, and a trusted one used for another site', () => {
    const unknown = commit();
    passkeyTag(makePasskey(), 'v1.1.0-beta', unknown);
    expect(check(unknown).isLetIn).toBe(false);
    const elsewhere = commit();
    passkeyTag(passkey, 'v1.2.0-beta', elsewhere, 'example.com');
    expect(check(elsewhere).isLetIn).toBe(false);
  });

  it('refuses a passkey signature moved to another commit', () => {
    const signed = commit();
    const other = commit();
    storeTag('v1.3.0-beta', tagText('v1.3.0-beta', other), signWithPasskey(passkey, tagText('v1.3.0-beta', signed)));
    expect(check(other).isLetIn).toBe(false);
  });
});
