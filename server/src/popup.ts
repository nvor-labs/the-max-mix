// A window over the kiosk's page, for pages that have to be the browser's own: Spotify's sign-in, and then its page for the
// kiosk's Soloist key, which will not open inside another page. It is a Chromium of its own, so it has no tabs or menu, keeps nothing (no one's sign-in to Spotify,
// Apple or Google stays on the kiosk), and goes without a trace when it closes. labwc gives it its place, a title bar and
// a cross to close it (image/rootfs/etc/the-max-mix/labwc). squeekboard, the on-screen keyboard, runs beside it and comes
// up by itself when a box is tapped: the app's own keyboard (web/src/keyboard) can only type in the app's page.
import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { SOLOIST_KEY_PAGE } from '../../shared/src/soloist.ts';
import { connect, connectBrowser, openPage, plainAddress } from './devtools.ts';
import type { Connection } from './devtools.ts';
import { describeError } from './http.ts';
import { readSoloistKey } from './soloist-key.ts';
import { didPressKey, typeLogin } from './spotify-login.ts';
import type { CodeKey, LoginKind, LoginTyped } from './spotify-login.ts';

/** The window's own DevTools port; the kiosk's Chromium has 9222. */
const PORT = 9223;
/**
 * The app asks where the window stands every second while it is open; once it stops asking, the window closes. Long
 * enough for the app's page to load again in between, as it does after a sign-in.
 */
export const UNWATCHED_MS = 30_000;
/** How long Chromium has to show its page before the window goes on without EVERY_PAGE. */
const START_TRIES = 100;
const START_RETRY_MS = 200;
const KILL_AFTER_MS = 3000;
/** The window gets shorter as the keyboard comes up, which can leave the box being typed in below its edge. */
const KEEP_IN_VIEW = `addEventListener('resize', () => document.activeElement?.scrollIntoView({ block: 'center' }))`;
/**
 * The window is in front of the app, whose own wake lock may not count meanwhile (web/src/hooks/useScreenSleep.ts), so
 * its pages hold one too. It is asked for again as the window gets the focus, for the same reason.
 */
const KEEP_AWAKE = `{
  let lock = Promise.resolve();
  const ask = () => {
    lock = lock.then(held => held?.release()).then(() => navigator.wakeLock.request('screen')).catch(() => undefined);
  };
  addEventListener('focus', ask);
  ask();
}`;
/** What runs in each of the window's pages. */
const EVERY_PAGE = `${KEEP_IN_VIEW};${KEEP_AWAKE}`;

/** Where the window stands: the page in it, without its address's query. */
export interface PopupStatus {
  url: string;
  title: string;
}

type Start = (file: string, args: string[], env: NodeJS.ProcessEnv) => ChildProcess;

const start: Start = (file, args, env) => spawn(file, args, { env, stdio: 'ignore' });

/** The settings site of each countdown-server. */
const SITES: ReadonlySet<string> = new Set(['https://app.countdown.build', 'https://app.countdown.run']);

/**
 * A page the window opens: the settings site's that starts a Spotify sign-in (countdown-api's spotifySignInPage), or
 * Spotify's for the Soloist key; null for anything else.
 */
export function popupPage(value: unknown): string | null {
  if (typeof value !== 'string' || !URL.canParse(value)) return null;
  if (value === SOLOIST_KEY_PAGE) return value;
  const { origin, pathname, searchParams } = new URL(value);
  const id = searchParams.get('id') ?? '';
  return pathname === '/spotify/sign-in' && SITES.has(origin) && /^[0-9a-f]{32}$/.test(id)
    ? `${origin}${pathname}?id=${id}`
    : null;
}

/** One window, from its start until everything of it is gone. */
interface Open {
  /** The page it was last asked to open. */
  url: string;
  chromium: ChildProcess;
  keyboard: ChildProcess;
  profile: string;
  connection: Connection | null;
  /** Whether the journal has been told that the key's page has no whole key on it (soloistKey). */
  hasWarned: boolean;
  /**
   * Whether the window is in front of the person. The Soloist key is first read in a background page of the signed-in
   * Chromium (soloistKeyInBackground), with nothing shown; while that is going on the window is not surfaced, so it is
   * no window to the app or to Claude (status, devtools). The fallback (open) surfaces it.
   */
  surfaced: boolean;
  /** The background page reading the key off the dashboard (soloistKeyInBackground), to close by its id; null when none. */
  background: string | null;
  /** Resolves once Chromium has gone, so its port is free again. */
  ended: Promise<void>;
}

export class Popup {
  readonly #start: Start;
  readonly #devtools: string;
  #open: Open | null = null;
  #unwatched: ReturnType<typeof setTimeout> | undefined;
  // The last opening or closing asked for, which the next one waits for.
  #last: Promise<unknown> = Promise.resolve();

  constructor(options: { start?: Start; devtools?: string } = {}) {
    this.#start = options.start ?? start;
    this.#devtools = options.devtools ?? `http://127.0.0.1:${PORT}`;
  }

  /** Runs a step once the ones asked for before it are done, whether or not they went well. */
  #next(step: () => Promise<void>): Promise<void> {
    const previous = this.#last;
    const next = (async () => {
      await previous;
      await step();
    })();
    this.#last = Promise.allSettled([next]);
    return next;
  }

  async #begin(url: string): Promise<void> {
    const profile = await mkdtemp(path.join(tmpdir(), 'popup-'));
    const env = { ...process.env, WAYLAND_DISPLAY: process.env['WAYLAND_DISPLAY'] ?? 'wayland-0' };
    // GTK reads its settings from files here, one of which turns squeekboard on (image/rootfs/etc/glib-2.0/settings).
    const keyboard = this.#start('squeekboard', [], {
      ...env,
      GSETTINGS_BACKEND: 'keyfile',
      GTK_THEME: 'Adwaita:dark'
    });
    const chromium = this.#start(
      'chromium',
      [
        `--app=${url}`,
        `--user-data-dir=${profile}`,
        `--remote-debugging-port=${new URL(this.#devtools).port}`,
        '--ozone-platform=wayland',
        // Tells labwc when a box is being typed in, which is what brings the keyboard up.
        '--enable-wayland-ime',
        '--no-first-run',
        '--noerrdialogs',
        '--disable-infobars',
        '--disable-pinch',
        '--password-store=basic'
      ],
      env
    );
    // The cross in its title bar, a crash, or #stop. A program that never started has an error and no exit.
    const ended = new Promise<void>(resolve => {
      chromium.once('exit', () => {
        resolve();
      });
      chromium.once('error', () => {
        resolve();
      });
    });
    const open: Open = {
      url,
      chromium,
      keyboard,
      profile,
      connection: null,
      hasWarned: false,
      surfaced: true,
      background: null,
      ended
    };
    this.#open = open;
    for (const child of [keyboard, chromium]) {
      child.on('error', error => {
        console.warn(`The pop-up window: ${error.message}`);
      });
    }
    void ended.then(() => {
      this.#end(open);
    });
    this.#watched();
    void this.#prepare(open);
  }

  async #stop(): Promise<void> {
    const open = this.#open;
    if (!open) return;
    this.#open = null;
    clearTimeout(this.#unwatched);
    open.chromium.kill('SIGTERM');
    const killer = setTimeout(() => open.chromium.kill('SIGKILL'), KILL_AFTER_MS);
    await open.ended;
    clearTimeout(killer);
  }

  /** Has the open window go to `url`, so whoever signed in there still is; says whether it could. */
  async #goTo(open: Open, url: string): Promise<boolean> {
    try {
      const page = await openPage(this.#devtools);
      if (!page) return false;
      const connection = await connect(page.address);
      try {
        await connection.send('Runtime.evaluate', { expression: `location.assign(${JSON.stringify(url)})` });
      } finally {
        connection.close();
      }
    } catch {
      return false;
    }
    open.url = url;
    this.#watched();
    return true;
  }

  #watched(): void {
    clearTimeout(this.#unwatched);
    this.#unwatched = setTimeout(() => {
      void this.close();
    }, UNWATCHED_MS);
    this.#unwatched.unref();
  }

  #end(open: Open): void {
    if (this.#open === open) {
      this.#open = null;
      clearTimeout(this.#unwatched);
    }
    open.connection?.close();
    open.keyboard.kill('SIGTERM');
    void rm(open.profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch((error: unknown) => {
      console.warn(`The pop-up window's folder stays: ${describeError(error)}`);
    });
  }

  /** Has every page of the window run EVERY_PAGE, for as long as the window is open. */
  async #prepare(open: Open, triesLeft = START_TRIES): Promise<void> {
    if (this.#open !== open) return;
    try {
      const page = await openPage(this.#devtools);
      if (!page) throw new Error('no page yet');
      const connection = await connect(page.address);
      open.connection = connection;
      await connection.send('Page.enable');
      await connection.send('Page.addScriptToEvaluateOnNewDocument', { source: EVERY_PAGE });
      await connection.send('Runtime.evaluate', { expression: EVERY_PAGE });
    } catch (error) {
      if (triesLeft <= 1) {
        console.warn(`The pop-up window: ${describeError(error)}`);
        return;
      }
      open.connection?.close();
      await sleep(START_RETRY_MS);
      await this.#prepare(open, triesLeft - 1);
    }
  }

  /** Brings an open window to the front, closing the background page it read the key in (soloistKeyInBackground). */
  async #surface(open: Open): Promise<void> {
    open.surfaced = true;
    const { background } = open;
    open.background = null;
    if (background !== null) await this.#closeBackground(background);
  }

  /** Opens `url` in a background page of the window's Chromium, off screen, and the id to close it by; '' when it could not. */
  async #openBackground(url: string): Promise<string> {
    const browser = await connectBrowser(this.#devtools);
    if (!browser) return '';
    try {
      const { targetId = '' } = (await browser.send('Target.createTarget', {
        url,
        background: true,
        newWindow: false
      })) as { targetId?: string };
      return targetId;
    } finally {
      browser.close();
    }
  }

  /** Closes the background page `targetId` (#openBackground). */
  async #closeBackground(targetId: string): Promise<void> {
    if (targetId === '') return;
    const browser = await connectBrowser(this.#devtools);
    if (!browser) return;
    try {
      await browser.send('Target.closeTarget', { targetId });
    } finally {
      browser.close();
    }
  }

  /** Where the window's page can be read (claude/page.ts), or null when there is no surfaced window. */
  get devtools(): string | null {
    return this.#open?.surfaced ? this.#devtools : null;
  }

  /**
   * Opens the window on `url`, in front of the person. One that is open already goes there, and is left as it is when it
   * was opened on it. A window reading the key in the background (soloistKeyInBackground) is surfaced here as it goes to
   * `url`, so the fallback shows the dashboard they already loaded.
   */
  open(url: string): Promise<void> {
    return this.#next(async () => {
      if (this.#open) {
        const wasThere = this.#open.url === url;
        await this.#surface(this.#open);
        if (wasThere || (await this.#goTo(this.#open, url))) return;
      }
      await this.#stop();
      await this.#begin(url);
    });
  }

  /** Closes the window, if there is one. */
  close(): Promise<void> {
    return this.#next(() => this.#stop());
  }

  /**
   * The Soloist key read off the dashboard in a background page of the open window's Chromium, where its owner signed in
   * to Spotify already, with nothing shown. Takes the window out of sight (so it is no window to the app or to Claude),
   * opens the dashboard in the background the first time, then reads the key there (readSoloistKey). Returns the key once
   * it is there, or null while there is no window, the dashboard has no key yet (a fresh account with terms to accept,
   * for which the window is surfaced instead, open), or the browser could not be reached.
   */
  async soloistKeyInBackground(): Promise<string | null> {
    const open = this.#open;
    if (!open) return null;
    open.surfaced = false;
    this.#watched();
    try {
      open.background ??= await this.#openBackground(SOLOIST_KEY_PAGE);
      return (await readSoloistKey(this.#devtools)).key;
    } catch {
      // Still loading, or just closed.
      return null;
    }
  }

  /** The Soloist key on the surfaced window's page (soloist-key.ts), or null while there is none. */
  async soloistKey(): Promise<string | null> {
    const open = this.#open;
    if (!open) return null;
    try {
      const { key, isUnrecognised } = await readSoloistKey(this.#devtools);
      if (isUnrecognised && !open.hasWarned) {
        open.hasWarned = true;
        console.warn('The pop-up window: what the Soloist key page shows or copied is not a whole key');
      }
      return key;
    } catch {
      // Between two pages, or just closed.
      return null;
    }
  }

  /** Types the email or the code `take` has into Spotify's login page (spotify-login.ts), if the window shows its box. */
  async typeSpotifyLogin(take: (kind: LoginKind) => Promise<string | null>): Promise<LoginTyped> {
    const { devtools } = this;
    if (devtools === null) return { box: null, typed: false };
    try {
      const result = await typeLogin(devtools, take);
      if (result.typed) console.log(`The pop-up window: typed the Spotify ${String(result.box)} from the phone`);
      return result;
    } catch {
      // Between two pages, or just closed.
      return { box: null, typed: false };
    }
  }

  /** Presses one of the app's number keys in Spotify's box for the code; false when the window shows none. */
  async pressSpotifyCodeKey(key: CodeKey): Promise<boolean> {
    const { devtools } = this;
    if (devtools === null) return false;
    try {
      return await didPressKey(devtools, key);
    } catch {
      return false;
    }
  }

  /** Where the window stands, or null when there is no surfaced window; `url` is empty until its first page is there. */
  async status(): Promise<PopupStatus | null> {
    if (!this.#open?.surfaced) return null;
    this.#watched();
    try {
      const page = await openPage(this.#devtools);
      if (page) return { url: plainAddress(page.url), title: page.title };
    } catch {
      // Still starting.
    }
    // Closed while its page was asked for, it is no window any more.
    return this.devtools === null ? null : { url: '', title: '' };
  }
}
