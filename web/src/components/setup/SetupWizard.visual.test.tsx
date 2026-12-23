import { describe, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-react';
import { answerFetches, boxOf, lineCount } from '../../test/visual';
import SetupWizard from './SetupWizard';

// A friend's kiosk, which the Pi names in the page it serves (src/brand.ts): with the longest of their names
// (shared/src/brand.ts FRIEND_NAMES).
vi.mock('../../brand', async importOriginal => ({
  ...(await importOriginal<typeof import('../../brand')>()),
  BRAND_NAME: 'Motha.Board'
}));

describe('SetupWizard', () => {
  it("welcomes a friend's kiosk by its name, on one line within the screen", async () => {
    // Never registered, so it opens on the welcome; the Pi's service and countdown-server say nothing.
    answerFetches(() => null);
    const screen = await render(<SetupWizard onFinished={() => {}} />);
    await expect.element(screen.getByRole('button', { name: 'Start' })).toBeVisible();
    const name = screen.getByText('Motha.Board.');
    expect(lineCount(name.element())).toBe(1);
    const { left, right } = boxOf(name);
    expect(left).toBeGreaterThanOrEqual(0);
    expect(right).toBeLessThanOrEqual(window.innerWidth);
  });
});
