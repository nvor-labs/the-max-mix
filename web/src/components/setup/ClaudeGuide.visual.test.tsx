import { afterEach, describe, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { render } from 'vitest-browser-react';
import { answerFetches, boxOf, expectNoSideScroll, expectTouchTargets } from '../../test/visual';
import { stubRuntimeConfig } from '../../config/runtimeConfig';
import { reopenSetup } from '../../countdown/registration';
import { setClaudeSetup } from '../../utils/claudeSetup';
import ClaudeGuide from './ClaudeGuide';
import SetupWizard from './SetupWizard';

// About as much as he ever says: brief.md allows 25 words and three answers of four words.
const REPLY = {
  say: 'Point your phone’s camera at that enormous code and sign in with the account you were sent. I’ll stand here and look good, as usual, darling.',
  chips: ['I’m all signed in', 'It really won’t scan', 'Help me, handsome']
};

describe('ClaudeGuide', () => {
  afterEach(() => {
    history.replaceState(null, '', location.pathname);
    localStorage.clear();
    vi.restoreAllMocks();
  });

  // The 10.1 inch screen, the 7 inch one, and the Touch Display 2 on its side.
  it.each([
    [1280, 800],
    [1024, 600],
    [800, 1280]
  ])('keeps clear of the code to scan at %i x %i, all of him and his answers on the screen', async (width, height) => {
    await page.viewport(width, height);
    history.replaceState(null, '', '?kiosk=1');
    setClaudeSetup(true);
    stubRuntimeConfig('countdownServer', 'https://app.countdown.build');
    stubRuntimeConfig('countdownApi', 'https://api.countdown.build');
    answerFetches(request => (request.url().endsWith('/claude/turn') ? { json: REPLY } : null));
    const screen = await render(<SetupWizard onFinished={() => {}} />);
    await screen.getByRole('button', { name: 'Start' }).click();
    const guide = screen.getByRole('complementary', { name: 'Claude' });
    const bubble = guide.getByRole('status');
    await expect.element(bubble).toHaveTextContent(REPLY.say);
    await vi.waitFor(() => {
      expect(
        document
          .getAnimations()
          .some(({ playState, effect }) => playState === 'running' && effect?.getComputedTiming().iterations === 1)
      ).toBe(false);
    });

    const picture = screen.getByRole('img', { name: /QR code/ });
    await expect.element(picture).toBeVisible();
    const code = boxOf(picture);
    for (const part of [
      bubble,
      ...REPLY.chips.map(name => guide.getByRole('button', { name })),
      guide.getByRole('button', { name: 'Hide what Claude says' })
    ]) {
      const box = boxOf(part);
      const isClear = box.left >= code.right || box.top >= code.bottom;
      expect(isClear).toBe(true);
      expect(box.top).toBeGreaterThanOrEqual(0);
      expect(box.left).toBeGreaterThanOrEqual(0);
      expect(box.top).toBeLessThan(height);
    }
    expectTouchTargets(guide.element());
    expectNoSideScroll();
  });

  it.each([
    [1280, 800],
    [1024, 600]
  ])('leaves Continue under the code to scan again whole at %i x %i, clear of him', async (width, height) => {
    await page.viewport(width, height);
    history.replaceState(null, '', '?kiosk=1');
    setClaudeSetup(true);
    stubRuntimeConfig('countdownServer', 'https://app.countdown.build');
    stubRuntimeConfig('countdownApi', 'https://api.countdown.build');
    // Owned, and gone through again from Spotify with nobody signed in.
    localStorage.setItem('maxmix.deviceSecret', 'a-secret');
    localStorage.setItem('maxmix.deviceId', '0a1b2c3d4e5f');
    reopenSetup();
    answerFetches(request => {
      if (request.url().endsWith('/claude/turn')) return { json: REPLY };
      return request.url().endsWith('/api/devices/setup') ? { json: { step: 'spotify' } } : null;
    });
    const screen = await render(<SetupWizard onFinished={() => {}} />);
    const bubble = screen.getByRole('complementary', { name: 'Claude' }).getByRole('status');
    await expect.element(bubble).toHaveTextContent(REPLY.say);
    const picture = screen.getByRole('img', { name: /QR code/ });
    await expect.element(picture).toBeVisible();
    const button = boxOf(screen.getByRole('button', { name: 'Continue' }));
    expect(button.top).toBeGreaterThanOrEqual(boxOf(picture).bottom);
    expect(button.bottom).toBeLessThanOrEqual(height);
    expect(boxOf(picture).top).toBeGreaterThanOrEqual(boxOf(screen.getByText('Scan to proceed.')).bottom);
    expect(boxOf(screen.getByText('Scan to proceed.')).top).toBeGreaterThanOrEqual(0);
    expect(boxOf(bubble).left).toBeGreaterThanOrEqual(button.right);
  });

  it('says it all in the top half beside a window, whose keyboard covers the bottom half', async () => {
    await page.viewport(1280, 800);
    stubRuntimeConfig('countdownApi', 'https://api.countdown.build');
    answerFetches(request => (request.url().endsWith('/claude/turn') ? { json: REPLY } : null));
    const screen = await render(<ClaudeGuide scene="a window" isNew={false} isBesideWindow />);
    await expect.element(screen.getByRole('status')).toHaveTextContent(REPLY.say);
    for (const name of REPLY.chips) {
      expect(boxOf(screen.getByRole('button', { name })).bottom).toBeLessThanOrEqual(400);
    }
  });

  // The window's keyboard covers the bottom half there too.
  it.each([
    [1280, 800],
    [1024, 600]
  ])('has the number keys in the top half beside a window at %i x %i, big enough to tap', async (width, height) => {
    await page.viewport(width, height);
    stubRuntimeConfig('countdownApi', 'https://api.countdown.build');
    answerFetches(request => (request.url().endsWith('/claude/turn') ? { json: REPLY } : null));
    const screen = await render(<ClaudeGuide scene="a window" isNew={false} isBesideWindow isCodeWanted />);
    await screen.getByRole('button', { name: 'Type the code here' }).click();
    const keys = screen.getByRole('group', { name: 'Number keys' });
    expect(boxOf(keys).bottom).toBeLessThanOrEqual(height / 2);
    // The window leaves the right of the screen, from 68% of it, to him.
    expect(boxOf(keys).left).toBeGreaterThanOrEqual(width * 0.68);
    expectTouchTargets(keys.element());
    expect(boxOf(keys).right).toBeLessThanOrEqual(width);
  });
});
