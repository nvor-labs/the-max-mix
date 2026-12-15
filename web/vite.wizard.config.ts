import path from 'node:path';
import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
import type { Plugin } from 'vite';

const root = fileURLToPath(new URL('wizard', import.meta.url));
const outDir = fileURLToPath(new URL('dist-wizard', import.meta.url));
const strings = fileURLToPath(new URL('src/i18n/strings', import.meta.url));
const wizardStrings = fileURLToPath(new URL('src/i18n/wizardStrings.ts', import.meta.url));

/**
 * Reads the wizard's own strings (i18n/wizardStrings.ts) wherever the code it shares with the kiosk reads the kiosk's
 * (i18n/strings.ts), which has every tab's words in both languages. An import is matched by the file it names, so
 * `./strings` elsewhere is left alone. The wizard's test (src/wizard/strings.test.ts) fails on any id it uses that is
 * not in its strings.
 */
const wizardStringsOnly = (): Plugin => ({
  name: 'wizard-strings-only',
  enforce: 'pre',
  resolveId(source, importer) {
    const named = importer && source.startsWith('.') && path.resolve(path.dirname(importer), source);
    return named && named.replace(/\.ts$/, '') === strings ? wizardStrings : null;
  }
});

// The phone's half of the setup wizard (src/wizard/), built on its own into dist-wizard: a small static site that a
// release publishes as wizard-<tag>.tar.gz and countdown-server serves from /wizard/<tag>/ on its settings site. Its
// files name each other relatively (base), so it works from whatever folder it is unpacked to. Nothing of web/public
// goes with it: it has no config.json, and asks the server it is served from. Its stylesheet is plain CSS, so it has
// no use for the app's Tailwind.
export default defineConfig({
  plugins: [wizardStringsOnly(), react()],
  root,
  base: './',
  publicDir: false,
  build: { outDir, emptyOutDir: true }
});
