// The AirDrop requests, for the setup wizard's Wi-Fi chapter (airdrop.ts), the app's origin only:
//   GET  /airdrop           {"available", "state": "idle" | "starting" | "waiting" | "received" | "failed", "name"?,
//                           "reason"? ("radio" | "timeout", with failed)}; the app asks every second
//   POST /airdrop/start     opens the window: the same body, or 409 with it on a kiosk that has no AirDrop
//   POST /airdrop/stop      closes it and forgets the picture: the same body
//   GET  /airdrop/picture   the PNG or JPEG while the state is received, or 404
// The POSTs take the radio from the Wi-Fi, so they answer only the copy of the app this service serves (LOCAL_ORIGIN).
import type { IncomingMessage, ServerResponse } from 'node:http';
import { AirdropUnavailable } from '../airdrop.ts';
import type { Deps } from '../deps.ts';
import { LOCAL_ORIGIN, sendJson } from '../http.ts';

export function sendAirdropPicture(response: ServerResponse, { airdrop }: Deps): void {
  const picture = airdrop.picture();
  if (picture) {
    response
      .writeHead(200, {
        'Content-Type': `image/${picture.type}`,
        'Content-Length': picture.bytes.length,
        'Cache-Control': 'no-store'
      })
      .end(picture.bytes);
  } else {
    response.writeHead(404).end();
  }
}

/** POST /airdrop/start and /airdrop/stop. */
export function postAirdrop(
  request: IncomingMessage,
  response: ServerResponse,
  origin: string,
  { airdrop }: Deps
): void {
  if (origin !== LOCAL_ORIGIN || request.headers.origin !== LOCAL_ORIGIN) {
    response.writeHead(403).end();
    return;
  }
  if (request.url === '/airdrop/stop') {
    sendJson(response, 200, airdrop.stop());
    return;
  }
  try {
    sendJson(response, 200, airdrop.start());
  } catch (error) {
    if (!(error instanceof AirdropUnavailable)) throw error;
    sendJson(response, 409, airdrop.status());
  }
}
