// The kiosk's Soloist API key, taken off Spotify's own page: during the setup its owner makes the key in the window over
// the app (popup.ts), and this reads it there and saves it on countdown-server, so nobody has to copy it. It never reaches
// the app's page or Claude (claude/page.ts hides it), and is never logged.
import { SOLOIST_KEY_PAGE } from '../../shared/src/soloist.ts';
import { deviceAuth } from './device-auth.ts';
import type { SendAsDevice } from './device-auth.ts';
import { connect, openPage, plainAddress } from './devtools.ts';

/** What Spotify says a key is: up to 4096 printable ASCII characters without spaces. It names no prefix or length. */
const KEY = /^[!-~]{1,4096}$/;
/** One shown in part, with stars in it or cut short, is no key. (Dots • and … are not ASCII.) */
const IN_PART = /\*{2}|\.{3}/;
const SAVE_TIMEOUT_MS = 15_000;

// Run in the window's page: the key in its "Your API key" section, and what its own Copy button last copied, for a page
// that comes to show the key in part or elsewhere. The clipboard itself is never read, as it may hold anything. The
// dashboard goes from page to page without loading again, so the button is listened to on the key's page alone.
const READ_PAGE = `(() => {
  const isKeyPage = () => location.origin + location.pathname === ${JSON.stringify(SOLOIST_KEY_PAGE)};
  if (!isKeyPage()) return {};
  const { clipboard } = navigator;
  if (clipboard && globalThis.kioskCopied === undefined) {
    globalThis.kioskCopied = '';
    const writeText = clipboard.writeText.bind(clipboard);
    clipboard.writeText = text => {
      if (isKeyPage()) globalThis.kioskCopied = String(text);
      return writeText(text);
    };
  }
  const shown = document.querySelector('[aria-labelledby="soloist-key-heading"] code');
  return { shown: shown?.textContent, copied: globalThis.kioskCopied };
})()`;

/** The kiosk on countdown-server: the API's origin (oauth-client.ts's knownApi) and the device secret there. */
interface Device {
  server: string;
  secret: string;
}

/** What the window has of the key. */
interface KeyOnPage {
  key: string | null;
  /** Whether its page shows or copied something, but no whole key. */
  isUnrecognised: boolean;
}

const isKeyPage = (url: string) => plainAddress(url) === SOLOIST_KEY_PAGE;

/** The key Spotify's page for it shows in this browser, or its Copy button copied, whichever window it is in. */
export async function readSoloistKey(devtools: string): Promise<KeyOnPage> {
  const page = await openPage(devtools, isKeyPage);
  if (!page) return { key: null, isUnrecognised: false };
  const connection = await connect(page.address);
  try {
    const { result } = (await connection.send('Runtime.evaluate', {
      expression: READ_PAGE,
      returnByValue: true
    })) as { result?: { value?: { shown?: string; copied?: string } } };
    const found = [result?.value?.shown, result?.value?.copied].map(text => text?.trim() ?? '').filter(Boolean);
    const key = found.find(text => KEY.test(text) && !IN_PART.test(text)) ?? null;
    return { key, isUnrecognised: key === null && found.length > 0 };
  } finally {
    connection.close();
  }
}

/** Saves the kiosk's key on countdown-server (PUT /api/devices/soloist/key), over any it had. */
export async function saveSoloistKey(
  { server, secret }: Device,
  key: string,
  sendAsDevice: SendAsDevice = deviceAuth()
): Promise<'saved' | 'failed'> {
  try {
    const response = await sendAsDevice(server, secret, bearer =>
      fetch(new URL('/api/devices/soloist/key', server), {
        method: 'PUT',
        headers: { Authorization: `Bearer ${bearer}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ api_key: key }),
        redirect: 'error',
        signal: AbortSignal.timeout(SAVE_TIMEOUT_MS)
      })
    );
    if (!response.ok) console.warn(`The Soloist key was not saved: countdown-server answered ${response.status}`);
    return response.ok ? 'saved' : 'failed';
  } catch {
    console.warn('The Soloist key was not saved: countdown-server could not be reached');
    return 'failed';
  }
}
