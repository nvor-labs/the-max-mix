// Checks the lists the image build reads (image/packages.txt, image/persist.list, image/units.txt, image/screens.json)
// before a build finds the problem on a Pi: each line's format, no duplicates, no overlapping bind mounts, that every
// unit in image/rootfs that can be enabled is, that each screen has what the card build needs (which only a release's
// card build would otherwise find), and that the programs and units image/rootfs's files name are there. Prints each
// problem and exits 1 if there are any.
// Usage: node scripts/check-image.ts
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import {
  checkPackages,
  checkPersistList,
  checkReferences,
  checkScreens,
  checkUnits,
  type RootfsFile,
  type RootfsUnit
} from './image-lists.ts';

const ROOT = path.join(import.meta.dirname, '..');
const IMAGE = path.join(ROOT, 'image');
const ROOTFS = path.join(IMAGE, 'rootfs');

function rootfsUnits(): RootfsUnit[] {
  const units: RootfsUnit[] = [];
  for (const scope of ['system', 'user'] as const) {
    const folder = path.join(IMAGE, 'rootfs', 'etc', 'systemd', scope);
    let entries;
    try {
      entries = readdirSync(folder, { withFileTypes: true });
    } catch {
      continue;
    }
    // Drop-in folders (ssh.service.d) are not units.
    for (const entry of entries) {
      if (!entry.isFile()) {
        continue;
      }
      const text = readFileSync(path.join(folder, entry.name), 'utf8');
      units.push({ name: entry.name, scope, hasInstall: /^\[Install\]\s*$/m.test(text) });
    }
  }
  return units;
}

/** Every file in image/rootfs, by its path on the Pi; links are left out. */
function rootfsFiles(): RootfsFile[] {
  return readdirSync(ROOTFS, { recursive: true, withFileTypes: true })
    .filter(entry => entry.isFile())
    .map(entry => {
      const file = path.join(entry.parentPath, entry.name);
      return {
        path: `/${path.relative(ROOTFS, file).split(path.sep).join('/')}`,
        isExecutable: (statSync(file).mode & 0o111) !== 0,
        text: readFileSync(file, 'utf8')
      };
    });
}

const SERVER = path.join(ROOT, 'server', 'src');
const server = {
  programs: readdirSync(SERVER).filter(name => name.endsWith('.ts')),
  entries: Array.from(
    readFileSync(path.join(ROOT, 'knip.jsonc'), 'utf8').matchAll(/"(server\/src\/[^"]+)"/g),
    ([, entry = '']) => entry
  )
};

const read = (name: string) => readFileSync(path.join(IMAGE, name), 'utf8');
const problems = [
  ...checkPackages(read('packages.txt')).map(problem => `image/packages.txt: ${problem}`),
  ...checkPersistList(read('persist.list')).map(problem => `image/persist.list: ${problem}`),
  ...checkUnits(read('units.txt'), rootfsUnits()).map(problem => `image/units.txt: ${problem}`),
  ...checkScreens(read('screens.json')).map(problem => `image/screens.json: ${problem}`),
  ...checkReferences(rootfsFiles(), server).map(problem => `image/rootfs${problem}`)
];
for (const problem of problems) {
  console.error(problem);
}
if (problems.length > 0) {
  process.exitCode = 1;
} else {
  console.log('image/packages.txt, image/persist.list, image/units.txt, image/screens.json and image/rootfs are fine.');
}
