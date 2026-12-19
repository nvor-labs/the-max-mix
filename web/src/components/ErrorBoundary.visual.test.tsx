import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { render } from 'vitest-browser-react';
import { boxOf, expectNoSideScroll, expectTouchTargets, Tab } from '../test/visual';
import ErrorBoundary from './ErrorBoundary';

function Broken(): never {
  throw new Error('The queue went missing');
}

/** A tab on the photo that failed to draw, as TabletView holds each tab in an ErrorBoundary. */
const FailedTab = () => (
  <Tab>
    <ErrorBoundary name="lights">
      <Broken />
    </ErrorBoundary>
  </Tab>
);

describe('ErrorBoundary', () => {
  beforeEach(() => {
    // React reports each error a boundary catches on the console too.
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(async () => {
    await page.viewport(1280, 800);
  });

  it('centres the message and a large button to try again in the tab, on the 7 inch screen and the 10.1 inch one', async () => {
    for (const [width, height] of [
      [1024, 600],
      [1280, 800]
    ] as const) {
      // eslint-disable-next-line no-await-in-loop -- one screen after the other
      await page.viewport(width, height);
      // eslint-disable-next-line no-await-in-loop -- the same
      const screen = await render(<FailedTab />);
      const button = screen.getByRole('button', { name: 'Try again' });
      // eslint-disable-next-line no-await-in-loop -- the same
      await expect.element(screen.getByRole('alert')).toBeVisible();
      // eslint-disable-next-line no-await-in-loop -- the same
      await expect.element(button).toBeVisible();
      // A button large enough for any finger, in the middle of the screen, below the tab bar.
      expectTouchTargets(screen.container, 72);
      const box = boxOf(button);
      expect(Math.abs((box.left + box.right) / 2 - width / 2)).toBeLessThanOrEqual(1);
      expect(box.top).toBeGreaterThan(64);
      expect(box.bottom).toBeLessThanOrEqual(height);
      expectNoSideScroll();
      // eslint-disable-next-line no-await-in-loop -- the same
      await screen.unmount();
    }
  });

  it('shows a sheet that failed in a dialog over the tab, which keeps its room', async () => {
    const screen = await render(
      <Tab>
        <p>The queue</p>
        <ErrorBoundary name="music" onDismiss={() => {}}>
          <Broken />
        </ErrorBoundary>
      </Tab>
    );
    const dialog = screen.getByRole('dialog');
    await expect.element(dialog).toBeVisible();
    await expect.element(screen.getByRole('button', { name: 'Close' })).toBeVisible();
    expectTouchTargets(dialog.element());
    expect(screen.container.querySelector('.tab-failed')).toBeNull();
    expectNoSideScroll();
  });
});
