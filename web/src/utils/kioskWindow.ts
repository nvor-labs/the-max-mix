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

/**
 * Has the kiosk save the Soloist key the window shows on countdown-server; `none` while it shows none. The key itself
 * never comes here.
 */
export async function takeSoloistKey(server: string, secret: string): Promise<'saved' | 'none' | 'failed'> {
  const response = await post('/popup/soloist-key', { server, secret });
  return response ? ((await response.json()) as { key: 'saved' | 'none' | 'failed' }).key : 'none';
}
