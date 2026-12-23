import { screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import indexHtml from '../index.html?raw';

vi.mock('./App', () => ({
  default: ({ isSettingUp }: { isSettingUp: boolean }) => <p>{isSettingUp ? 'the setup' : 'the app'}</p>
}));
vi.mock('./countdown/registration', () => ({
  needsSetup: vi.fn(() => false)
}));

describe('main', () => {
  beforeEach(() => {
    vi.resetModules();
    document.body.innerHTML = '<div id="root"></div>';
  });

  afterEach(() => {
    document.body.replaceChildren();
    document.head.querySelector('meta[name="kiosk-name"]')?.remove();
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
});
