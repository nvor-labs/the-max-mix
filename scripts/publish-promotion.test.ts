// @vitest-environment node
// Runs scripts/ci/publish-promotion.sh with stand-ins for gh, which answers as GitHub does and notes what it was asked,
// for curl, which asks GitHub for the latest release, and for cosign.
// cspell:ignore cosign sigstore
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

const folder = mkdtempSync(path.join(tmpdir(), 'publish-promotion-'));
const bin = path.join(folder, 'bin');
const asked = path.join(folder, 'asked');
const named = path.join(folder, 'named');
const latest = path.join(folder, 'latest');
const out = path.join(folder, 'out');
const script = path.join(import.meta.dirname, 'ci/publish-promotion.sh');

const BETA = 'v1.2.3-beta.2';
const STABLE = 'v1.2.3';
const COMMIT = '0123456789abcdef0123456789abcdef01234567';
const KINDS = ['raucb', 'app.tar.gz', 'app.json', 'app.json.sig'];
const WIZARD = [`wizard-${BETA}.tar.gz`, `wizard-${BETA}.tar.gz.sigstore.json`];

/** What GitHub has before the run, and what the job has. */
interface Github {
  /** The stable release, and the files on it; none when left out. */
  release?: { isDraft: boolean; assets: string[] };
  /** The newest stable release before this one. */
  previous?: string;
  /** The latest release, which the Pis run: when the promotion started, and now. */
  latest?: { before: string; now: string };
  /** The release that someone takes the Pis back to while the files go up. */
  rollback?: string;
  /** The beta release's files. */
  beta?: string[];
  /** The beta that the wizard on the beta release was signed for. */
  wizardOf?: string;
  hasToken?: boolean;
  tag?: string;
}

function publish(github: Github = {}) {
  const { before, now } = github.latest ?? { before: 'v1.2.0', now: 'v1.2.0' };
  writeFileSync(latest, now);
  const { status, stdout, stderr } = spawnSync('/bin/bash', [script, github.tag ?? BETA, before, COMMIT, out], {
    cwd: path.join(import.meta.dirname, '..'),
    encoding: 'utf8',
    env: {
      PATH: `${bin}:${process.env['PATH'] ?? ''}`,
      GH_REPO: 'someone/the-max-mix',
      ASKED: asked,
      NAMED: named,
      LATEST: latest,
      ROLLBACK: github.rollback ?? '',
      RELEASE: github.release ? JSON.stringify(github.release) : '',
      PREVIOUS: github.previous ?? '',
      ASSETS: (github.beta ?? WIZARD).join('\n'),
      SIGNER: `https://gitlab.com/vorkinn-group/the-max-mix//.gitlab-ci.yml@refs/tags/${github.wizardOf ?? BETA}`,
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

/** The calls that change something on GitHub. */
const changes = () => calls().filter(call => /^release (upload|edit|create)|^api /.test(call));

beforeAll(() => {
  mkdirSync(bin);
  const gh = String.raw`#!/usr/bin/env bash
printf '%s\n' "$*" >> "$ASKED"
case "$1 $2" in
  'release view')
    if [[ $3 == *-beta* ]]; then printf '%s\n' "$ASSETS"; exit; fi
    [[ -n $RELEASE ]] || exit 1
    jq --raw-output "$7" <<< "$(jq '.assets |= map({name: .})' <<< "$RELEASE")"
    ;;
  'release list') echo "$PREVIOUS" ;;
  'release download')
    while (($#)); do
      if [[ $1 == --output ]]; then echo "the beta's" > "$2"; fi
      shift
    done
    ;;
  'release upload')
    for file in "$@"; do
      if [[ $file == /* && ! -f $file ]]; then echo "no $file" >&2; exit 1; fi
      if [[ $file == */bundle.txt ]]; then cat "$file" >> "$NAMED"; fi
    done
    if [[ -n $ROLLBACK ]]; then printf %s "$ROLLBACK" > "$LATEST"; fi
    ;;
  'release edit')
    # The latest release stops being it as a draft, and the one before it is the latest again.
    if [[ $* == "release edit $(< "$LATEST") --draft" ]]; then printf %s v1.2.0 > "$LATEST"; fi
    ;;
esac
`;
  writeFileSync(path.join(bin, 'gh'), gh);
  const curl = 'printf "https://github.com/someone/the-max-mix/releases/tag/%s" "$(< "$LATEST")"';
  writeFileSync(path.join(bin, 'curl'), `#!/usr/bin/env bash\n${curl}\n`);
  // A good signature, of the one in $SIGNER: cosign takes it only from who it is told to expect.
  const cosign = `#!/usr/bin/env bash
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
  // The build's files are root's on the runner, and the upload stops a slow one: neither matters here.
  writeFileSync(path.join(bin, 'sudo'), '#!/usr/bin/env bash\nexec "$@"\n');
  writeFileSync(path.join(bin, 'timeout'), '#!/usr/bin/env bash\nshift 2\nexec "$@"\n');
  for (const name of ['gh', 'curl', 'cosign', 'sudo', 'timeout']) {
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
  writeFileSync(path.join(out, 'the-max-mix.app.json'), JSON.stringify({ version: `${STABLE}+${COMMIT}` }));
});

afterAll(() => rm(folder, { recursive: true, force: true }));

describe('publish-promotion', () => {
  it('makes a draft release of the tag, with notes since the one before', () => {
    const { status, stderr } = publish({ previous: 'v1.2.0' });
    expect(stderr).toBe('');
    expect(status).toBe(0);
    const draft = `release create ${STABLE} --draft --verify-tag --title ${STABLE} --generate-notes`;
    expect(changes()[0]).toBe(`${draft} --notes-start-tag v1.2.0`);
  });

  it('makes the first stable release too, with no release before it', () => {
    expect(publish().status).toBe(0);
    expect(calls()).toContain(`release create ${STABLE} --draft --verify-tag --title ${STABLE} --generate-notes`);
  });

  it('publishes the release as the latest only when everything is on it', () => {
    publish();
    for (const kind of KINDS) {
      expect(calls()).toContain(`release upload ${STABLE} the-max-mix-${STABLE}.${kind} --clobber`);
    }
    at(`release upload ${STABLE} wizard-${STABLE}.tar.gz wizard-${STABLE}.tar.gz.sigstore.json --clobber`);
    at(`release upload ${STABLE} bundle.txt --clobber`);
    expect(changes().at(-1)).toBe(`release edit ${STABLE} --draft=false --latest`);
  });

  it('names the bundle in bundle.txt', () => {
    publish();
    expect(readFileSync(named, 'utf8')).toBe(
      `https://github.com/someone/the-max-mix/releases/download/${STABLE}/the-max-mix-${STABLE}.raucb\n`
    );
  });

  it.each([
    ['a draft that a stopped run left', { isDraft: true, assets: [] }],
    ['a draft that holds everything', { isDraft: true, assets: ['bundle.txt'] }]
  ])('finishes %s', (_what, release) => {
    const { status } = publish({ release });
    expect(status).toBe(0);
    expect(calls().some(call => call.startsWith('release create'))).toBe(false);
    expect(changes().at(-1)).toBe(`release edit ${STABLE} --draft=false --latest`);
  });

  it('makes a release that was made by hand with the tag a draft until everything is on it', () => {
    expect(publish({ release: { isDraft: false, assets: [] } }).status).toBe(0);
    expect(changes()[0]).toBe(`release edit ${STABLE} --draft`);
    expect(changes().at(-1)).toBe(`release edit ${STABLE} --draft=false --latest`);
  });

  it.each([
    ['as it was made', { isDraft: false, assets: [] }, STABLE],
    ['as a draft that a stopped run made of it', { isDraft: true, assets: [] }, 'v1.2.0']
  ])('publishes a release made by hand with the tag, which was the latest itself, %s', (_what, release, now) => {
    const { status, stderr } = publish({ release, latest: { before: STABLE, now } });
    expect(stderr).toBe('');
    expect(status).toBe(0);
    expect(changes().at(-1)).toBe(`release edit ${STABLE} --draft=false --latest`);
  });

  it.each([
    ['before the job ran', { latest: { before: 'v1.2.0', now: 'v1.1.0' } }],
    ['while the files went up', { rollback: 'v1.1.0' }],
    [
      'while the files of one made by hand went up',
      { release: { isDraft: false, assets: [] }, latest: { before: STABLE, now: STABLE }, rollback: 'v1.1.0' }
    ]
  ] satisfies [string, Github][])('leaves the release a draft when the Pis were rolled back %s', (_what, github) => {
    const { status, stderr } = publish(github);
    expect(status).not.toBe(0);
    expect(stderr).toContain('The latest release is v1.1.0, and was v1.2.0 when this promotion started');
    expect(changes().at(-1)).toBe(`release upload ${STABLE} bundle.txt --clobber`);
  });

  it('finishes when the job is run again, with its files renamed', () => {
    publish();
    rmSync(asked);
    expect(publish({ release: { isDraft: true, assets: [] } }).status).toBe(0);
  });

  it.each([
    ['is out already', { release: { isDraft: false, assets: ['bundle.txt'] } }, 'is out already'],
    [
      'is out, and was taken from the Pis by renaming its bundle.txt',
      { release: { isDraft: false, assets: ['not_bundle.txt', `the-max-mix-${STABLE}.raucb`] } },
      'is out already'
    ],
    ['has a beta with no wizard', { beta: ['bundle.txt'] }, 'has no wizard'],
    ['has a beta whose wizard GitLab did not sign', { beta: WIZARD.slice(0, 1) }, 'has no wizard'],
    ['has another beta’s wizard under its beta’s name, signed for that one', { wizardOf: 'v1.2.3-beta.3' }, '']
  ] satisfies [string, Github, string][])('changes nothing for a release that %s', (_what, github, message) => {
    const { status, stderr } = publish(github);
    expect(status).not.toBe(0);
    expect(stderr).toContain(message);
    expect(changes()).toEqual([]);
  });

  it('changes nothing for a bundle that was made from another commit', () => {
    writeFileSync(path.join(out, 'the-max-mix.app.json'), JSON.stringify({ version: `${STABLE}+${'f'.repeat(40)}` }));
    const { status, stderr } = publish();
    expect(status).not.toBe(0);
    expect(stderr).toContain(`not ${STABLE} from ${BETA}`);
    expect(changes()).toEqual([]);
  });

  it.each([
    ['a stable tag', { tag: STABLE }],
    ['a tag that is no release', { tag: 'beta' }],
    ['a job without the token', { hasToken: false }]
  ])('asks GitHub nothing for %s', (_what, github) => {
    expect(publish(github).status).not.toBe(0);
    expect(calls()).toEqual([]);
  });

  it('leaves a draft when a file does not go up', () => {
    rmSync(path.join(out, 'the-max-mix.raucb'));
    expect(publish().status).not.toBe(0);
    expect(calls().some(call => call.startsWith('release edit'))).toBe(false);
  });

  it('never has the token in a command line', () => {
    publish();
    expect(readFileSync(asked, 'utf8')).not.toContain('the-github-token');
  });
});
