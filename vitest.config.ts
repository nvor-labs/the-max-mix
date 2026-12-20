import { availableParallelism } from 'node:os';
import path from 'node:path';
import { playwright } from '@vitest/browser-playwright';
import { configDefaults, defineConfig } from 'vitest/config';
import type { ViteUserConfig } from 'vitest/config';

// The visual tests: one component at a time in a real browser, compared with a screenshot (npm run test:visual).
const VISUAL_TESTS = 'web/src/**/*.visual.test.tsx';

// The phone's half of the setup wizard (web/src/wizard/), whose visual tests run on a page of their own: a phone's
// size, with the wizard's stylesheet alone, as countdown-server serves it.
const PHONE_VISUAL_TESTS = 'web/src/wizard/**/*.visual.test.tsx';

type VisualBrowser = NonNullable<NonNullable<ViteUserConfig['test']>['browser']>;

/** Chrome for the visual tests, with a page of `viewport`'s size. */
const visualBrowser = (viewport: { width: number; height: number }): VisualBrowser => ({
  enabled: true,
  headless: true,
  viewport,
  provider: playwright({
    // As the e2e tests (e2e/playwright.config.ts): CI uses the Chrome preinstalled on ubuntu-latest; locally
    // Playwright's own Chromium is used, or the binary in E2E_BROWSER_PATH.
    launchOptions: process.env['CI']
      ? { channel: 'chrome' }
      : { ...(process.env['E2E_BROWSER_PATH'] && { executablePath: process.env['E2E_BROWSER_PATH'] }) },
    // The app honours reduced motion, so nothing is caught halfway through a transition.
    contextOptions: { reducedMotion: 'reduce' }
  }),
  instances: [{ browser: 'chromium' }],
  expect: {
    toMatchScreenshot: {
      // CI's Chrome draws a screen the same each time, except that blurred parts can come out up to 3 of 255 colour
      // levels off. `threshold` is just over that (about 4 levels), so a slightly darker panel counts too, which
      // pixelmatch's own 0.1 missed. The 10 pixels allowed are for strays.
      comparatorName: 'pixelmatch',
      comparatorOptions: { threshold: 0.015, includeAA: true, allowedMismatchedPixels: 10 },
      // One reference per screenshot in __screenshots__ beside its test, not one per browser and OS: like the
      // e2e baselines they are only compared in CI's Chrome. The actual and diff images of a failed comparison,
      // and the new image of a missing reference, go to .vitest/attachments as <name>-actual.png, -diff.png
      // and -reference.png, beside a failed test's screenshot of the page (in failure-screenshots).
      resolveScreenshotPath: ({ root, testFileDirectory, screenshotDirectory, testFileName, arg, ext }) =>
        path.join(root, testFileDirectory, screenshotDirectory, testFileName, `${arg}${ext}`),
      resolveDiffPath: ({ root, attachmentsDir, testFileDirectory, testFileName, arg, ext }) =>
        path.join(root, attachmentsDir, testFileDirectory, testFileName, `${arg}${ext}`)
    }
  }
});

export default defineConfig({
  test: {
    // Coverage is the unit tests' alone: `npm run test:coverage` runs only that project. It covers the app and the Pi's
    // server (with the code both share), each with thresholds of its own, so the server's lower numbers neither hide a
    // drop in the app's nor fail it: Vitest would count every file into one global threshold.
    coverage: {
      provider: 'v8',
      include: ['web/src/**/*.{ts,tsx}', 'server/src/**/*.ts', 'shared/src/**/*.ts'],
      exclude: [
        '**/*.test.{ts,tsx}',
        'web/src/test/**',
        'web/src/wizard/visualSetup.ts',
        'web/src/types.ts',
        // The server tests' pw-dump replies and fakes.
        'server/src/fixtures.ts'
      ],
      reporter: ['text-summary', 'lcov', 'json-summary'],
      reportsDirectory: './coverage',
      thresholds: {
        'web/src/**/*.{ts,tsx}': { lines: 97, statements: 96, functions: 93, branches: 92 },
        // A little under what they were when they were first measured (89.4/88.8/85.1/85.4 and 100/100/100/89.2): the
        // server's entry points (kiosk-server.ts, kiosk-update.ts, ...) only wire the tested modules together.
        'server/src/**/*.ts': { lines: 89, statements: 88, functions: 84, branches: 84 },
        'shared/src/**/*.ts': { lines: 99, statements: 99, functions: 99, branches: 89 }
      }
    },
    projects: [
      {
        test: {
          name: 'unit',
          environment: 'jsdom',
          // One jsdom per worker instead of one per test file (creating them was half the run's time), with each file
          // still in a context of its own.
          pool: 'vmThreads',
          // Half again as many workers as CPUs (6 on CI's 4-CPU runner, instead of the default 3): a worker spends much
          // of its time setting up and importing rather than on the CPU, and with coverage on the run took 43 s with 3,
          // 34 s with 4 and 28 s with 6 on a 4-CPU machine, no faster with 8.
          maxWorkers: Math.ceil(availableParallelism() * 1.5),
          setupFiles: ['./web/src/test/setup.ts'],
          // The kiosk's name, which a Pi's first boot keeps on /data (server/src/kiosk-name.ts).
          env: { KIOSK_NAME_FILE: 'server/src/test-fixtures/kiosk-name' },
          include: ['web/src/**/*.test.{ts,tsx}', 'server/**/*.test.ts', 'shared/**/*.test.ts', 'scripts/**/*.test.ts'],
          exclude: [...configDefaults.exclude, VISUAL_TESTS],
          restoreMocks: true
        }
      },
      {
        // The app's own Vite config, so the components get its CSS (index.css) and fonts.
        extends: './web/vite.config.ts',
        // The app's public folder, as `npm run dev` serves it from web/: the map's glyphs are there.
        publicDir: 'web/public',
        test: {
          name: 'visual',
          include: [VISUAL_TESTS],
          exclude: [...configDefaults.exclude, PHONE_VISUAL_TESTS],
          setupFiles: ['./web/src/test/visualSetup.ts'],
          restoreMocks: true,
          // The 10.1 inch kiosk screen.
          browser: visualBrowser({ width: 1280, height: 800 })
        }
      },
      {
        // The same Vite config, for its React plugin; the wizard's stylesheet is plain CSS.
        extends: './web/vite.config.ts',
        test: {
          name: 'visual-phone',
          include: [PHONE_VISUAL_TESTS],
          setupFiles: ['./web/src/wizard/visualSetup.ts'],
          restoreMocks: true,
          // A phone: an iPhone 14's page.
          browser: visualBrowser({ width: 390, height: 844 })
        }
      }
    ]
  }
});
