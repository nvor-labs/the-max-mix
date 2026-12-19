// The checks for the image's lists (image/packages.txt, image/persist.list, image/units.txt, image/screens.json), which
// the image build reads, and for what image/rootfs's own files name. Each check takes the files' text and returns its
// problems, one message each, or none.
// check-image.ts runs them in CI; this file only parses.
import path from 'node:path';

interface Line {
  /** 1-based, for messages. */
  number: number;
  words: string[];
}

/** The lines that say something: no blank lines, and # starts a comment. */
function meaningfulLines(text: string): Line[] {
  return text
    .split('\n')
    .map((raw, index) => ({ number: index + 1, words: raw.replace(/#.*/, '').trim().split(/\s+/).filter(Boolean) }))
    .filter(line => line.words.length > 0);
}

// Debian's rule for a package name: lower case letters, digits and + - . only, at least two long, starting with a letter
// or digit.
const PACKAGE = /^[a-z0-9][a-z0-9+.-]+$/;

export function checkPackages(text: string): string[] {
  const problems: string[] = [];
  const seen = new Map<string, number>();
  for (const { number, words } of meaningfulLines(text)) {
    if (words.length !== 1) {
      problems.push(`line ${number}: one package a line, not "${words.join(' ')}"`);
      continue;
    }
    const [entry = ''] = words;
    const name = entry.replace(/^-/, '');
    if (!PACKAGE.test(name)) {
      problems.push(`line ${number}: "${entry}" is not a package name`);
    } else if (seen.has(name)) {
      problems.push(`line ${number}: ${name} is already on line ${seen.get(name)}`);
    } else {
      seen.set(name, number);
    }
  }
  return problems;
}

// Paths the kernel or systemd own, or /data itself: binding over them would hide what they hold.
const SYSTEM_OWNED = ['/data', '/dev', '/proc', '/run', '/sys', '/tmp'];

const isWithin = (inner: string, outer: string) => inner === outer || inner.startsWith(`${outer}/`);

interface PersistEntry {
  number: number;
  target: string;
  source: string;
}

const isPlainTarget = (target: string) =>
  target !== '/' && target.startsWith('/') && !target.endsWith('/') && path.posix.normalize(target) === target;

const isPlainSource = (source: string) =>
  source !== '.' &&
  !source.startsWith('/') &&
  !source.endsWith('/') &&
  !source.split('/').includes('..') &&
  path.posix.normalize(source) === source;

function persistLineProblems({ number, target, source }: PersistEntry, kind: string | undefined): string[] {
  const problems: string[] = [];
  if (kind !== 'dir' && kind !== 'file') {
    problems.push(`line ${number}: the kind is dir or file, not "${kind}"`);
  }
  if (!isPlainTarget(target)) {
    problems.push(`line ${number}: "${target}" is not a plain absolute path`);
  } else if (SYSTEM_OWNED.some(outer => isWithin(target, outer))) {
    problems.push(`line ${number}: ${target} cannot be kept on /data`);
  }
  if (!isPlainSource(source)) {
    problems.push(`line ${number}: "${source}" is not a plain path under /data`);
  }
  return problems;
}

const doesOverlap = (a: string, b: string) => isWithin(a, b) || isWithin(b, a);

// Two lines for one place, or one inside the other: which bind mount wins would depend on their order.
function overlapProblems(entries: PersistEntry[]): string[] {
  return entries.flatMap((entry, index) =>
    entries
      .slice(0, index)
      .flatMap(earlier => [
        ...(doesOverlap(entry.target, earlier.target)
          ? [`line ${entry.number}: ${entry.target} overlaps ${earlier.target} on line ${earlier.number}`]
          : []),
        ...(doesOverlap(entry.source, earlier.source)
          ? [`line ${entry.number}: ${entry.source} overlaps ${earlier.source} on line ${earlier.number}`]
          : [])
      ])
  );
}

export function checkPersistList(text: string): string[] {
  const problems: string[] = [];
  const entries: PersistEntry[] = [];
  for (const { number, words } of meaningfulLines(text)) {
    const [kind, target = '', source = ''] = words;
    if (words.length === 3) {
      const entry = { number, target, source };
      problems.push(...persistLineProblems(entry, kind));
      entries.push(entry);
    } else {
      problems.push(`line ${number}: expected KIND PATH SOURCE, got "${words.join(' ')}"`);
    }
  }
  return [...problems, ...overlapProblems(entries)];
}

/** A unit file in the image's rootfs (etc/systemd/system or etc/systemd/user), and whether it can be enabled. */
export interface RootfsUnit {
  name: string;
  scope: 'system' | 'user';
  hasInstall: boolean;
}

const UNIT_TYPES = new Set(['.service', '.socket', '.timer', '.mount', '.automount', '.path', '.target', '.swap']);
const ACTIONS = ['enable', 'enable-global', 'mask'];

// systemd's unit name characters, with at most one @ (a template's instance).
const isUnitName = (unit: string) =>
  UNIT_TYPES.has(path.extname(unit)) && /^[\w:.@\\-]+$/.test(unit) && unit.split('@').length <= 2;

/** What is wrong with listing one of the image's own units with this action. */
function ownUnitProblem(own: RootfsUnit, action: string): string | undefined {
  // A mask needs no unit file, and a bad action is reported on its own.
  if (action === 'mask' || !ACTIONS.includes(action)) {
    return undefined;
  }
  if (!own.hasInstall) {
    return `${own.name} has no [Install] section, so it cannot be enabled`;
  }
  const expected = own.scope === 'user' ? 'enable-global' : 'enable';
  return action === expected ? undefined : `${own.name} is a ${own.scope} unit, so its action is ${expected}`;
}

function unitLineProblems(number: number, action: string, unit: string): string[] {
  const problems: string[] = [];
  if (!ACTIONS.includes(action)) {
    problems.push(`line ${number}: the action is ${ACTIONS.join(', ')}, not "${action}"`);
  }
  if (!isUnitName(unit)) {
    problems.push(`line ${number}: "${unit}" is not a unit name`);
  }
  return problems;
}

export function checkUnits(text: string, rootfsUnits: RootfsUnit[]): string[] {
  const problems: string[] = [];
  const listed = new Map<string, number>();
  for (const { number, words } of meaningfulLines(text)) {
    const [action = '', unit = ''] = words;
    const earlier = listed.get(unit);
    if (words.length !== 2) {
      problems.push(`line ${number}: expected ACTION UNIT, got "${words.join(' ')}"`);
    } else if (earlier === undefined) {
      listed.set(unit, number);
      problems.push(...unitLineProblems(number, action, unit));
      const own = rootfsUnits.find(candidate => candidate.name === unit);
      const ownProblem = own && ownUnitProblem(own, action);
      if (ownProblem) {
        problems.push(`line ${number}: ${ownProblem}`);
      }
    } else {
      problems.push(...unitLineProblems(number, action, unit), `line ${number}: ${unit} is already on line ${earlier}`);
    }
  }
  const unlisted = rootfsUnits.filter(unit => unit.hasInstall && !listed.has(unit.name));
  return [
    ...problems,
    ...unlisted.map(unit => `${unit.name} has an [Install] section but is not listed, so nothing would start it`)
  ];
}

/** A screen in image/screens.json, before it is checked. */
interface ScreenEntry {
  name?: unknown;
  description?: unknown;
  pis?: unknown;
  image?: unknown;
  config?: unknown;
}

// A card's name ends the file name it is downloaded as (the-max-mix-<image>.img.zst).
const IMAGE_NAME = /^[a-z0-9-]+$/;

const isTextList = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every(item => typeof item === 'string');

/** The screen's image, '' when it has none (missing or null, as image/build.sh's `.image // ""`). */
const imageOf = (screen: unknown): unknown =>
  typeof screen === 'object' && screen !== null ? ((screen as ScreenEntry).image ?? '') : '';

function screenProblems(screen: unknown): string[] {
  if (typeof screen !== 'object' || screen === null || Array.isArray(screen)) {
    return ['not an object'];
  }
  const { name, description, pis } = screen as ScreenEntry;
  const config = (screen as ScreenEntry).config ?? [];
  const image = imageOf(screen);
  const problems: string[] = [];
  if (typeof name !== 'string' || name.trim() === '') {
    problems.push('no name');
  }
  if (description !== undefined && typeof description !== 'string') {
    problems.push('the description is not text');
  }
  if (!isTextList(pis) || pis.length === 0) {
    problems.push('no pis, the Imager tags of the Pis it goes with');
  }
  if (typeof image !== 'string' || (image !== '' && !IMAGE_NAME.test(image))) {
    problems.push(`${JSON.stringify(image)} is not an image name: lower case letters, digits and - only`);
  }
  if (!isTextList(config)) {
    problems.push('config is not a list of config.txt lines');
  } else if (image === '' && config.length > 0) {
    problems.push('config lines but no image of its own to put them on');
  } else if (image !== '' && config.every(line => line.trim() === '')) {
    problems.push('an image of its own but no config lines for it');
  }
  return problems;
}

/**
 * image/screens.json, which the card build (image/build.sh card) reads: a list of screens, each with a name and the
 * Pis it goes with, and an image of its own exactly when it has config.txt lines of its own, no two screens sharing one.
 */
export function checkScreens(text: string): string[] {
  let screens: unknown;
  try {
    screens = JSON.parse(text);
  } catch (error) {
    return [`not JSON: ${(error as Error).message}`];
  }
  if (!Array.isArray(screens)) {
    return ['expected a list of screens'];
  }
  const problems = screens.flatMap((screen: unknown, index) =>
    screenProblems(screen).map(problem => `screen ${index + 1}: ${problem}`)
  );
  const owners = new Map<unknown, number>();
  for (const [index, screen] of screens.entries()) {
    const image = imageOf(screen);
    if (image === '') {
      continue;
    }
    const earlier = owners.get(image);
    if (earlier === undefined) {
      owners.set(image, index + 1);
    } else {
      problems.push(`screen ${index + 1}: the image ${JSON.stringify(image)} is already screen ${earlier}'s`);
    }
  }
  return problems;
}

/** A file in image/rootfs, by its path on the Pi (/usr/local/sbin/kiosk-update). */
export interface RootfsFile {
  path: string;
  isExecutable: boolean;
  text: string;
}

/** The lines that are not comments, as systemd and sh read them. */
const codeLines = (text: string) => text.split('\n').filter(line => !/^\s*[#;]/.test(line));

/** A unit's file name: a template's instance (kiosk-bt-ping@%i.service) is the template's (kiosk-bt-ping@.service). */
function unitFile(unit: string): string {
  const at = unit.indexOf('@');
  return at === -1 ? unit : `${unit.slice(0, at + 1)}${unit.slice(unit.indexOf('.', at))}`;
}

function unitFileProblems(file: RootfsFile, rootfs: Map<string, RootfsFile>, units: Set<string>): string[] {
  const problems: string[] = [];
  for (const line of codeLines(file.text)) {
    const setting = line.trim();
    const onFailure = setting.startsWith('OnFailure=') ? setting.slice('OnFailure='.length) : '';
    const failureUnits = onFailure.split(/\s+/).filter(Boolean);
    for (const unit of failureUnits) {
      if (!units.has(unitFile(unit))) problems.push(`OnFailure= names ${unit}, which image/rootfs does not have`);
    }
    const scripts = line.matchAll(/\/usr\/local\/[\w.@/-]+/g);
    for (const [script] of scripts) {
      const found = rootfs.get(script);
      if (!found) problems.push(`${script} is not in image/rootfs`);
      else if (!found.isExecutable) problems.push(`${script} is not executable`);
    }
  }
  return problems;
}

/** server/src's programs (kiosk-update.ts) and knip.jsonc's entries (server/src/kiosk-update.ts). */
export interface ServerPrograms {
  programs: string[];
  entries: string[];
}

function appNodeProblems(file: RootfsFile, server: ServerPrograms): string[] {
  const problems: string[] = [];
  for (const line of codeLines(file.text)) {
    const programs = line.matchAll(/\bapp-node\s+([\w.-]+\.ts)\b/g);
    for (const [, program = ''] of programs) {
      if (!server.programs.includes(program)) problems.push(`app-node runs ${program}, which is not in server/src`);
      else if (!server.entries.includes(`server/src/${program}`)) {
        problems.push(`app-node runs ${program}, which is not an entry in knip.jsonc`);
      }
    }
  }
  return problems;
}

/**
 * What image/rootfs's own files name: in systemd's files, each /usr/local program, which must be there and executable,
 * and each OnFailure= unit, which must be one of its own; anywhere, each server program `app-node` runs, which must be
 * in server/src and an entry in knip.jsonc (or knip would call it unused).
 */
export function checkReferences(files: RootfsFile[], server: ServerPrograms): string[] {
  const rootfs = new Map(files.map(file => [file.path, file]));
  const units = new Set(
    files
      .filter(file => /^\/etc\/systemd\/(system|user)\/[^/]+$/.test(file.path))
      .map(file => path.posix.basename(file.path))
  );
  return files.flatMap(file =>
    [
      ...(file.path.startsWith('/etc/systemd/') ? unitFileProblems(file, rootfs, units) : []),
      ...appNodeProblems(file, server)
    ].map(problem => `${file.path}: ${problem}`)
  );
}
