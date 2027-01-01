// cspell:ignore alltid digre fikk gjør hjelpe ikke innlogget kameraet koden kontoen logg skannes står telefonen tilsendt vennen
import { afterEach, describe, expect, it, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { render } from 'vitest-browser-react';
import { LanguageContext } from '../../i18n/language';
import type { Language } from '../../i18n/language';
import { boxOf, expectNoSideScroll, expectTouchTargets, Tablet } from '../../test/visual';
import GuidedScreen from './GuidedScreen';
import type { GuidedScreenProps, Stage } from './GuidedScreen';

// About as much as the guide ever says: brief.md allows 25 words and three answers of four words.
const REPLIES: Record<Language, Pick<GuidedScreenProps, 'say' | 'chips'>> = {
  en: {
    say: 'Point your phone’s camera at that enormous code and sign in with the account you were sent. I’ll stand here and wait, as I always do, darling.',
    chips: ['I’m all signed in', 'It really won’t scan', 'Help me, please now']
  },
  nb: {
    say: 'Pek kameraet på telefonen mot den digre koden og logg inn med kontoen du fikk tilsendt. Jeg står her og venter, som jeg alltid gjør, vennen.',
    chips: ['Nå er jeg innlogget', 'Den vil ikke skannes', 'Kan du hjelpe meg']
  }
};

const NEARBY = ['Ola’s iPhone', 'Kari’s Galaxy S26 Ultra', 'iPhone', 'Living room', 'Pixel 8a'];
/** Everything that can be open beside the guide. */
const STAGES: readonly Stage[] = [
  { kind: 'none' },
  { kind: 'setup_code', address: `https://app.countdown.build/pair/${'0123456789abcdef'.repeat(4)}` },
  { kind: 'window' },
  { kind: 'number_pad' },
  { kind: 'pick_in_spotify', device: 'Motha.Board' },
  {
    kind: 'phones',
    pairing: { state: 'scanning', secondsLeft: 100, nearby: NEARBY.map(name => ({ address: name, name })) },
    onPick: () => {}
  },
  { kind: 'pairing', name: 'Kari’s Galaxy S26 Ultra', code: 42_917 },
  { kind: 'complete' }
];
const stage = (kind: Stage['kind']) => STAGES.find(one => one.kind === kind) ?? { kind: 'none' };

const show = (props: Partial<GuidedScreenProps> = {}, language: Language = 'en') => (
  <LanguageContext value={language}>
    <Tablet>
      <main>
        <GuidedScreen
          {...REPLIES[language]}
          mood="talking"
          stage={{ kind: 'none' }}
          isUnreachable={false}
          onAnswer={() => {}}
          onRetry={() => {}}
          onDone={() => {}}
          {...props}
        />
      </main>
    </Tablet>
  </LanguageContext>
);

/** The parts of the screen that show, by their class. */
const parts = () =>
  ['guided-stage', 'guided-bubble', 'guided-answers', 'setup-wizard-button', 'guided-box', 'guided-character']
    .map(name => ({ name, box: document.querySelector(`.${name}`)?.getBoundingClientRect() }))
    .filter((part): part is { name: string; box: DOMRect } => part.box !== undefined && part.box.height > 0);

/** Nothing is off the screen (above `bottom`), over anything else, or cut short. */
function expectAllInSight(what: string, bottom = window.innerHeight) {
  const shown = parts();
  for (const { name, box } of shown) {
    expect(box.top, `${what}: ${name}`).toBeGreaterThanOrEqual(0);
    expect(box.left, `${what}: ${name}`).toBeGreaterThanOrEqual(0);
    expect(box.right, `${what}: ${name}`).toBeLessThanOrEqual(window.innerWidth);
    expect(box.bottom, `${what}: ${name}`).toBeLessThanOrEqual(bottom + 1);
    for (const other of shown) {
      const isClear =
        other.name === name ||
        box.right <= other.box.left ||
        other.box.right <= box.left ||
        box.bottom <= other.box.top ||
        other.box.bottom <= box.top;
      expect(isClear, `${what}: ${name} and ${other.name}`).toBe(true);
    }
  }
  const words = document.querySelector('.guided-bubble p');
  expect(words?.scrollHeight, `${what}: the words`).toBeLessThanOrEqual(words?.clientHeight ?? 0);
  expectNoSideScroll();
}

/**
 * Waits until the layout is still: even with reduced motion every change of size takes a frame (reduced-motion.css), and
 * one that is inherited starts another. What is measured meanwhile is neither the old layout nor the new one.
 */
async function settle(): Promise<void> {
  await new Promise(requestAnimationFrame);
  const moving = document.getAnimations().filter(({ playState }) => playState !== 'finished');
  if (moving.length === 0) return;
  await Promise.allSettled(moving.map(animation => animation.finished));
  await settle();
}

describe('GuidedScreen', () => {
  afterEach(() => {
    history.replaceState(null, '', location.pathname);
  });

  it.each(STAGES.filter(({ kind }) => kind !== 'phones').map(one => one.kind))('draws %s', async kind => {
    await page.viewport(1280, 800);
    const screen = await render(show({ stage: stage(kind) }));
    await expect(screen.container).toMatchScreenshot(`guided-${kind}`);
  });

  it('draws that the guide can’t be reached', async () => {
    await page.viewport(1280, 800);
    const screen = await render(show({ isUnreachable: true, mood: 'asleep' }));
    await expect(screen.container).toMatchScreenshot('guided-unreachable');
  });

  it('draws the words and the box over the keyboard', async () => {
    await page.viewport(1280, 800);
    history.replaceState(null, '', '?kiosk=1');
    const screen = await render(show({ stage: stage('setup_code') }));
    await userEvent.click(screen.getByRole('textbox'));
    await expect.element(screen.getByRole('group', { name: 'On-screen keyboard' })).toBeVisible();
    await userEvent.fill(screen.getByRole('textbox'), 'My camera only shows a blur');
    await expect(screen.container).toMatchScreenshot('guided-typing');
  });

  // The 10.1 inch screen, the 7 inch one, and the Touch Display 2 on its side.
  it.each<[number, number, Language]>([
    [1280, 800, 'en'],
    [1280, 800, 'nb'],
    [1024, 600, 'en'],
    [1024, 600, 'nb'],
    [800, 1280, 'en'],
    [800, 1280, 'nb']
  ])('has all of every stage in sight at %i x %i in %s, big enough to tap', async (width, height, language) => {
    await page.viewport(width, height);
    const screen = await render(show({}, language));
    /* eslint-disable no-await-in-loop -- one page, a stage at a time */
    for (const one of STAGES) {
      await screen.rerender(show({ stage: one }, language));
      await settle();
      expectAllInSight(one.kind);
      expectTouchTargets(screen.container, 60);
    }
    /* eslint-enable no-await-in-loop */
  });

  // The window's own keyboard covers the lower half of the screen, and the window all but the right of it, from 68%.
  it.each([
    [1280, 800],
    [1024, 600]
  ])('keeps the guide and the number keys clear of Spotify’s window and its keyboard at %i x %i', async (w, h) => {
    await page.viewport(w, h);
    const screen = await render(show({ stage: { kind: 'window' } }));
    await settle();
    for (const { name, box } of parts()) expect(box.left, name).toBeGreaterThanOrEqual(w * 0.68);
    const upper = parts().filter(({ name }) => name === 'guided-bubble' || name === 'guided-character');
    expect(upper).toHaveLength(2);
    for (const { name, box } of upper) expect(box.bottom, name).toBeLessThanOrEqual(h / 2);
    await screen.rerender(show({ stage: { kind: 'number_pad' } }));
    await settle();
    expect(boxOf(screen.getByRole('group', { name: 'Number keys' })).bottom).toBeLessThanOrEqual(h / 2);
    for (const { name, box } of parts()) expect(box.left, name).toBeGreaterThanOrEqual(w * 0.68);
  });

  it.each([
    [1280, 800],
    [1024, 600],
    [800, 1280]
  ])('keeps the words and the box above the keyboard at %i x %i, whatever is open', async (width, height) => {
    await page.viewport(width, height);
    history.replaceState(null, '', '?kiosk=1');
    const onAnswer = vi.fn();
    const screen = await render(show({ stage: stage('setup_code'), onAnswer }));
    const field = screen.getByRole('textbox');
    await userEvent.click(field);
    const keyboard = screen.getByRole('group', { name: 'On-screen keyboard' });
    await expect.element(keyboard).toBeVisible();
    await userEvent.fill(field, 'My camera only shows a blur');
    expect(parts().map(({ name }) => name)).toEqual(['guided-bubble', 'guided-box', 'guided-character']);
    await settle();
    expectAllInSight('typing', boxOf(keyboard).top);
    // It is sent at a tap, although the screen moves as the keyboard goes.
    await userEvent.click(screen.getByRole('button', { name: 'Send' }));
    expect(onAnswer).toHaveBeenCalledExactlyOnceWith('My camera only shows a blur');
    await expect.element(screen.getByRole('img', { name: /QR code/ })).toBeVisible();
    await expect.element(keyboard).not.toBeInTheDocument();
  });

  it('brings the code to scan back as the keyboard goes, with what was typed still there', async () => {
    await page.viewport(1280, 800);
    history.replaceState(null, '', '?kiosk=1');
    const screen = await render(show({ stage: stage('setup_code') }));
    const field = screen.getByRole('textbox');
    const code = screen.getByRole('img', { name: /QR code/ });
    const keyboard = screen.getByRole('group', { name: 'On-screen keyboard' });
    const startTyping = async () => {
      await userEvent.click(field);
      await expect.element(keyboard).toBeVisible();
      await expect.element(code).not.toBeInTheDocument();
    };
    const expectCodeBack = async () => {
      await expect.element(keyboard).not.toBeInTheDocument();
      await expect.element(code).toBeVisible();
      await settle();
      expectAllInSight('after typing');
    };
    await startTyping();
    await userEvent.fill(field, 'My camera');
    await userEvent.click(keyboard.getByRole('button', { name: 'Done' }));
    await expectCodeBack();
    await expect.element(field).toHaveValue('My camera');
    // Or at a tap beside the box.
    await startTyping();
    await userEvent.click(screen.getByRole('status'));
    await expectCodeBack();
    await expect.element(field).toHaveValue('My camera');
  });
});
