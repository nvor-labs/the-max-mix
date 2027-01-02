// @vitest-environment node
// Runs scripts/ci/resign-bundle.sh with real keys, and stand-ins for sudo and for rauc, which notes what it was asked
// and, as the real one does, checks its new signature by --signing-keyring, or by --keyring without one. Public keys
// stand in for the certificates, which only rauc reads.
// cspell:ignore pkey pubout
import { spawnSync } from 'node:child_process';
import { createHash, generateKeyPairSync, verify } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

const folder = mkdtempSync(path.join(tmpdir(), 'resign-bundle-'));
const bin = path.join(folder, 'bin');
const temporary = path.join(folder, 'tmp');
const asked = path.join(folder, 'asked');
const built = path.join(folder, 'out');
const signed = path.join(folder, 'signed');
const checkCert = path.join(folder, 'check.cert.pem');
const script = path.join(import.meta.dirname, 'ci/resign-bundle.sh');

// The keyring the Pis have, where the repository has it: the script runs at its top.
const KEYRING = 'image/rootfs/etc/rauc/keyring.pem';
const APP = 'the app';
const manifest = (app: string) =>
  `${JSON.stringify({
    version: 'v1.2.3-beta+0123abc',
    sha256: createHash('sha256').update(app).digest('hex'),
    size: app.length
  })}\n`;
const MANIFEST = manifest(APP);

const keyPair = () =>
  generateKeyPairSync('ec', {
    namedCurve: 'prime256v1',
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' }
  });
const release = keyPair();

function resign({ hasKey = true, accepts = true, isKilled = false } = {}) {
  const { status, signal, stderr } = spawnSync('/bin/bash', [script, checkCert, built, signed], {
    cwd: folder,
    encoding: 'utf8',
    env: {
      PATH: `${bin}:${process.env['PATH'] ?? ''}`,
      TMPDIR: temporary,
      ASKED: asked,
      ACCEPTS: String(accepts),
      KILLED: String(isKilled),
      ...(hasKey && { RAUC_SIGNING_KEY_B64: Buffer.from(release.privateKey).toString('base64') })
    }
  });
  return { status, signal, stderr };
}

/** What the script has in the checkout, the folder it runs in, for as long as it works. */
const inCheckout = () => readdirSync(folder).filter(name => name.startsWith('.signing'));

beforeAll(() => {
  for (const made of [bin, temporary, built, path.join(folder, path.dirname(KEYRING))]) {
    mkdirSync(made, { recursive: true });
  }
  writeFileSync(checkCert, keyPair().publicKey);
  writeFileSync(path.join(folder, KEYRING), release.publicKey);
  writeFileSync(path.join(built, 'the-max-mix.raucb'), 'the bundle');
  writeFileSync(path.join(built, 'the-max-mix.app.tar.gz'), APP);
  writeFileSync(path.join(built, 'the-max-mix.app.json.sig'), 'by the throwaway key');
  writeFileSync(path.join(bin, 'sudo'), '#!/usr/bin/env bash\nexec "$@"\n');
  writeFileSync(
    path.join(bin, 'rauc'),
    `#!/usr/bin/env bash
[[ $1 == resign ]] || exit 1
shift
while [[ $1 == --*=* ]]; do
  option=\${1%%=*}
  printf -v "$(tr - _ <<< "\${option#--}")" %s "\${1#*=}"
  shift
done
echo "checked by $keyring, signed for $cert, secret in the environment: \${RAUC_SIGNING_KEY_B64:-none}" >> "$ASKED"
[[ $KILLED == false ]] || kill -KILL "$PPID"
[[ $ACCEPTS == true && ! -e $2 ]] || exit 1
openssl pkey -in "$key" -pubout | cmp - "\${signing_keyring:-\${keyring}}" || exit 1
{ cat "$1"; echo ', signed again'; } > "$2"
`
  );
  for (const program of ['sudo', 'rauc']) chmodSync(path.join(bin, program), 0o755);
});

beforeEach(() => {
  rmSync(asked, { force: true });
  rmSync(signed, { recursive: true, force: true });
  writeFileSync(path.join(built, 'the-max-mix.app.json'), MANIFEST);
});

afterAll(() => rm(folder, { recursive: true, force: true }));

describe('resign-bundle', () => {
  it('signs the bundle and the app with the key the Pis trust, and leaves no key behind', () => {
    // What a job that is run again left.
    mkdirSync(signed);
    writeFileSync(path.join(signed, 'the-max-mix.raucb'), 'an earlier bundle');

    const { status, stderr } = resign();
    expect(status, stderr).toBe(0);
    expect(readFileSync(asked, 'utf8')).toBe(
      `checked by ${checkCert}, signed for ${KEYRING}, secret in the environment: none\n`
    );
    expect(readFileSync(path.join(signed, 'the-max-mix.raucb'), 'utf8')).toBe('the bundle, signed again\n');
    expect(readFileSync(path.join(signed, 'the-max-mix.app.tar.gz'), 'utf8')).toBe(APP);
    expect(readFileSync(path.join(signed, 'the-max-mix.app.json'), 'utf8')).toBe(MANIFEST);

    const signature = readFileSync(path.join(signed, 'the-max-mix.app.json.sig'));
    expect(verify('sha256', Buffer.from(MANIFEST), release.publicKey, signature)).toBe(true);
    expect([...readdirSync(temporary), ...inCheckout()]).toEqual([]);
  });

  it('has the key in the checkout alone, which the runner deletes even after a job it had to kill', () => {
    expect(resign({ isKilled: true }).signal).toBe('SIGKILL');
    expect(readdirSync(temporary)).toEqual([]);
    const left = inCheckout();
    expect(left).toHaveLength(1);
    for (const name of left) rmSync(path.join(folder, name), { recursive: true });
  });

  it('does not sign an app whose archive is not the one its manifest names', () => {
    writeFileSync(path.join(built, 'the-max-mix.app.json'), manifest('another app'));
    const { status, stderr } = resign();
    expect(status).toBe(1);
    expect(stderr).toContain('the-max-mix.app.json names another archive');
    expect(existsSync(path.join(signed, 'the-max-mix.app.json.sig'))).toBe(false);
    expect([...readdirSync(temporary), ...inCheckout()]).toEqual([]);
  });

  it('fails, and leaves no key and no signed app, when rauc refuses the bundle', () => {
    expect(resign({ accepts: false }).status).not.toBe(0);
    expect(readdirSync(signed)).toEqual([]);
    expect([...readdirSync(temporary), ...inCheckout()]).toEqual([]);
  });

  it('signs nothing without the key', () => {
    const { status, stderr } = resign({ hasKey: false });
    expect(status).toBe(1);
    expect(stderr).toContain('OpenBao gave no RAUC_SIGNING_KEY_B64');
    expect(existsSync(asked)).toBe(false);
  });
});
