// @vitest-environment node
// Runs scripts/ci/publish-release.sh with a stand-in for gh, which answers as GitHub does and notes what it was asked.
// cspell:ignore sigstore
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

const folder = mkdtempSync(path.join(tmpdir(), 'publish-release-'));
const bin = path.join(folder, 'bin');
const asked = path.join(folder, 'asked');
const named = path.join(folder, 'named');
const out = path.join(folder, 'out');
const wizard = path.join(folder, 'wizard.tar.gz');
const script = path.join(import.meta.dirname, 'ci/publish-release.sh');

const TAG = 'v1.2.3-beta';
const KINDS = ['raucb', 'app.tar.gz', 'app.json', 'app.json.sig'];

/** What GitHub has before the run, and what the job has. */
interface Github {
  /** The files on the tag's release; no release when left out. */
  assets?: string[];
  /** The latest release's tag; none when left out. */
  latest?: string;
  /** The newest stable release. */
  stable?: string;
  hasChannel?: boolean;
  hasToken?: boolean;
  tag?: string;
}

function publish(github: Github = {}) {
  const { status, stdout, stderr } = spawnSync('/bin/bash', [script, github.tag ?? TAG, out, wizard], {
    cwd: path.join(import.meta.dirname, '..'),
    encoding: 'utf8',
    env: {
      PATH: `${bin}:${process.env['PATH'] ?? ''}`,
      GH_REPO: 'someone/the-max-mix',
      ASKED: asked,
      NAMED: named,
      HAS_RELEASE: String(github.assets !== undefined),
      ASSETS: (github.assets ?? []).join('\n'),
      LATEST: github.latest ?? '',
      STABLE: github.stable ?? '',
      CHANNEL: String(github.hasChannel ?? true),
      ...((github.hasToken ?? true) && { GH_TOKEN: 'the-github-token' })
    }
  });
  return { status, stdout: stdout.trim(), stderr };
}

/** What gh was asked, a call a line, with the folders of the files left out. */
const calls = () =>
  (existsSync(asked) ? readFileSync(asked, 'utf8') : '')
    .trim()
    .split('\n')
    .filter(Boolean)
    .map(call => call.replaceAll(/(^|\s)\/\S*\//g, '$1'));

const at = (call: string) => {
  const index = calls().findIndex(line => line.startsWith(call));
  expect(index, call).not.toBe(-1);
  return index;
};

beforeAll(() => {
  mkdirSync(bin);
  const gh = String.raw`#!/usr/bin/env bash
printf '%s\n' "$*" >> "$ASKED"
case "$1 $2" in
  'release view')
    if [[ $3 == beta ]]; then [[ $CHANNEL == true ]]; exit; fi
    [[ $HAS_RELEASE == true ]] || exit 1
    if [[ " $* " == *' --json '* ]]; then printf '%s\n' "$ASSETS"; fi
    ;;
  'release list') echo "$STABLE" ;;
  'release upload')
    for file in "$@"; do
      if [[ $file == */bundle.txt ]]; then cat "$file" >> "$NAMED"; fi
    done
    ;;
  api\ *)
    case "$*" in
      *releases/latest*) [[ -n $LATEST ]] || exit 1; echo "$LATEST" ;;
      *commits/*) echo 0123abc ;;
      *git/ref/tags/*) [[ $CHANNEL == true ]] ;;
    esac
    ;;
esac
`;
  writeFileSync(path.join(bin, 'gh'), gh);
  // The build's files are root's on the runner, and the upload stops a slow one: neither matters here.
  writeFileSync(path.join(bin, 'sudo'), '#!/usr/bin/env bash\nexec "$@"\n');
  writeFileSync(path.join(bin, 'timeout'), '#!/usr/bin/env bash\nshift 2\nexec "$@"\n');
  for (const name of ['gh', 'sudo', 'timeout']) {
    chmodSync(path.join(bin, name), 0o755);
  }
});

beforeEach(() => {
  rmSync(asked, { force: true });
  rmSync(named, { force: true });
  rmSync(out, { recursive: true, force: true });
  mkdirSync(out);
  for (const kind of KINDS) {
    writeFileSync(path.join(out, `the-max-mix.${kind}`), kind);
  }
  writeFileSync(wizard, 'the wizard');
  writeFileSync(`${wizard}.sigstore.json`, '{}');
});

afterAll(() => rm(folder, { recursive: true, force: true }));

describe('publish-release', () => {
  it('makes the pre-release from the tag, with notes, when there is none', () => {
    const { status, stderr } = publish();
    expect(stderr).toBe('');
    expect(status).toBe(0);
    expect(calls()).toContain(
      `release create ${TAG} --verify-tag --generate-notes --prerelease --latest=false --title ${TAG}`
    );
  });

  it('takes over a release that a stopped run left without a bundle.txt', () => {
    const { status } = publish({ assets: [`the-max-mix-${TAG}.raucb`] });
    expect(status).toBe(0);
    expect(calls()).toContain(`release edit ${TAG} --draft=false --prerelease --latest=false`);
    expect(calls().some(call => call.startsWith('release create'))).toBe(false);
  });

  it('uploads the bundle and the app under the tag’s name', () => {
    publish();
    for (const kind of KINDS) {
      expect(calls()).toContain(`release upload ${TAG} the-max-mix-${TAG}.${kind} --clobber`);
    }
  });

  it('puts the wizard and its signature up before bundle.txt, and the channel last', () => {
    publish();
    const bundle = at(`release upload ${TAG} the-max-mix-${TAG}.raucb`);
    const wizardUp = at(`release upload ${TAG} wizard-${TAG}.tar.gz wizard-${TAG}.tar.gz.sigstore.json --clobber`);
    const complete = at(`release upload ${TAG} bundle.txt --clobber`);
    const channel = at('release upload beta bundle.txt --clobber');
    expect(bundle).toBeLessThan(wizardUp);
    expect(wizardUp).toBeLessThan(complete);
    expect(complete).toBeLessThan(channel);
  });

  it('names the bundle in bundle.txt, for the release and for the channel', () => {
    publish();
    const url = `https://github.com/someone/the-max-mix/releases/download/${TAG}/the-max-mix-${TAG}.raucb\n`;
    expect(readFileSync(named, 'utf8')).toBe(url + url);
  });

  it("moves the channel's tag to the release's commit", () => {
    publish();
    expect(calls()).toContain(
      'api --method PATCH repos/someone/the-max-mix/git/refs/tags/beta -f sha=0123abc -F force=true'
    );
  });

  it('makes the channel when it is not there yet', () => {
    publish({ hasChannel: false });
    expect(calls()).toContain('api repos/someone/the-max-mix/git/refs -f ref=refs/tags/beta -f sha=0123abc');
    expect(calls().some(call => call.startsWith('release create beta --prerelease --latest=false'))).toBe(true);
  });

  it('leaves a stable release that is the latest as it is', () => {
    publish({ latest: 'v1.2.2', stable: 'v1.2.2' });
    expect(calls().some(call => call.endsWith('--latest'))).toBe(false);
  });

  it('makes the newest stable release the latest when the latest is not a stable one', () => {
    publish({ latest: 'v1.2.2-beta', stable: 'v1.2.1' });
    expect(calls()).toContain('release edit v1.2.1 --latest');
  });

  it('leaves a release that is complete as it is', () => {
    const { status, stderr } = publish({ assets: [`the-max-mix-${TAG}.raucb`, 'bundle.txt'] });
    expect(status).not.toBe(0);
    expect(stderr).toContain('already released');
    expect(calls().some(call => /^release (upload|edit|create)|^api --method/.test(call))).toBe(false);
  });

  it.each([
    ['a stable tag', { tag: 'v1.2.3' }],
    ['a tag that is no release', { tag: 'beta' }],
    ['a job without the token', { hasToken: false }]
  ])('asks GitHub nothing for %s', (_what, github) => {
    expect(publish(github).status).not.toBe(0);
    expect(calls()).toEqual([]);
  });

  it('asks GitHub nothing when the wizard has no signature', () => {
    rmSync(`${wizard}.sigstore.json`);
    expect(publish().status).not.toBe(0);
    expect(calls()).toEqual([]);
  });

  it('fails, and names no bundle, when a file does not go up', () => {
    rmSync(path.join(out, 'the-max-mix.raucb'));
    expect(publish().status).not.toBe(0);
    expect(existsSync(named)).toBe(false);
  });

  it('never has the token in a command line', () => {
    publish();
    expect(readFileSync(asked, 'utf8')).not.toContain('the-github-token');
  });
});
