// Writes the Markdown of the pull request comment that shows the Playwright screenshots, so a UI change can be seen on
// the PR without downloading the report. The Tests workflow copies the screenshots from e2e/test-results to the
// gh-pages branch first, with the visual tests' from .vitest/attachments, and passes, in the environment:
//   SHOTS_DIR        the copied PNGs (Playwright's <test>/<name>-expected|actual|diff.png)
//   SHOTS_URL        where SHOTS_DIR is served from
//   VISUAL_DIR       the visual tests' copied PNGs (vitest.config.ts): <test's folder>/<test>/<name>-actual|diff.png for
//                    a screenshot that differs from its baseline, and <name>-reference.png, the new image, for one that
//                    has none yet
//   VISUAL_URL       where VISUAL_DIR is served from
//   REPORT_URL       the Playwright HTML report (no traces: dispatch e2e.yml for a traced run) on GitHub Pages
//   BASELINES_FILE   the PR's changes to baselines, one "<status> <path>" per line (GitHub's file statuses): the e2e
//                    tests' under e2e/screenshots, and the visual tests' in __screenshots__ beside each test
//   CHANGED_FILES_FILE   every file the PR changes, one path per line; RESULTS_FILE  Playwright's JSON report (together
//                    they give the "Tests for this change" section, see e2e-tests-section.ts)
//   REPO, BASE_SHA, HEAD_SHA, E2E_RESULT, RUN_URL
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { readTests, testsSection } from './e2e-tests-section.ts';

const MARKER = '<!-- playwright-screenshots -->';

const env = (name: string) => process.env[name] ?? '';
const image = (alt: string, url: string) => `<a href="${url}"><img src="${url}" alt="${alt}" width="300"></a>`;
const raw = (sha: string, file: string) => `https://raw.githubusercontent.com/${env('REPO')}/${sha}/${file}`;

/** A screenshot that doesn't match its baseline, and its images, each empty where there is none. */
interface Mismatch {
  title: string;
  baseline: string;
  actual: string;
  diff: string;
}

/** The PNGs in `dir` named <shot>-<kind>.png, one of `kinds`, by shot, with the kinds each has. */
function shotsIn(dir: string, kinds: readonly string[]): Map<string, Set<string>> {
  const shots = new Map<string, Set<string>>();
  if (!dir || !existsSync(dir)) return shots;
  const files = readdirSync(dir, { recursive: true, encoding: 'utf8' });
  const sorted = files.toSorted((a, b) => a.localeCompare(b));
  for (const file of sorted) {
    const match = /^(.+)-([a-z]+)\.png$/.exec(file);
    if (!match?.[1] || !match[2] || !kinds.includes(match[2])) continue;
    const found = shots.get(match[1]) ?? new Set<string>();
    found.add(match[2]);
    shots.set(match[1], found);
  }
  return shots;
}

/** The e2e tests' mismatches, whose baseline (expected), actual and diff images Playwright writes side by side. */
function e2eMismatches(): Mismatch[] {
  return [...shotsIn(env('SHOTS_DIR'), ['expected', 'actual', 'diff'])].map(([shot, kinds]) => {
    const cell = (kind: string) => (kinds.has(kind) ? image(kind, `${env('SHOTS_URL')}/${shot}-${kind}.png`) : '');
    // <test>/<name>, where the name may have folders of its own.
    const slash = shot.indexOf('/');
    const test = shot.slice(0, slash);
    const name = shot.slice(slash + 1);
    return { title: `${name} (${test})`, baseline: cell('expected'), actual: cell('actual'), diff: cell('diff') };
  });
}

/**
 * The visual tests' mismatches. Their baseline is the one in __screenshots__ beside the test, at the PR's head; a
 * screenshot with none yet has its new image, which is the one to commit, in the baseline's place.
 */
function visualMismatches(): Mismatch[] {
  return [...shotsIn(env('VISUAL_DIR'), ['actual', 'diff', 'reference'])].map(([shot, kinds]) => {
    const cell = (kind: string) => (kinds.has(kind) ? image(kind, `${env('VISUAL_URL')}/${shot}-${kind}.png`) : '');
    // <test's folder>/<test>/<name>
    const test = path.posix.dirname(shot);
    const name = path.posix.basename(shot);
    const file = path.posix.basename(test);
    const baseline = `${path.posix.dirname(test)}/__screenshots__/${file}/${name}.png`;
    return {
      title: `${name} (${file})`,
      baseline: kinds.has('reference') ? '' : image('expected', raw(env('HEAD_SHA'), baseline)),
      actual: cell('actual') || cell('reference'),
      diff: cell('diff')
    };
  });
}

const mismatchTable = ({ title, baseline, actual, diff }: Mismatch) => [
  `**${title}**`,
  '',
  '| Baseline | This PR | Difference |',
  '|---|---|---|',
  `| ${baseline || 'none yet'} | ${actual} | ${diff} |`,
  ''
];

function baselineChanges(): string[] {
  const lines = readFileSync(env('BASELINES_FILE'), 'utf8').split('\n').filter(Boolean);
  return lines.flatMap(line => {
    const [status = '', file = ''] = line.split(' ', 2);
    const before = status === 'added' ? 'new' : image('before', raw(env('BASE_SHA'), file));
    const after = status === 'removed' ? 'removed' : image('after', raw(env('HEAD_SHA'), file));
    // e2e/screenshots/<test>/<name>.png, or <test's folder>/__screenshots__/<test>/<name>.png
    const name = file.replace(/^e2e\/screenshots\/|^.*\/__screenshots__\//, '');
    return [`**${name}**`, '', '| Before | After |', '|---|---|', `| ${before} | ${after} |`, ''];
  });
}

function testsForThisChange(): string[] {
  if (!env('CHANGED_FILES_FILE') || !env('RESULTS_FILE')) return [];
  try {
    const report = JSON.parse(readFileSync(env('RESULTS_FILE'), 'utf8')) as Parameters<typeof readTests>[0];
    const tests = readTests(report);
    const files = readFileSync(env('CHANGED_FILES_FILE'), 'utf8').split('\n').filter(Boolean);
    return testsSection({ files, tests, reportUrl: env('REPORT_URL') });
  } catch {
    return ['#### Tests for this change', '', 'The test results could not be read; the full report has them.', ''];
  }
}

const failed = [...e2eMismatches(), ...visualMismatches()].flatMap(mismatch => mismatchTable(mismatch));
const changed = baselineChanges();
const summary =
  env('E2E_RESULT') === 'success'
    ? 'The end-to-end tests passed.'
    : `The end-to-end tests failed ([run](${env('RUN_URL')})).`;
const body = [
  MARKER,
  '### Browser tests',
  '',
  `${summary} [Open the full report](${env('REPORT_URL')}) for every test. It has no traces: for a report that traces every test, run the E2E workflow on this branch.`,
  '',
  ...testsForThisChange(),
  '#### Screenshots',
  '',
  ...(failed.length > 0
    ? [
        "#### Screens that don't match their baseline",
        '',
        'To commit the new images as the baselines, add the `accept-screenshots` label.',
        '',
        ...failed
      ]
    : ['No screen differs from its baseline.', '']),
  ...(changed.length > 0 ? ['#### Baselines this PR changes', '', ...changed] : [])
];
console.log(body.join('\n'));
