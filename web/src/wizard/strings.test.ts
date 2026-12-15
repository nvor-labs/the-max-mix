// The wizard's build reads i18n/wizardStrings.ts in place of the kiosk's strings.ts (vite.wizard.config.ts), so an id
// the wizard shows that is missing from it is a crash on the owner's phone, which tsc cannot see: t() takes any of the
// kiosk's ids. This walks the code the wizard's build bundles, from its entry through every module it imports for
// more than types, and finds each of the kiosk's ids written in it.
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { STRINGS } from '../i18n/strings';
import type { StringId } from '../i18n/strings';
import { STRINGS as WIZARD_STRINGS } from '../i18n/wizardStrings';

const SOURCE = path.resolve(import.meta.dirname, '..');
/** The wizard's entry, which its page (web/wizard/index.html) loads. */
const ENTRY = path.join(SOURCE, 'wizard/main.tsx');
/** The two tables of strings, which name every id as a key: what they hold is not what the wizard uses. */
const TABLES = new Set(['i18n/strings.ts', 'i18n/wizardStrings.ts'].map(file => path.join(SOURCE, file)));

/** The TypeScript file a relative import names, as the build resolves it, or null for anything else (a stylesheet). */
function resolveImport(importer: string, specifier: string): string | null {
  const base = path.resolve(path.dirname(importer), specifier);
  const candidates = [base, `${base}.ts`, `${base}.tsx`, path.join(base, 'index.ts'), path.join(base, 'index.tsx')];
  return candidates.find(file => /\.tsx?$/.test(file) && existsSync(file)) ?? null;
}

/** What the import or export `node` loads at run time, or null if it loads nothing (types alone). */
function loadedModule(node: ts.ImportDeclaration | ts.ExportDeclaration): string | null {
  const typeOnly = ts.isImportDeclaration(node)
    ? node.importClause?.phaseModifier === ts.SyntaxKind.TypeKeyword
    : node.isTypeOnly;
  return !typeOnly && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)
    ? node.moduleSpecifier.text
    : null;
}

/** Whether `text` is one of the kiosk's ids, or how one starts (`wizard.` in a template literal). */
const isId = (text: string) => Object.hasOwn(STRINGS, text);
const startsId = (text: string) => /^[a-z_]+\./.test(text) && Object.keys(STRINGS).some(id => id.startsWith(text));

/** The files the wizard's build bundles from our code, the ids written in them, and any id put together at run time. */
function walkWizard() {
  const files = new Set<string>();
  const ids = new Set<string>();
  const unfollowed: string[] = [];
  const queue = [ENTRY];
  for (let file = queue.pop(); file !== undefined; file = queue.pop()) {
    if (files.has(file)) continue;
    files.add(file);
    if (TABLES.has(file)) continue;
    const where = path.relative(SOURCE, file);
    const visit = (node: ts.Node): void => {
      if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
        const specifier = loadedModule(node);
        const resolved = specifier?.startsWith('.') ? resolveImport(file, specifier) : null;
        if (resolved) queue.push(resolved);
        return;
      }
      if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
        unfollowed.push(`${where}: import()`);
      } else if ((ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) && isId(node.text)) {
        ids.add(node.text);
      } else if (ts.isTemplateExpression(node) && startsId(node.head.text)) {
        unfollowed.push(`${where}: \`${node.head.text}\${…}\``);
      }
      ts.forEachChild(node, visit);
    };
    visit(ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true));
  }
  return { files: [...files].map(file => path.relative(SOURCE, file)), ids: [...ids], unfollowed };
}

describe("the wizard's strings", () => {
  const { files, ids, unfollowed } = walkWizard();

  it('walks the wizard and the parts of the kiosk it shows', () => {
    expect(files).toEqual(
      expect.arrayContaining([
        'wizard/Wizard.tsx',
        'wizard/Location.tsx',
        'components/setup/OpenBluetooth.tsx',
        'components/setup/PickInSpotify.tsx',
        'i18n/translate.ts'
      ])
    );
    expect(ids).toEqual(expect.arrayContaining(['wizard.title', 'pair.bluetooth', 'setup.this_phone']));
  });

  it('has every id the wizard uses', () => {
    expect(ids.filter(id => !Object.hasOwn(WIZARD_STRINGS, id))).toEqual([]);
  });

  it('writes each id whole, so the walk sees it', () => {
    expect(unfollowed).toEqual([]);
  });

  it('is what the kiosk says too', () => {
    const kiosks = Object.fromEntries(Object.keys(WIZARD_STRINGS).map(id => [id, STRINGS[id as StringId]]));
    expect(kiosks).toEqual(WIZARD_STRINGS);
  });
});
