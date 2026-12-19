// The requests for Home Assistant's lights (lights.ts), the ones the kiosk's config allows; the app's origin only:
//   POST /lights/config     {"server", "secret"}   read the kiosk's config from countdown-server for its lights: 200, the
//                           status: {"state": "off" | "signed-out" | "connecting" | "ready" | "unreachable",
//                           "lights": [{"id", "name", "on", "brightness", "dimmable", "colour", "colourful", "available"}]}
//   GET  /lights            the status
//   GET  /lights/events     server-sent events: the status now, and again after every change
//   POST /lights/set        {"id", "on", "brightness"?: 1-100, "colour"?: {"hue", "saturation"} | {"kelvin"}}
//                           switch a light: 204, 403 for one that is not allowed, 409 while not signed in, 502 when
//                           Home Assistant did not do it
//   POST /lights/sign-in    start a sign-in to Home Assistant: 200 {"url"}, its login page for the kiosk's browser to
//                           go to (the watchdog then gives the app ten minutes to come back); 409 without lights
//   GET  /lights/callback?code=&state=   where that login comes back to, from Home Assistant's page and so from no
//                           origin: only the state made at the start is taken, once. Keeps the sign-in and sends the
//                           browser back to the app's plain address (303), whether or not it worked
//   POST /lights/sign-out   forget the sign-in to Home Assistant: 204
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Deps } from '../deps.ts';
import { KEEP_ALIVE_MS, LOCAL_ORIGIN, parseJsonBody, sendJson, writeOpen } from '../http.ts';
import { validConfigRequest, validSetRequest } from '../lights.ts';
import type { LightsStatus, SetResult } from '../lights.ts';

const SET_LIGHT_STATUS: Record<SetResult, number> = { done: 204, 'not-allowed': 403, 'not-ready': 409, failed: 502 };

/** POST /lights/config: reads the kiosk's config for its lights; answers where they stand. */
async function postLightsConfig(request: IncomingMessage, response: ServerResponse, deps: Deps): Promise<void> {
  const configRequest = validConfigRequest(await parseJsonBody(request));
  if (configRequest === null) {
    response.writeHead(400).end();
    return;
  }
  sendJson(response, 200, await deps.lights.configure(configRequest));
}

/** POST /lights/set: switches one of the allowed lights; the status to answer with. */
async function setLightStatus(request: IncomingMessage, deps: Deps): Promise<number> {
  const change = validSetRequest(await parseJsonBody(request));
  return change === null ? 400 : SET_LIGHT_STATUS[await deps.lights.set(change)];
}

/** The lights' POSTs: the config to read, a light to switch, and signing in and out. */
export async function postLights(
  url: string,
  request: IncomingMessage,
  response: ServerResponse,
  deps: Deps
): Promise<void> {
  if (url === '/lights/config') {
    await postLightsConfig(request, response, deps);
    return;
  }
  if (url === '/lights/sign-in') {
    const login = deps.lights.startSignIn();
    if (login === null) response.writeHead(409).end();
    else sendJson(response, 200, { url: login });
    return;
  }
  if (url === '/lights/sign-out') await deps.lights.signOut();
  response.writeHead(url === '/lights/set' ? await setLightStatus(request, deps) : 204).end();
}

/** Where Home Assistant's login comes back to (GET /lights/callback), which is this service's own address. */
export const LIGHTS_CALLBACK = '/lights/callback';

/**
 * GET /lights/callback: the kiosk's browser, back from Home Assistant's login with a one-time code. Whatever comes of
 * it, the browser goes on to the app, whose Lights tab shows whether the kiosk is signed in. The app's plain address,
 * like the Spotify sign-in's way back: the app remembers ?kiosk=1 and the Pi's version from its first load, and an
 * address with ?kiosk=1 but no ?pi_ref= would make it forget the version (web/src/utils/kiosk.ts).
 */
export async function finishLightsSignIn(
  url: string,
  response: ServerResponse,
  origin: string,
  deps: Deps
): Promise<void> {
  const query = new URL(url, LOCAL_ORIGIN).searchParams;
  const state = query.get('state');
  const code = query.get('code');
  if (state && code) await deps.lights.finishSignIn(state, code);
  response.writeHead(303, { Location: `${origin || LOCAL_ORIGIN}/` }).end();
}

/** GET /lights/events: sends where the lights stand now, and again after every change, until the app goes away. */
export function streamLights(response: ServerResponse, deps: Deps): void {
  response.writeHead(200, { 'Content-Type': 'text/event-stream' });
  const send = (status: LightsStatus) => {
    writeOpen(response, `data: ${JSON.stringify(status)}\n\n`);
  };
  send(deps.lights.status());
  const stop = deps.lights.add(send);
  const keepAlive = setInterval(() => {
    writeOpen(response, ': still here\n\n');
  }, KEEP_ALIVE_MS);
  response.once('close', () => {
    clearInterval(keepAlive);
    stop();
  });
}
