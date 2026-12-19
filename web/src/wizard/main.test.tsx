import { screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import wizardHtml from '../../wizard/index.html?raw';
import { goTo } from './browser';

vi.mock('./Wizard', async () => {
  const { useLanguage } = await import('../i18n/language');
  return {
    default: function Wizard({ deviceId, step }: { deviceId: string; step: string | null }) {
      const language = useLanguage();
      return (
        <p>
          the wizard for {deviceId}
          {step && ` at ${step}`} in {language}
        </p>
      );
    }
  };
});
vi.mock('./browser', () => ({ goTo: vi.fn() }));
// One for the file, as the Wizard above is, rather than one for each fresh import of the page (vi.resetModules).
vi.mock('../i18n/language', async importOriginal => importOriginal());
vi.mock('./wizard.css', () => ({}));

describe("the wizard's page", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.mocked(goTo).mockClear();
    document.body.innerHTML = '<div id="root"></div>';
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    document.documentElement.lang = '';
    document.body.replaceChildren();
    history.replaceState(null, '', '/');
  });

  it('opens the wizard for the touchscreen its address names', async () => {
    history.replaceState(null, '', '/wizard/v2.54.0-beta/?device=0a1b2c3d4e5f');
    await import('./main');
    expect(await screen.findByText('the wizard for 0a1b2c3d4e5f in en')).toBeInTheDocument();
    expect(goTo).not.toHaveBeenCalled();
  });

  it('opens the key step alone when its address asks for it', async () => {
    history.replaceState(null, '', '/wizard/v2.54.0-beta/?device=0a1b2c3d4e5f&step=soloist_key');
    await import('./main');
    expect(await screen.findByText('the wizard for 0a1b2c3d4e5f at soloist_key in en')).toBeInTheDocument();
  });

  it("speaks Norwegian on a phone set to it, as Bokmål for any Norwegian", async () => {
    vi.stubGlobal('navigator', { ...navigator, languages: ['nn-NO', 'en-US'] });
    history.replaceState(null, '', '/wizard/v2.54.0-beta/?device=0a1b2c3d4e5f');
    await import('./main');
    expect(await screen.findByText('the wizard for 0a1b2c3d4e5f in nb')).toBeInTheDocument();
    expect(document.documentElement.lang).toBe('nb');
  });

  it('speaks the first language the phone prefers that it knows, and the one its address names over that', async () => {
    vi.stubGlobal('navigator', { ...navigator, languages: ['de-DE', 'en-GB', 'nb-NO'] });
    history.replaceState(null, '', '/wizard/v2.54.0-beta/?device=0a1b2c3d4e5f');
    await import('./main');
    expect(await screen.findByText('the wizard for 0a1b2c3d4e5f in en')).toBeInTheDocument();
    expect(document.documentElement.lang).toBe('en');

    vi.resetModules();
    document.body.innerHTML = '<div id="root"></div>';
    history.replaceState(null, '', '/wizard/v2.54.0-beta/?device=0a1b2c3d4e5f&lang=no');
    await import('./main');
    expect(await screen.findByText('the wizard for 0a1b2c3d4e5f in nb')).toBeInTheDocument();
  });

  it('goes to the settings site when its address names no touchscreen', async () => {
    history.replaceState(null, '', '/wizard/v2.54.0-beta/');
    await import('./main');
    expect(goTo).toHaveBeenCalledExactlyOnceWith('/device');
    expect(document.querySelector('#root')).toBeEmptyDOMElement();
  });

  it('is a page for a phone, which names its files from wherever it is served', () => {
    const page = new DOMParser().parseFromString(wizardHtml, 'text/html');
    expect(page.querySelector('meta[name="viewport"]')?.getAttribute('content')).toBe(
      'width=device-width, initial-scale=1.0'
    );
    expect(page.querySelector('script')?.getAttribute('src')).toBe('../src/wizard/main.tsx');
    expect(page.title).toBe('Setting up');
  });
});
