// @vitest-environment node
// Runs image/rootfs/usr/local/sbin/kiosk-ssh-keys with stand-ins for getent, chown and curl, so that it writes to a
// folder of the test's own and "downloads" what each test gives it.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import { chmod, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';

const SCRIPT = path.join(import.meta.dirname, '../image/rootfs/usr/local/sbin/kiosk-ssh-keys');

const folder = mkdtempSync(path.join(tmpdir(), 'kiosk-ssh-keys-'));
const home = path.join(folder, 'home');
const authorizedKeys = path.join(home, '.ssh', 'authorized_keys');

/** A new public key, made by ssh-keygen, as one line with its newline. */
function makeKey(name: string): string {
  const file = path.join(folder, name);
  const made = spawnSync('/usr/bin/ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-C', name, '-f', file]);
  if (made.status !== 0) throw new Error(`ssh-keygen failed: ${made.stderr.toString()}`);
  return readFileSync(`${file}.pub`, 'utf8');
}

const keys = { imager: makeKey('imager'), first: makeKey('first'), second: makeKey('second') };

/** Runs the script with GitHub answering `body`, or failing when `body` is undefined. */
async function run(body: string | undefined): Promise<{ status: number | null; stderr: string }> {
  const answer = path.join(folder, 'answer');
  if (body === undefined) await rm(answer, { force: true });
  else await writeFile(answer, body);
  const result = spawnSync('/bin/bash', [SCRIPT, 'someone', 'nikolai'], {
    env: { ...process.env, PATH: `${path.join(folder, 'bin')}:${process.env['PATH'] ?? ''}`, STUB_ANSWER: answer }
  });
  return { status: result.status, stderr: result.stderr.toString() };
}

beforeEach(async () => {
  await rm(home, { recursive: true, force: true });
  await mkdir(path.join(home, '.ssh'), { recursive: true });
  const bin = path.join(folder, 'bin');
  await mkdir(bin, { recursive: true });
  const stubs = {
    getent: `#!/bin/sh\necho "nikolai:x:1000:1000::${home}:/bin/bash"\n`,
    chown: '#!/bin/sh\nexit 0\n',
    // Writes STUB_ANSWER to --output, or fails as curl --fail does when there is none.
    curl: [
      '#!/bin/sh',
      'while [ $# -gt 0 ]; do',
      '  if [ "$1" = --output ]; then output=$2; fi',
      '  shift',
      'done',
      '[ -e "$STUB_ANSWER" ] || { echo "curl: (22) The requested URL returned error: 500" >&2; exit 22; }',
      'cat "$STUB_ANSWER" > "$output"',
      ''
    ].join('\n')
  };
  await Promise.all(
    Object.entries(stubs).map(async ([name, content]) => {
      await writeFile(path.join(bin, name), content);
      await chmod(path.join(bin, name), 0o755);
    })
  );
});

afterEach(async () => {
  await rm(home, { recursive: true, force: true });
});

afterAll(async () => {
  await rm(folder, { recursive: true, force: true });
});

describe('kiosk-ssh-keys', () => {
  it("adds GitHub's keys after the ones Imager put there", async () => {
    await writeFile(authorizedKeys, keys.imager);
    expect((await run(keys.first)).status).toBe(0);
    const written = await readFile(authorizedKeys, 'utf8');
    expect(written.startsWith(keys.imager)).toBe(true);
    expect(written).toContain(keys.first);
  });

  it("replaces only GitHub's keys the next time", async () => {
    await writeFile(authorizedKeys, keys.imager);
    await run(keys.first);
    expect((await run(keys.second)).status).toBe(0);
    const written = await readFile(authorizedKeys, 'utf8');
    expect(written).toContain(keys.imager);
    expect(written).toContain(keys.second);
    expect(written).not.toContain(keys.first);
  });

  it('writes the keys when there were none', async () => {
    expect((await run(keys.first.trimEnd())).status).toBe(0);
    const written = await readFile(authorizedKeys, 'utf8');
    expect(written).toContain(keys.first);
    expect(written.endsWith('\n')).toBe(true);
  });

  it.each([
    ['an empty answer', ''],
    ['an answer with no key in it', '<html><body>Sign in to the network</body></html>\n'],
    ['a failed download', undefined]
  ])('keeps the keys there are after %s', async (_name, body) => {
    await writeFile(authorizedKeys, keys.imager);
    await run(keys.first);
    const before = await readFile(authorizedKeys, 'utf8');
    expect((await run(body)).status).not.toBe(0);
    expect(await readFile(authorizedKeys, 'utf8')).toBe(before);
  });
});
