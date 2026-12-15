// The setup page's own script (hotspot-portal.ts), run as a phone runs it, and the page around it.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { portalHtml } from './hotspot-portal.ts';

// A name with markup in it: the page must show it as text.
vi.mock(import('./kiosk-name.ts'), () => ({
  KIOSK_NAME: 'Kiosk</title><b id="injected">',
  KIOSK_LABEL: 'KIOSK</TITLE><B ID="INJECTED">'
}));

// Names a network may have that mean something to String#replace when they are its replacement text.
const OPEN = { ssid: "Cafe $& $' $1 $$", signal: 80, bars: 4, security: 'open' };
const SECURED = { ssid: 'Home $`', signal: 60, bars: 3, security: 'psk' };

/** The page's markup, with its script run, and the requests it sends answered. */
function openPage() {
  const page = new DOMParser().parseFromString(portalHtml('en'), 'text/html');
  const code = page.querySelector('script')?.textContent ?? '';
  page.querySelector('script')?.remove();
  document.body.replaceChildren(...[...page.body.children].map(child => document.importNode(child, true)));
  vi.stubGlobal(
    'fetch',
    vi.fn((url: string) =>
      Promise.resolve(Response.json(url === '/networks.json' ? { networks: [OPEN, SECURED] } : { ok: true }))
    )
  );
  vi.spyOn(globalThis, 'scrollTo').mockReturnValue();
  vi.spyOn(globalThis, 'close').mockReturnValue();
  const script = document.createElement('script');
  script.textContent = code;
  document.body.append(script);
}

const element = (id: string): HTMLElement => {
  const found = document.querySelector<HTMLElement>(`#${id}`);
  if (!found) throw new Error(`No #${id}`);
  return found;
};
const password = (): HTMLInputElement => element('password') as HTMLInputElement;
const networkButton = (ssid: string) =>
  [...element('list').querySelectorAll('button')].find(button => button.textContent.startsWith(ssid));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

describe('server/hotspot-portal page', () => {
  it('puts the kiosk’s name into the page as text', () => {
    const page = new DOMParser().parseFromString(portalHtml('en'), 'text/html');
    expect(page.title).toBe('KIOSK</TITLE><B ID="INJECTED"> Wi-Fi');
    expect(page.querySelector('#INJECTED')).toBeNull();
  });

  it('shows a network’s name as it is, whatever characters it has', async () => {
    openPage();
    await vi.waitFor(() => {
      expect(networkButton(OPEN.ssid)).toBeDefined();
    });
    networkButton(OPEN.ssid)?.click();
    expect(element('connect').textContent).toBe(`Connect to ${OPEN.ssid}`);
    element('back').click();
    networkButton(SECURED.ssid)?.click();
    expect(password().placeholder).toBe(`Password for ${SECURED.ssid}`);
    password().value = 'placeholder-pass';
    (element('form') as HTMLFormElement).requestSubmit();
    await vi.waitFor(() => {
      expect(element('joining').textContent).toBe(`The tablet is joining ${SECURED.ssid}`);
    });
  });
});
