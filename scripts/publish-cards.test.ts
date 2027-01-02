// @vitest-environment node
// Runs scripts/ci/publish-cards.sh with stand-ins for gh, which answers as GitHub does and notes what it was asked, for
// curl, which asks GitHub for the latest release, and for sleep, which takes no time.
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

const folder = mkdtempSync(path.join(tmpdir(), 'publish-cards-'));
const bin = path.join(folder, 'bin');
const asked = path.join(folder, 'asked');
const latest = path.join(folder, 'latest');
const cards = path.join(folder, 'card');
const script = path.join(import.meta.dirname, 'ci/publish-cards.sh');

const LIST = 'the-max-mix.rpi-imager-manifest';
const CARD = 'the-max-mix-v1.2.3.img.zst';
const OLD = ['the-max-mix-v1.2.2.img.zst', 'the-max-mix-v1.2.2-some-screen.img.zst'];
const DOWNLOADS = 'https://github.com/someone/the-max-mix/releases/download/flash-image';

/**
 * Publishes v1.2.3's cards, with GitHub's latest release at the start, after the first wait and once a card is up, when
 * those are others.
 */
function publish({
  hasRelease = true,
  hasToken = true,
  isUploadFailing = false,
  now = 'v1.2.3',
  afterWait = '',
  rollback = ''
} = {}) {
  writeFileSync(latest, now);
  const { status, stderr } = spawnSync('/bin/bash', [script, 'v1.2.3', '0123abc', cards], {
    cwd: path.join(import.meta.dirname, '..'),
    encoding: 'utf8',
    env: {
      PATH: `${bin}:${process.env['PATH'] ?? ''}`,
      GH_REPO: 'someone/the-max-mix',
      ASKED: asked,
      LATEST: latest,
      AFTER_WAIT: afterWait,
      ROLLBACK: rollback,
      HAS_RELEASE: String(hasRelease),
      FAILING: String(isUploadFailing),
      ASSETS: [...(hasRelease ? OLD : []), CARD, LIST].join('\n'),
      ...(hasToken && { GH_TOKEN: 'the-github-token' })
    }
  });
  return { status, stderr };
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

const list = (url: string) =>
  JSON.stringify({ os_list: [{ description: 'THE MAX MIX kiosk v1.2.3. Updates itself.', url }] });

beforeAll(() => {
  mkdirSync(bin);
  const gh = String.raw`#!/usr/bin/env bash
printf '%s\n' "$*" >> "$ASKED"
case "$1 $2" in
  'release view')
    [[ $HAS_RELEASE == true ]] || grep -q '^release create' "$ASKED" || exit 1
    if [[ " $* " == *' --json '* ]]; then printf '%s\n' "$ASSETS"; fi
    ;;
  'release upload')
    if [[ -n $ROLLBACK ]]; then printf %s "$ROLLBACK" > "$LATEST"; fi
    [[ $FAILING != true ]]
    ;;
esac
`;
  writeFileSync(path.join(bin, 'gh'), gh);
  const curl = 'printf "https://github.com/someone/the-max-mix/releases/tag/%s" "$(< "$LATEST")"';
  writeFileSync(path.join(bin, 'curl'), `#!/usr/bin/env bash\n${curl}\n`);
  writeFileSync(path.join(bin, 'timeout'), '#!/usr/bin/env bash\nshift 2\nexec "$@"\n');
  const sleep = 'if [[ -n $AFTER_WAIT ]]; then printf %s "$AFTER_WAIT" > "$LATEST"; fi';
  writeFileSync(path.join(bin, 'sleep'), `#!/usr/bin/env bash\n${sleep}\n`);
  for (const name of ['gh', 'curl', 'timeout', 'sleep']) {
    chmodSync(path.join(bin, name), 0o755);
  }
});

beforeEach(() => {
  rmSync(asked, { force: true });
  rmSync(cards, { recursive: true, force: true });
  mkdirSync(cards);
  writeFileSync(path.join(cards, CARD), 'the card');
  writeFileSync(path.join(cards, LIST), list(`${DOWNLOADS}/${CARD}`));
});

afterAll(() => rm(folder, { recursive: true, force: true }));

describe('publish-cards', () => {
  it('puts the card up, then the list that names it, and only then takes the old cards away', () => {
    const { status, stderr } = publish();
    expect(stderr).toBe('');
    expect(status).toBe(0);
    const card = at(`release upload flash-image ${CARD} --clobber`);
    const named = at(`release upload flash-image ${LIST} --clobber`);
    expect(card).toBeLessThan(named);
    for (const old of OLD) {
      expect(at(`release delete-asset flash-image ${old} --yes`)).toBeGreaterThan(named);
    }
    expect(calls().some(call => call.startsWith(`release delete-asset flash-image ${CARD}`))).toBe(false);
  });

  it('keeps the release a pre-release, so that it is never the latest', () => {
    publish();
    const edits = calls().filter(call => call.startsWith('release edit'));
    expect(edits).toEqual([expect.stringMatching(/^release edit flash-image --prerelease --latest=false --notes /)]);
  });

  it('makes the release when it is not there yet', () => {
    expect(publish({ hasRelease: false }).status).toBe(0);
    const made = at('release create flash-image --target 0123abc --prerelease --latest=false');
    expect(made).toBeLessThan(at(`release upload flash-image ${CARD}`));
  });

  it('leaves the list and the old cards when a card does not go up', () => {
    expect(publish({ isUploadFailing: true }).status).not.toBe(0);
    expect(calls().some(call => call.includes(LIST) || call.startsWith('release delete-asset'))).toBe(false);
  });

  it.each([
    ['a newer release is out, as when an older promotion is run again', 'v1.2.4'],
    ['the Pis were rolled back', 'v1.2.2']
  ])('changes nothing once %s', (_what, now) => {
    const { status, stderr } = publish({ now });
    expect(status).not.toBe(0);
    expect(stderr).toContain(`The latest release is ${now}, not v1.2.3`);
    expect(calls()).toEqual([]);
  });

  it('waits for GitHub to name the release that was just published', () => {
    const { status, stderr } = publish({ now: 'v1.2.2', afterWait: 'v1.2.3' });
    expect(stderr).toBe('');
    expect(status).toBe(0);
    at(`release upload flash-image ${LIST} --clobber`);
  });

  it('leaves the list and the old cards when the Pis are rolled back while the card goes up', () => {
    const { status, stderr } = publish({ rollback: 'v1.2.2' });
    expect(status).not.toBe(0);
    expect(stderr).toContain('The latest release is v1.2.2, not v1.2.3');
    expect(calls().some(call => call.includes(LIST) || /^release (edit|delete-asset)/.test(call))).toBe(false);
  });

  it.each([
    ['a card from somewhere else, as a check’s list does', `https://example.com/${CARD}`],
    ['a card that is not there', `${DOWNLOADS}/the-max-mix-v1.2.2.img.zst`]
  ])('asks GitHub nothing when the list names %s', (_what, url) => {
    writeFileSync(path.join(cards, LIST), list(url));
    const { status, stderr } = publish();
    expect(status).not.toBe(0);
    expect(stderr).toContain(url);
    expect(calls()).toEqual([]);
  });

  it('asks GitHub nothing without the token', () => {
    expect(publish({ hasToken: false }).status).not.toBe(0);
    expect(calls()).toEqual([]);
  });
});
