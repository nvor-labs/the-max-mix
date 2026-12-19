// The Wi-Fi requests:
//   GET  /wifi/status       {"ssid": "Home", "address": "192.168.1.42"}: the network the Wi-Fi is on and the Pi's IPv4
//                           address on it, each or null (the app's origin only)
//   GET  /wifi/networks     {"networks": [{"ssid", "signal", "bars", "security"}, …]}   or 503 {"error"}: a safe message
//                           (the app's origin only)
//   POST /wifi/connect      {"ssid", "password", "hidden", "security"}   join a network: {"ok": true} or {"ok": false, "error"};
//                           once joined, the Pi forgets every other saved network, so it keeps only the one it is on
//   GET  /wifi/saved        {"networks": ["Home"]}: the network the Pi keeps, to join again (the app's origin only)
//   POST /wifi/forget       {"ssid"}   delete the Pi's saved connections to a network: {"ok": true} or {"ok": false, "error"}
//   POST /wifi/hotspot      start a setup hotspot for a phone (hotspot.ts): {"ssid", "password", "url", "wifiQr", "urlQr"}
//                           or 503 {"error"}   POST /wifi/hotspot/stop  end it
//                           GET /wifi/hotspot  {"state": "idle" | "running" | "connected" | "joining" | "joined" | "failed", "error"?,
//                           "ssid"? (the network being joined)}
// The Wi-Fi requests are for the app's Settings > Wi-Fi, which opens by itself when the kiosk starts with no network: the
// app works offline because this service serves it. The POSTs that change the network answer only that copy
// (LOCAL_ORIGIN), never a hosted app.
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Deps, Wifi } from '../deps.ts';
import { HotspotError } from '../hotspot.ts';
import { describeError, LOCAL_ORIGIN, parseJsonBody, sendJson } from '../http.ts';
import { parseConnectRequest, parseForgetRequest } from '../nmcli.ts';
import type { ConnectResult } from '../nmcli.ts';

export async function listNetworks(response: ServerResponse, wifi: Wifi): Promise<void> {
  try {
    sendJson(response, 200, { networks: await wifi.scan() });
  } catch (error) {
    // nmcli.ts rejects with a message that is safe to show.
    sendJson(response, 503, { error: error instanceof Error ? error.message : String(error) });
  }
}

/** POST /wifi/connect: joins the network, or null for a bad request. */
const joinWifi = (body: unknown, wifi: Wifi): Promise<ConnectResult> | null => {
  const join = parseConnectRequest(body);
  return join ? wifi.connect(join) : null;
};

/** POST /wifi/forget: forgets the network, or null for a bad request. */
const forgetWifi = (body: unknown, wifi: Wifi): Promise<ConnectResult> | null => {
  const ssid = parseForgetRequest(body);
  return ssid === null ? null : wifi.forget(ssid);
};

/** The Wi-Fi POSTs: the app's origin only, since each changes the network or the radio. */
export async function postWifi(
  request: IncomingMessage,
  response: ServerResponse,
  origin: string,
  deps: Deps
): Promise<void> {
  const { wifi } = deps;
  // Only the copy of the app this service serves changes the network, never a page from elsewhere, so a hosted app
  // origin (kiosk_app_origin before the move to the Pi) cannot.
  if (origin !== LOCAL_ORIGIN || request.headers.origin !== LOCAL_ORIGIN) {
    response.writeHead(403).end();
    return;
  }
  if (request.url === '/wifi/hotspot') {
    try {
      sendJson(response, 200, await deps.hotspot.start());
    } catch (error) {
      console.warn(`wifi: hotspot did not start: ${describeError(error)}`);
      const message = error instanceof HotspotError ? error.message : 'The hotspot could not be started.';
      sendJson(response, 503, { error: message });
    }
    return;
  }
  if (request.url === '/wifi/hotspot/stop') {
    await deps.hotspot.stop();
    response.writeHead(204).end();
    return;
  }
  const body = await parseJsonBody(request);
  const answer = request.url === '/wifi/forget' ? forgetWifi(body, wifi) : joinWifi(body, wifi);
  const result = await answer;
  if (result) sendJson(response, 200, result);
  else response.writeHead(400).end();
}
