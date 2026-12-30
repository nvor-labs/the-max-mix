// What answers each request to the kiosk's service (server.ts), by its method and path; the routes themselves, and what
// each takes and answers, are in routes/.
// Only the app's origin is answered (CORS, and every POST and WebSocket is refused without its Origin header, so no other
// web page can trigger one). A request carries no command, only the name of one of the fixed actions in actions.ts. A
// body that is not JSON is answered 400, and one that is too large 413.
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Action } from './actions.ts';
import { parseAppLog } from './app-log.ts';
import type { Deps } from './deps.ts';
import { isLoopback } from './hotspot-portal.ts';
import { BodyError, describeError, isFromApp, parseJsonBody, sendJson } from './http.ts';
import { speakerNames, speakerVolumes, volumeStatus } from './routes/audio.ts';
import { postBluetooth, postPick, presenceStatus, sendDevices, sendMonitor } from './routes/bluetooth.ts';
import { postClaudeTurn } from './routes/claude.ts';
import { finishLightsSignIn, LIGHTS_CALLBACK, postLights, streamLights } from './routes/lights.ts';
import { handleOAuth, isOAuthRequest } from './routes/oauth.ts';
import {
  popupCodeKeyStatus,
  popupOpenStatus,
  postPopupSoloistKey,
  postPopupSoloistKeyBackground,
  postPopupSpotifyLogin
} from './routes/popup.ts';
import { getSonos, postSonos, streamSonosEvents } from './routes/sonos.ts';
import {
  ackStatus,
  brightnessStatus,
  claudeSetupStatus,
  forgetSoloistStatus,
  getLyrics,
  getScreen,
  handleHandover,
  postCspReport,
  postRegistry,
  postSoloistPerson,
  setupFinishStatus,
  streamCamera,
  timezoneStatus
} from './routes/system.ts';
import { handleTestSetup, isTestSetupRequest } from './routes/test-setup.ts';
import { listNetworks, postWifi } from './routes/wifi.ts';
import { speakerOutputs, validChoices } from './speakers.ts';

const POST_ACTIONS: Record<string, Action> = {
  '/power/restart': 'restart',
  '/power/reboot': 'reboot',
  '/power/reset': 'reset',
  '/display/wake': 'wake'
};

/** Handles the body of POST /log or /audio/route; false when it is not valid. */
async function wasAccepted(url: string, request: IncomingMessage, deps: Deps): Promise<boolean> {
  const body = await parseJsonBody(request);
  if (url === '/log') {
    const entry = parseAppLog(body);
    if (entry) deps.log(entry);
    return entry !== null;
  }
  const choices = validChoices(body);
  if (choices) await deps.route(choices);
  return choices !== null;
}

async function post(request: IncomingMessage, response: ServerResponse, deps: Deps): Promise<void> {
  const url = request.url ?? '';
  const action = POST_ACTIONS[url];
  let status = 204;
  switch (url) {
    case '/heartbeat': {
      deps.heartbeat();
      break;
    }
    case '/health/report/ack': {
      status = await ackStatus(request, deps);
      break;
    }
    case '/log':
    case '/audio/route': {
      if (!(await wasAccepted(url, request, deps))) status = 400;
      break;
    }
    case '/audio/volume': {
      status = await volumeStatus(request, deps);
      break;
    }
    case '/display/brightness': {
      status = await brightnessStatus(request, deps);
      break;
    }
    case '/clock/timezone': {
      status = await timezoneStatus(request, deps);
      break;
    }
    case '/setup/claude': {
      status = await claudeSetupStatus(request, deps);
      break;
    }
    case '/setup/finish': {
      status = await setupFinishStatus(request, deps);
      break;
    }
    case '/soloist/person': {
      await postSoloistPerson(request, response, deps);
      return;
    }
    case '/soloist/stop': {
      await deps.stopSoloist();
      break;
    }
    case '/soloist/forget': {
      status = await forgetSoloistStatus(request, deps);
      break;
    }
    case '/claude/turn': {
      await postClaudeTurn(request, response, deps);
      return;
    }
    case '/popup/open': {
      status = await popupOpenStatus(request, deps);
      break;
    }
    case '/popup/soloist-key': {
      await postPopupSoloistKey(request, response, deps);
      return;
    }
    case '/popup/soloist-key/background': {
      await postPopupSoloistKeyBackground(request, response, deps);
      return;
    }
    case '/popup/spotify-login': {
      await postPopupSpotifyLogin(request, response, deps);
      return;
    }
    case '/popup/spotify-login/key': {
      status = await popupCodeKeyStatus(request, deps);
      break;
    }
    case '/popup/close': {
      await deps.popup.close();
      break;
    }
    case '/lights/config':
    case '/lights/set':
    case '/lights/sign-in':
    case '/lights/sign-out': {
      await postLights(url, request, response, deps);
      return;
    }
    case '/sonos/play':
    case '/sonos/control':
    case '/sonos/volume':
    case '/sonos/stream':
    case '/sonos/join':
    case '/sonos/leave':
    case '/sonos/move': {
      await postSonos(request, response, deps);
      return;
    }
    case '/bluetooth/monitor': {
      const body = (await parseJsonBody(request)) as { verbose?: unknown } | null;
      if (typeof body?.verbose === 'boolean') deps.bluetoothMonitor.setVerbose(body.verbose);
      else status = 400;
      break;
    }
    case '/bluetooth/presence': {
      status = await presenceStatus(request, deps);
      break;
    }
    case '/bluetooth/pair-phone': {
      try {
        await deps.phonePairing.start();
      } catch (error) {
        sendJson(response, 503, { error: error instanceof Error ? error.message : 'Bluetooth failed.' });
        return;
      }
      break;
    }
    case '/bluetooth/pair-phone/pick': {
      await postPick(request, response, deps.phonePairing);
      return;
    }
    case '/bluetooth/pair-phone/stop': {
      await deps.phonePairing.stop();
      break;
    }
    case '/bluetooth/scan':
    case '/bluetooth/connect':
    case '/bluetooth/remove': {
      await postBluetooth(url, request, response, deps);
      return;
    }
    default: {
      if (action) await deps.perform(action);
      else status = 404;
    }
  }
  response.writeHead(status).end();
}

/** The POSTs only the copy of the app this service serves may make: the Wi-Fi ones, and the registry's. */
const LOCAL_POSTS = new Set(['/wifi/connect', '/wifi/forget', '/wifi/hotspot', '/wifi/hotspot/stop', '/registry']);

/** The other POSTs: POST /csp-report checks the origin itself, and the rest answer the app's origin only. */
async function postChecked(
  request: IncomingMessage,
  response: ServerResponse,
  origin: string,
  deps: Deps
): Promise<void> {
  if (request.url === '/csp-report') await postCspReport(request, response, origin, deps);
  else if (isFromApp(request, origin)) await post(request, response, deps);
  else response.writeHead(403).end();
}

/** One of LOCAL_POSTS. */
function postLocal(request: IncomingMessage, response: ServerResponse, origin: string, deps: Deps): Promise<void> {
  return request.url === '/registry'
    ? postRegistry(request, response, origin, deps)
    : postWifi(request, response, origin, deps);
}

async function get(url: string, response: ServerResponse, deps: Deps, isApp: boolean): Promise<void> {
  switch (url) {
    case '/wifi/status': {
      // The name of the home network is for the app's settings, not for any page that asks.
      if (isApp) sendJson(response, 200, { ssid: await deps.wifi.current(), address: deps.wifi.address() });
      else response.writeHead(403).end();

      break;
    }
    case '/wifi/saved': {
      // Like the network it is on, the networks the Pi keeps are for the app's settings only.
      if (isApp) sendJson(response, 200, { networks: await deps.wifi.saved() });
      else response.writeHead(403).end();

      break;
    }
    case '/speakers': {
      const graph = await deps.graph();
      sendJson(response, 200, {
        speakers: speakerNames(graph),
        volumes: speakerVolumes(graph),
        outputs: speakerOutputs(graph)
      });

      break;
    }
    case '/wifi/hotspot': {
      sendJson(response, 200, deps.hotspot.status());

      break;
    }
    case '/health': {
      sendJson(response, 200, { heartbeatAgeMs: deps.heartbeatAge() });

      break;
    }
    case '/setup': {
      sendJson(response, 200, { deviceId: await deps.setupDone() });

      break;
    }
    case '/screen': {
      await getScreen(response, deps, isApp);

      break;
    }
    default: {
      const file = await deps.app(url);
      if (file) {
        response
          .writeHead(200, { ...file.headers, 'Content-Type': file.type, 'Cache-Control': file.cache })
          .end(file.body);
      } else {
        response.writeHead(404).end();
      }
    }
  }
}

/** The GETs that answer the app's origin only (they make the Pi call out), and the rest (get). */
async function handleGet(
  request: IncomingMessage,
  response: ServerResponse,
  origin: string,
  deps: Deps
): Promise<void> {
  const url = request.url ?? '';
  if (url.startsWith('/lyrics?')) {
    await getLyrics(request, response, origin, deps);
    return;
  }
  // The login's way back is a page navigation from Home Assistant, so it has no origin to check: its state is checked.
  if (url === LIGHTS_CALLBACK || url.startsWith(`${LIGHTS_CALLBACK}?`)) {
    await finishLightsSignIn(url, response, origin, deps);
    return;
  }
  const appOnly = appOnlyGet(url, request, response, deps);
  if (!appOnly) await get(url, response, deps, isFromApp(request, origin));
  else if (isFromApp(request, origin)) await appOnly();
  else response.writeHead(403).end();
}

/** The GETs only the app's origin may make, as the work that answers one; null for any other URL. */
function appOnlyGet(
  url: string,
  request: IncomingMessage,
  response: ServerResponse,
  deps: Deps
): (() => Promise<void>) | null {
  if (url === '/bluetooth/devices') return () => sendDevices(response, () => deps.bluetooth.list());
  if (url === '/bluetooth/monitor') return () => sendMonitor(response, deps);
  // The Pi's version and its update's journal lines are for the app to report, not for any page that asks.
  if (url === '/health/report') {
    return async () => {
      sendJson(response, 200, await deps.healthReport.read());
    };
  }
  // The same of what the app reports as soon as it changes.
  if (url === '/health/state') {
    return async () => {
      sendJson(response, 200, await deps.healthReport.state());
    };
  }
  // Following the speakers opens a listening port on the home network, so only the app may ask.
  if (url === '/sonos/events') {
    return () => {
      streamSonosEvents(response, deps);
      return Promise.resolve();
    };
  }
  // The lights are the household's, and following them keeps a connection to Home Assistant open.
  if (url === '/lights') {
    return () => {
      sendJson(response, 200, deps.lights.status());
      return Promise.resolve();
    };
  }
  if (url === '/lights/events') {
    return () => {
      streamLights(response, deps);
      return Promise.resolve();
    };
  }
  // What the camera sees is for the app's Wi-Fi settings, not for any page that asks.
  if (url === '/camera') {
    return async () => {
      sendJson(response, 200, { available: await deps.camera.available() });
    };
  }
  // Where someone is signing in is for the setup, not for any page that asks.
  if (url === '/popup') {
    return async () => {
      sendJson(response, 200, await deps.popup.status());
    };
  }
  // Whether the Pi is on the owner's tailnet is for the debug console, not for any page that asks.
  if (url === '/tailscale/status') {
    return async () => {
      sendJson(response, 200, { state: await deps.tailscale() });
    };
  }
  if (url === '/camera/stream') return () => streamCamera(response, deps, 'scan');
  if (url === '/camera/stream?mode=clip') return () => streamCamera(response, deps, 'clip');
  // The access points around the Pi say where it is, so only the app may ask (Settings > Wi-Fi and the setup wizard).
  if (url === '/wifi/networks') return () => listNetworks(response, deps.wifi);
  // What the Pi runs and has installed is for the app's update offer, not for any page that asks.
  if (url === '/update/status') {
    return async () => {
      sendJson(response, 200, await deps.updates.status());
    };
  }
  // Each makes the Pi talk to the speakers on the home network, so only the app may ask.
  if (/^\/sonos\/(groups|now|art|stream)(\?|$)/.test(url)) return () => getSonos(request, response, deps);
  return null;
}

/** Whether the request is one of the handover's, which handleHandover answers. */
function isHandover({ method, url }: IncomingMessage): boolean {
  return url === '/handover' ? method === 'GET' || method === 'POST' : method === 'POST' && url === '/handover/done';
}

export function handleRequest(origin: string, deps: Deps) {
  return async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
    response.setHeader('X-Content-Type-Options', 'nosniff');
    // A request that did not come in on this machine's own address came over the setup hotspot, whose password anyone
    // nearby may be given: it gets the hotspot's page (hotspot-portal.ts) and nothing of the kiosk's own requests, whatever its Origin says.
    if (!isLoopback(request.socket.localAddress)) {
      await deps.hotspot.handlePortal(request, response);
      return;
    }
    response.setHeader('Access-Control-Allow-Origin', origin);
    response.setHeader('Access-Control-Allow-Methods', 'GET, POST');
    response.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    // Chromium asks before a public page reads from this machine (Private Network Access).
    response.setHeader('Access-Control-Allow-Private-Network', 'true');
    response.setHeader('Cache-Control', 'no-store');
    try {
      if (request.method === 'OPTIONS') {
        response.writeHead(204).end();
      } else if (isHandover(request)) {
        await handleHandover(request, response, origin, deps.handover);
      } else if (isOAuthRequest(request.method, request.url)) {
        await handleOAuth(request, response, origin, deps.oauth);
      } else if (isTestSetupRequest(request.url)) {
        await handleTestSetup(request, response, origin, deps.testSetup);
      } else if (request.method === 'GET') {
        await handleGet(request, response, origin, deps);
      } else if (request.method === 'POST' && LOCAL_POSTS.has(request.url ?? '')) {
        await postLocal(request, response, origin, deps);
      } else if (request.method === 'POST') {
        await postChecked(request, response, origin, deps);
      } else {
        response.writeHead(404).end();
      }
    } catch (error) {
      if (response.headersSent) {
        // A stream that had begun (events, the camera) cannot take a status any more: it is broken off instead, so
        // the error does not escape the handler and end the service.
        const path = (request.url ?? '').split('?', 1)[0];
        console.warn(`${request.method ?? ''} ${path ?? ''} broke off: ${describeError(error)}`);
        response.destroy();
      } else if (error instanceof BodyError) {
        response.writeHead(error.status).end();
      } else {
        response.writeHead(503, { 'Content-Type': 'text/plain' }).end(String(error));
      }
    }
  };
}
