// The requests for the window over the kiosk's page (popup.ts), which the setup signs in to Spotify and gets the Soloist
// key in:
//   POST /popup/open        {"url"}   opens it on that page, or has the open one go there: 204, or 400 for anything but
//                           countdown-server's page for a Spotify sign-in and Spotify's for the Soloist key
//   POST /popup/close       closes it: 204, also when there was none
//   POST /popup/soloist-key {"server", "secret"}   takes the Soloist key its page shows, if any, and saves it on
//                           countdown-server: 200 {"key"}, which says "saved" (the window closes), "none" or "failed"
//   GET  /popup             where it stands: {"url", "title"} of the page in it, or null when there is no window. It closes
//                           by itself once nobody has asked for half a minute
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Deps } from '../deps.ts';
import { parseJsonBody, sendJson } from '../http.ts';
import { popupPage } from '../popup.ts';
import { parseDevice } from './claude.ts';

/** Opens the window for the body of POST /popup/open; the status to answer with. */
export async function popupOpenStatus(request: IncomingMessage, deps: Deps): Promise<number> {
  const url = popupPage(((await parseJsonBody(request)) as { url?: unknown } | null)?.url);
  if (url === null) return 400;
  await deps.popup.open(url);
  return 204;
}

export async function postPopupSoloistKey(
  request: IncomingMessage,
  response: ServerResponse,
  deps: Deps
): Promise<void> {
  const { server, secret } = ((await parseJsonBody(request)) ?? {}) as { server?: unknown; secret?: unknown };
  const device = parseDevice(server, secret);
  if (!device) {
    response.writeHead(400).end();
    return;
  }
  const key = await deps.popup.soloistKey();
  if (key === null) {
    sendJson(response, 200, { key: 'none' });
    return;
  }
  const result = await deps.saveSoloistKey(device, key);
  if (result === 'saved') await deps.popup.close();
  sendJson(response, 200, { key: result });
}
