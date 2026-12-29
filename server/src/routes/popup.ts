// The requests for the window over the kiosk's page (popup.ts), which the setup signs in to Spotify in:
//   POST /popup/open        {"url"}   opens it on that page, in place of the one there is: 204, or 400 for anything but
//                           countdown-server's page for a Spotify sign-in
//   POST /popup/close       closes it: 204, also when there was none
//   GET  /popup             where it stands: {"url", "title"} of the page in it, or null when there is no window. It closes
//                           by itself once nobody has asked for ten seconds
import type { IncomingMessage } from 'node:http';
import type { Deps } from '../deps.ts';
import { parseJsonBody } from '../http.ts';
import { signInPage } from '../popup.ts';

/** Opens the window for the body of POST /popup/open; the status to answer with. */
export async function popupOpenStatus(request: IncomingMessage, deps: Deps): Promise<number> {
  const url = signInPage(((await parseJsonBody(request)) as { url?: unknown } | null)?.url);
  if (url === null) return 400;
  await deps.popup.open(url);
  return 204;
}
