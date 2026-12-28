import qrcode from 'qrcode-generator';
import { describe, expect, it, vi } from 'vitest';
import { userEvent } from 'vitest/browser';
import { render } from 'vitest-browser-react';
import { answerFetches, boxOf, expectNoSideScroll, expectTouchTargets, lineCount } from '../../test/visual';
import SetupWizard from './SetupWizard';

// A friend's kiosk, which the Pi names in the page it serves (src/brand.ts): with the longest of their names
// (shared/src/brand.ts FRIEND_NAMES).
vi.mock('../../brand', async importOriginal => ({
  ...(await importOriginal<typeof import('../../brand')>()),
  BRAND_NAME: 'Motha.Board'
}));

/** A screenshot of a Wi-Fi network's QR code, as a phone would send it. */
async function codePicture(): Promise<Blob> {
  const code = qrcode(0, 'M');
  code.addData('WIFI:T:WPA;S:Home network;P:battery staple;;');
  code.make();
  const canvas = document.createElement('canvas');
  canvas.width = 600;
  canvas.height = 900;
  const context = canvas.getContext('2d');
  if (!context) throw new Error('no canvas');
  context.fillStyle = '#fff';
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.fillStyle = '#000';
  const size = 400 / code.getModuleCount();
  for (let row = 0; row < code.getModuleCount(); row++) {
    for (let column = 0; column < code.getModuleCount(); column++) {
      if (code.isDark(row, column)) context.fillRect(100 + column * size, 250 + row * size, size, size);
    }
  }
  return new Promise((resolve, reject) =>
    canvas.toBlob(blob => (blob ? resolve(blob) : reject(new Error('no picture'))), 'image/png')
  );
}

/** A kiosk on no network, and keeping none, with AirDrop, its window in `state`, opened on the Wi-Fi chapter. */
async function openWifi({ hasCamera, state }: Readonly<{ hasCamera: boolean; state: 'waiting' | 'received' }>) {
  const picture = await codePicture();
  const status = { available: true, state, name: 'Motha.Board' };
  // The decoder's WebAssembly is fetched too, and has to come from the app itself.
  const realFetch = fetch;
  answerFetches(request => {
    const { pathname } = new URL(request.url());
    if (pathname === '/wifi/status') return { json: { ssid: null, address: null } };
    if (pathname === '/wifi/saved') return { json: { networks: [] } };
    if (pathname === '/camera') return { json: { available: hasCamera } };
    return pathname.startsWith('/airdrop') ? { json: status } : null;
  });
  const answerJson = vi.mocked(fetch).getMockImplementation();
  vi.mocked(fetch).mockImplementation((input, init) => {
    const { url } = new Request(input, init);
    if (url.endsWith('/airdrop/picture')) return Promise.resolve(new Response(picture));
    if (!answerJson || url.startsWith(location.origin)) return realFetch(input, init);
    return answerJson(input, init);
  });
  const screen = await render(<SetupWizard onFinished={() => {}} />);
  await userEvent.click(screen.getByRole('button', { name: 'Start' }));
  return screen;
}

/** The page's lines and buttons are on the screen, large enough to tap, with nothing scrolling sideways. */
function expectOnScreen(container: Element) {
  const chapter = container.querySelector('.setup-wizard-body');
  expect(chapter?.scrollHeight).toBeLessThanOrEqual(chapter?.clientHeight ?? 0);
  expectTouchTargets(container);
  expectNoSideScroll();
}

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

  it('waits for a screenshot by AirDrop on a kiosk without a camera, naming the kiosk to tap', async () => {
    const screen = await openWifi({ hasCamera: false, state: 'waiting' });
    // The chapter's own spinner is a status too, before the page is there, so the line is looked for by its words.
    await expect.poll(() => screen.container.textContent, { timeout: 10_000 }).toContain('Tap Motha.Board in the');
    expectOnScreen(screen.container);
    await expect(screen.container).toMatchScreenshot('wifi-airdrop-waiting');
  });

  it('asks before joining the network read from the picture it was sent', async () => {
    const screen = await openWifi({ hasCamera: false, state: 'received' });
    // The picture is really read, by the decoder the camera uses.
    await expect.element(screen.getByRole('button', { name: 'Join' }), { timeout: 10_000 }).toBeVisible();
    await expect.element(screen.getByText('Home network')).toBeVisible();
    expectOnScreen(screen.container);
    await expect(screen.container).toMatchScreenshot('wifi-airdrop-join');
  });

  it('has the line to AirDrop beside the other ways under the camera', async () => {
    const screen = await openWifi({ hasCamera: true, state: 'waiting' });
    const link = screen.getByRole('button', { name: 'Send a screenshot with AirDrop' });
    await expect.element(link).toBeVisible();
    expect(boxOf(link).top).toBe(boxOf(screen.getByRole('button', { name: 'Set up Wi-Fi another way' })).top);
    expectOnScreen(screen.container);
    await expect(screen.container).toMatchScreenshot('wifi-camera');
  });
});
