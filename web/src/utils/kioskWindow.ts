// The window over the kiosk's page (server/src/popup.ts), which the setup signs in to Spotify and gets the Soloist key in.
import { KIOSK_SERVICE } from './kioskService';

/** How often the kiosk is asked where the window stands; it closes a window nobody asks after. */
export const WINDOW_POLL_MS = 1000;

/** What the window shows: nothing yet, a page (its address and title), or no window. */
export type WindowPage = 'opening' | 'closed' | (string & {});

async function post(path: string, body: object = {}): Promise<Response | null> {
  try {
    const response = await fetch(`${KIOSK_SERVICE}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      // The page may be about to go.
      keepalive: true
    });
    return response.ok ? response : null;
  } catch {
    return null;
  }
}

/** Opens the window on `url`, or has the open one go there; whether it could. */
export const openWindow = async (url: string): Promise<boolean> => (await post('/popup/open', { url })) !== null;

export const closeWindow = async (): Promise<void> => {
  await post('/popup/close');
};

/** What the window shows, or null when the kiosk did not answer. */
export async function askWindowPage(): Promise<WindowPage | null> {
  try {
    const response = await fetch(`${KIOSK_SERVICE}/popup`);
    if (!response.ok) return null;
    const status = (await response.json()) as { url: string; title: string } | null;
    if (!status) return 'closed';
    return status.url ? `${status.url} ${status.title}` : 'opening';
  } catch {
    return null;
  }
}

/** What Spotify's login page in the window has a box for: null for neither, or no such page. */
export type LoginBox = 'email' | 'code' | null;

/**
 * Has the kiosk type the email or the code the owner's phone left on countdown-server into Spotify's login page, once it
 * is there and the page has a box for it. Neither ever comes here.
 */
export async function typeSpotifyLogin(server: string, secret: string): Promise<LoginBox> {
  const response = await post('/popup/spotify-login', { server, secret });
  return response ? ((await response.json()) as { box: LoginBox }).box : null;
}

/** Presses a number key, Backspace or Enter in that page's box for the code. */
export const pressCodeKey = async (key: string): Promise<void> => {
  await post('/popup/spotify-login/key', { key });
};

/** What comes of asking the kiosk for the key: it was saved, there is none yet, or it could not be saved. */
export type KeyResult = 'saved' | 'none' | 'failed';

/**
 * Has the kiosk save the Soloist key the surfaced window shows on countdown-server; `none` while it shows none. The key
 * itself never comes here.
 */
export async function takeSoloistKey(server: string, secret: string): Promise<KeyResult> {
  const response = await post('/popup/soloist-key', { server, secret });
  return response ? ((await response.json()) as { key: KeyResult }).key : 'none';
}

/**
 * Has the kiosk read the key off the dashboard in a background page of the signed-in window and save it, with nothing
 * shown; `none` while it is not there yet (a fresh account with terms to accept, for which the window is surfaced
 * instead). The key itself never comes here.
 */
export async function grabSoloistKey(server: string, secret: string): Promise<KeyResult> {
  const response = await post('/popup/soloist-key/background', { server, secret });
  return response ? ((await response.json()) as { key: KeyResult }).key : 'none';
}
