// The kiosk's Soloist API key, taken off Spotify's own page: during the setup its owner makes the key in the window over
// the app (popup.ts), and this reads it there and saves it on countdown-server, so nobody has to copy it. It never reaches
// the app's page or Claude (claude/page.ts hides it), and is never logged.
import { SOLOIST_KEY_PAGE } from '../../shared/src/soloist.ts';
import { deviceAuth } from './device-auth.ts';
import type { SendAsDevice } from './device-auth.ts';
import { connect, openPage } from './devtools.ts';

/** A whole key. One shown in part (with dots or stars in it, or cut short) is none. */
const KEY = /^spak_[\w-]{20,}$/;
const SAVE_TIMEOUT_MS = 15_000;

// Run in the page, as it is after its own scripts: every word on it and in its boxes.
const WORDS_ON_PAGE = `[...document.querySelectorAll('input, textarea')].map(box => box.value)
  .concat(document.body.innerText.split(/\\s+/))`;
// What the page's own Copy button put there, for a page that shows the key only in part.
const COPIED = 'navigator.clipboard.readText()';

/** The kiosk on countdown-server: the API's origin (oauth-client.ts's knownApi) and the device secret there. */
interface Device {
  server: string;
  secret: string;
}

/** Spotify's dashboard, not its documentation, which may show an example of a key. */
function isDashboard(url: string): boolean {
  const { origin, pathname } = new URL(url);
  return origin === new URL(SOLOIST_KEY_PAGE).origin && pathname.split('/').includes('dashboard');
}

const keyAmong = (words: unknown): string | null =>
  (Array.isArray(words) ? words : [words])
    .filter(word => typeof word === 'string')
    .map(word => word.trim())
    .find(word => KEY.test(word)) ?? null;

/** The key the page in this browser shows, or its Copy button copied; null while there is none. */
export async function readSoloistKey(devtools: string): Promise<string | null> {
  const page = await openPage(devtools);
  if (!page || !isDashboard(page.url)) return null;
  const connection = await connect(page.address);
  const evaluate = async (expression: string) => {
    const { result } = (await connection.send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true
    })) as { result?: { value?: unknown } };
    return result?.value;
  };
  try {
    const shown = keyAmong(await evaluate(WORDS_ON_PAGE));
    if (shown !== null) return shown;
    await connection.send('Browser.grantPermissions', { permissions: ['clipboardReadWrite'] });
    return keyAmong(await evaluate(COPIED));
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
