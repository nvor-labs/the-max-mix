import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Locator } from 'vitest/browser';
import { render } from 'vitest-browser-react';
import { wifiAnswer } from '../../../e2e/fake-kiosk';
import { useKioskUpdate } from '../hooks/useKioskUpdate';
import { answerFetches, boxOf, expectNoSideScroll, expectTouchTargets, Tab } from '../test/visual';
import { loadQuietHours } from '../utils/quietHours';
import { getScreenSleep } from '../utils/screenSleep';
import { loadDynamicColour, loadThemeColour } from '../utils/themeColour';
import SettingsPanel from './SettingsPanel';

// Someone signed in, whose login Spotify still takes.
vi.mock('../spotify/auth', async importOriginal => ({
  ...(await importOriginal<typeof import('../spotify/auth')>()),
  peopleOnKiosk: () => [
    { spotifyId: 'max', name: 'max', imageUrl: '', phoneAddress: '', active: true, signedIn: true }
  ],
  checkPerson: () => Promise.resolve('connected')
}));

/** Where the software of a Pi on v1.12.0 stands: an update installed in the background, waiting for tonight. */
const WAITING = {
  channel: 'stable',
  current: 'v1.12.0+5a39e9a0',
  installed: 'v1.13.0+bbbbbbb0',
  failed: null,
  busy: false,
  offeredAt: null
};

/** The Settings tab of a kiosk nobody owns yet, with its software update and its screen as they start. */
function KioskSettings() {
  return (
    <SettingsPanel
      kioskUpdate={useKioskUpdate(true)}
      screenSleep={getScreenSleep()}
      onScreenSleepChange={() => {}}
      quietHours={loadQuietHours()}
      onQuietHoursChange={() => {}}
      themeColour={loadThemeColour()}
      onThemeColourChange={() => {}}
      dynamicColour={loadDynamicColour()}
      onDynamicColourChange={() => {}}
      onOpenDebug={() => {}}
    />
  );
}

/**
 * Each page of the Settings tab, its screenshot's name, and what it shows once it is ready: the Wi-Fi page the networks
 * in range, and the About page where the Pi's software stands.
 */
const PAGES: readonly { section: string; shot: string; ready: (page: Locator) => Locator }[] = [
  { section: 'Wi-Fi', shot: 'settings-wifi', ready: page => page.getByText('Old router') },
  { section: 'Screen', shot: 'settings-screen', ready: page => page },
  { section: 'Appearance', shot: 'settings-appearance', ready: page => page },
  { section: 'Spotify', shot: 'settings-spotify', ready: page => page },
  {
    section: 'About',
    shot: 'settings-about',
    ready: page => page.getByRole('status').filter({ hasText: 'It starts tonight.' })
  }
];

/**
 * The Spotify and Settings tabs lie on the Dashboard's photo, in the app's navy seen through: its near-white words, and
 * cards a faint blue tint on it.
 */
const PHOTO = { surface: 'rgba(118, 146, 226, 0.11)', ink: 'rgb(245, 246, 255)' };

/** A network named at greater length than a router allows, which the Wi-Fi page has to fit all the same. */
const LONG_NETWORK = 'A home network with a name far longer than any router would let it have '.repeat(3);

/**
 * How well `element`'s words stand out from what they lie on (WCAG's contrast ratio, from 1 to 21): its colour against
 * the backgrounds from the tab's own `panel` down to it, laid on each other over white in place of the photo.
 */
function contrastOnPanel(element: Element, panel: Element) {
  const canvas = document.createElement('canvas');
  canvas.width = 1;
  canvas.height = 1;
  const context = canvas.getContext('2d');
  if (!context) throw new Error('Missing canvas context');
  const paint = (colour: string) => {
    context.fillStyle = colour;
    context.fillRect(0, 0, 1, 1);
  };
  const luminance = () => {
    const linear = [...context.getImageData(0, 0, 1, 1).data].slice(0, 3).map(channel => {
      const value = channel / 255;
      return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
    });
    return (linear[0] ?? 0) * 0.2126 + (linear[1] ?? 0) * 0.7152 + (linear[2] ?? 0) * 0.0722;
  };
  const layers: Element[] = [];
  for (let layer: Element | null = element; layer; layer = layer.parentElement) {
    layers.unshift(layer);
    if (layer === panel) break;
  }
  paint('#fff');
  for (const layer of layers) paint(getComputedStyle(layer).backgroundColor);
  const background = luminance();
  paint(getComputedStyle(element).color);
  const foreground = luminance();
  return (Math.max(background, foreground) + 0.05) / (Math.min(background, foreground) + 0.05);
}

describe('SettingsPanel', () => {
  beforeEach(() => {
    // A kiosk on Home network, its Pi on v1.12.0.
    localStorage.setItem('maxmix.kiosk', 'true');
    localStorage.setItem('maxmix.piVersion', 'v1.12.0 5a39e9a');
    answerFetches(request =>
      new URL(request.url()).pathname === '/update/status' ? { json: WAITING } : wifiAnswer(request, 'Home network')
    );
    // A fixed time, so nothing that tells the time changes the screenshots.
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-11-13T08:43:00'));
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('lays out each page of a kiosk', async () => {
    const screen = await render(
      <Tab>
        <KioskSettings />
      </Tab>
    );
    for (const { section, shot, ready } of PAGES) {
      // eslint-disable-next-line no-await-in-loop -- one page after another
      await screen.getByRole('navigation', { name: 'Settings' }).getByRole('button', { name: section }).click();
      // eslint-disable-next-line no-await-in-loop -- the same
      await expect.element(ready(screen.getByRole('region', { name: section }))).toBeVisible();
      // eslint-disable-next-line no-await-in-loop -- the same
      await expect.soft(screen.container).toMatchScreenshot(shot);
    }
    expect(screen.container.querySelector('.throwaway')).not.toBeNull();
  });

  it('keeps the photo tabs’ dark look, with every muted word, highlight and status readable on it', async () => {
    const screen = await render(
      <Tab>
        <KioskSettings />
      </Tab>
    );
    const panel = screen.container.querySelector('.app-tab-panel');
    if (!panel) throw new Error('No tab');
    const nav = screen.getByRole('navigation', { name: 'Settings' });
    await expect.element(nav.getByRole('button', { name: 'Screen' })).toHaveStyle({ backgroundColor: PHOTO.surface });
    const settings = nav.element().closest('.settings-panel');
    expect(settings && getComputedStyle(settings)).toMatchObject({ color: PHOTO.ink, colorScheme: 'dark' });
    await expect.element(screen.getByRole('button', { name: 'Type a network' })).toHaveStyle({ color: PHOTO.ink });

    // What reads at under 4.5 to 1, WCAG's AA for words this size: on each page, and the statuses a page can show.
    const unreadable: string[] = [];
    const check = (words: Element, what: string) => {
      const ratio = contrastOnPanel(words, panel);
      if (ratio < 4.5) unreadable.push(`${what} (${ratio.toFixed(2)})`);
    };
    for (const { section, ready } of PAGES) {
      // eslint-disable-next-line no-await-in-loop -- one page after another
      await nav.getByRole('button', { name: section }).click();
      // eslint-disable-next-line no-await-in-loop -- the same
      await expect.element(ready(screen.getByRole('region', { name: section }))).toBeVisible();
      for (const words of panel.querySelectorAll('.text-muted, .text-accent')) {
        check(words, `${section}: ${words.textContent}`);
      }
    }
    for (const status of ['success', 'warning', 'danger']) {
      const badge = document.createElement('span');
      badge.className = `modal-status status-${status}`;
      panel.append(badge);
      check(badge, status);
      badge.remove();
    }
    expect(unreadable).toEqual([]);

    const restart = screen.getByRole('button', { name: 'Restart kiosk' });
    await expect.element(restart).toHaveStyle({ color: PHOTO.ink });
    await restart.click();
    await expect
      .element(screen.getByRole('button', { name: 'Tap again to restart' }))
      .toHaveClass('modal-confirm-armed');
  });

  it('fits each page on the screen, its navigation without scrolling and every control big enough for a finger', async () => {
    answerFetches(request =>
      new URL(request.url()).pathname === '/update/status' ? { json: WAITING } : wifiAnswer(request, LONG_NETWORK)
    );
    const screen = await render(
      <Tab>
        <KioskSettings />
      </Tab>
    );
    const nav = screen.getByRole('navigation', { name: 'Settings' });
    const { scrollHeight, clientHeight } = nav.element();
    expect(scrollHeight).toBeLessThanOrEqual(clientHeight);
    expect(
      nav
        .getByRole('button')
        .elements()
        .map(button => button.textContent)
    ).toEqual(PAGES.map(page => page.section));
    const settings = nav.element().closest('.settings-panel');
    if (!settings) throw new Error('No Settings');
    // The page showing, which each section draws anew.
    const body = () => screen.container.querySelector('.settings-content-body');

    for (const { section, ready } of PAGES) {
      // eslint-disable-next-line no-await-in-loop -- one page after another
      await nav.getByRole('button', { name: section }).click();
      // eslint-disable-next-line no-await-in-loop -- the same
      await expect.element(ready(screen.getByRole('region', { name: section }))).toBeVisible();
      // eslint-disable-next-line no-await-in-loop -- the same
      await expect.element(nav.getByRole('button').last()).toBeInViewport({ ratio: 1 });
      expectTouchTargets(settings, 60);
      expectNoSideScroll(body());
    }

    // A page taller than the screen scrolls on its own, and the navigation and the page around it stay put.
    const top = boxOf(nav).top;
    const page = body();
    const more = document.createElement('div');
    more.style.height = '2000px';
    page?.append(more);
    page?.scrollTo({ top: 1000 });
    expect(page?.scrollTop).toBe(1000);
    await expect.element(nav.getByRole('button').first()).toBeInViewport({ ratio: 1 });
    expect(boxOf(nav).top).toBe(top);
    expect(document.documentElement.scrollTop).toBe(0);
  });
});
