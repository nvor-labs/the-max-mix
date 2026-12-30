import { screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import indexHtml from '../index.html?raw';

vi.mock('./App', () => ({
  default: ({ isSettingUp }: { isSettingUp: boolean }) => <p>{isSettingUp ? 'the setup' : 'the app'}</p>
}));
vi.mock('./countdown/registration', () => ({
  needsSetup: vi.fn(() => false),
  isSeedFromProdPending: vi.fn(() => false),
  matchIdentityToApi: vi.fn(),
  restoreSetupDone: vi.fn(() => Promise.resolve()),
  shareIdentity: vi.fn(() => Promise.resolve()),
  shareOAuthClients: vi.fn(() => Promise.resolve())
}));
// What a kiosk starts beside the app, none of which these tests are about.
vi.mock('./countdown/health', () => ({ startHealthReports: vi.fn() }));
vi.mock('./countdown/soloist', () => ({ startSoloistPerson: vi.fn() }));
vi.mock('./countdown/testSetup', () => ({ startTestSetup: vi.fn(() => Promise.resolve()) }));
vi.mock('./utils/handover', () => ({ startHandover: vi.fn(), takeHandover: vi.fn(() => Promise.resolve()) }));
vi.mock('./utils/kioskWatch', () => ({ startKioskWatch: vi.fn() }));

describe('main', () => {
  beforeEach(() => {
    vi.resetModules();
    document.body.innerHTML = '<div id="root"></div>';
  });

  afterEach(() => {
    document.body.replaceChildren();
    document.head.querySelector('meta[name="kiosk-name"]')?.remove();
    document.documentElement.classList.remove('hide-cursor');
    history.replaceState(null, '', '/');
    localStorage.clear();
    sessionStorage.clear();
    vi.clearAllMocks();
  });

  it('renders the app', async () => {
    await import('./main');
    expect(await screen.findByText('the app')).toBeInTheDocument();
  });

  it('titles the window THE MAX MIX on a kiosk without a name of its own', async () => {
    await import('./main');
    expect(document.title).toBe('THE MAX MIX');
  });

  it("titles the window by a friend's kiosk's own name, in capitals, from the page the Pi serves", async () => {
    document.head.insertAdjacentHTML('beforeend', '<meta name="kiosk-name" content="Motha.Board" />');
    await import('./main');
    expect(document.title).toBe('MOTHA.BOARD');
  });

  it('leaves zoom to the browser', () => {
    const page = new DOMParser().parseFromString(indexHtml, 'text/html');
    expect(page.querySelector('meta[name="viewport"]')?.getAttribute('content')).toBe(
      'width=device-width, initial-scale=1.0'
    );
  });

  it('starts the setup wizard on a kiosk that has not been through it', async () => {
    const registration = await import('./countdown/registration');
    vi.mocked(registration.needsSetup).mockReturnValueOnce(true);
    await import('./main');
    expect(await screen.findByText('the setup')).toBeInTheDocument();
  });

  it("on the kiosk, gets the Pi the device's OAuth client at every start, once the kiosk has its identity", async () => {
    history.replaceState(null, '', '/?kiosk=1');
    const registration = await import('./countdown/registration');
    await import('./main');
    expect(await screen.findByText('the app')).toBeInTheDocument();
    expect(registration.shareOAuthClients).toHaveBeenCalledTimes(1);
    expect(vi.mocked(registration.shareOAuthClients).mock.invocationCallOrder[0]).toBeGreaterThan(
      vi.mocked(registration.matchIdentityToApi).mock.invocationCallOrder[0] ?? Infinity
    );
  });

  it('on the kiosk, goes on with a kept setup before it looks whether the setup is done', async () => {
    history.replaceState(null, '', '/?kiosk=1');
    const registration = await import('./countdown/registration');
    const { startTestSetup } = await import('./countdown/testSetup');
    await import('./main');
    expect(await screen.findByText('the app')).toBeInTheDocument();
    const [started = 0] = vi.mocked(startTestSetup).mock.invocationCallOrder;
    expect(started).toBeGreaterThan(vi.mocked(registration.matchIdentityToApi).mock.invocationCallOrder[0] ?? Infinity);
    expect(started).toBeLessThan(vi.mocked(registration.restoreSetupDone).mock.invocationCallOrder[0] ?? 0);
  });

  it('asks nothing of a Pi in a browser that is not the kiosk', async () => {
    const registration = await import('./countdown/registration');
    await import('./main');
    expect(await screen.findByText('the app')).toBeInTheDocument();
    expect(registration.shareOAuthClients).not.toHaveBeenCalled();
  });
});
