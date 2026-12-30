// The requests about the Pi and the kiosk itself:
//   GET  /tailscale/status  {"state": "off" | "not-joined" | "waiting" | "joined" | "unknown"}: whether the Pi is on the
//                           owner's tailnet, for the debug console (tailscale.ts): "waiting" for the admin's approval,
//                           "unknown" when Tailscale would not say (the app's origin only)
//   GET  /camera            {"available": true}: whether the kiosk has a camera (camera.ts; the app's origin only)
//   GET  /camera/stream     the camera's picture while the request is open, as multipart/x-mixed-replace JPEG frames, for
//                           reading a Wi-Fi QR code held up to it; the camera is on only meanwhile, three minutes at
//                           most. 404 without a camera (the app's origin only). ?mode=clip: a small picture at 15 frames a
//                           second, for a video message
//   GET  /lyrics?title=&artist=&duration=   lyrics from LRCLIB, Musixmatch, NetEase, QQ Music or KuGou (lyrics.ts):
//                           {"source"} and "lrc" (synced, timed word by word when a source has that), "plain" (text
//                           only) or "instrumental": true; the duration in ms is optional;
//                           404: none found, 502: the sources could not be reached
//   POST /display/brightness   {"percent": 1-100, "fade"?: true}   set the screen's backlight, fading to it over 1.5 s
//                           with "fade" (backlight.ts): 204 once the fade has begun, or 404 for a screen with none (GET
//                           /screen says which: "brightness_control")
//   POST /soloist/person   {"person", "server", "secret"}   run Spotify Soloist for the active person (their Spotify ID),
//                           with their key from countdown-server (soloist.ts): 200 {"state"}
//   POST /soloist/stop      stop it, when nobody is active on the kiosk: 204
//   POST /soloist/forget   {"person"}   delete the Spotify session it keeps for that person, and stop it if it plays
//                           for them: 204
//   POST /setup/claude      {"on": boolean}   keep whether Claude guides the setup (claude-setup.ts), which the page is
//                           told in <meta name="claude-setup"> (app-files.ts): 204
//   POST /setup/finish      {"timezone"?: "America/New_York", "deviceId"?}   the setup wizard's Done: keep the device
//                           that finished (setup-done.ts), set the Pi's time zone to the config's (400: no zone's
//                           name or device ID, 422: a zone tzdata doesn't have), then restart the session once,
//                           whether or not the zone changed: 204
//   GET  /setup             {"deviceId"}: the device that finished its setup on this Pi, or null
//   POST /power/restart, /power/reboot   restart the kiosk, reboot the Pi; /power/reset   an image-based Pi's factory
//                           reset (kiosk-reset): wipe /data and reboot; /display/wake   turn the screen on: 204
//   GET  /update/status     what the Pi runs and has installed, with no look at the channel (image-update.ts status):
//                           {"channel", "current", "installed", "failed", "busy", "offeredAt"} (the app's origin only)
//   POST /csp-report        the app's Content-Security-Policy violations, from Chromium (csp-report.ts): one journal
//                           line each, at most 30 a minute (204; 415 for another media type; 403 from another origin)
//   GET  /health            {"heartbeatAgeMs"}: how long ago the app last sent a heartbeat, or null; for kiosk-health
//   GET  /health/report     the kiosk's health report (health-report.ts; countdown-api's KioskHealthReport):
//                           {"version", "update_failure", "vitals", "errors", "serial", "tailscale_node_id",
//                           "tailscale_name", "registry_device_id"},
//                           with a failure until a taken report carried it, and the errors since the last taken one; and for the app, "errors_cursor" (how
//                           far the errors go, or null) and "tailscale" (as /tailscale/status) (the app's origin only)
//   GET  /health/state      {"version", "under_voltage", "tailscale"}: what of the report is sent as soon as it
//                           changes, which the app asks for every 5 seconds (the app's origin only)
//   POST /health/report/ack {"at"?, "errors_cursor"?}   countdown-server took the report carrying the failure of that
//                           time, the errors as far as that cursor, or both (204; 400 for neither)
//   POST /registry          {"api", "deviceId", "secret"}   the app's identity on countdown-server, kept for the updater
//                           when that is the production registry (registry.ts): 204, or 409 for another server; the
//                           copy of the app this service serves only. A kept identity also starts
//                           kiosk-tailscale-join.service, which joins the owner's tailnet with it as root
import type { IncomingMessage, ServerResponse } from 'node:http';
import { isFadeAsked, validBrightness } from '../backlight.ts';
import type { CameraMode } from '../camera.ts';
import { describeViolation, isReportType, parseCspReport } from '../csp-report.ts';
import type { Deps } from '../deps.ts';
import { MAX_HANDOVER, parseHandover } from '../handover.ts';
import type { HandoverStore } from '../handover.ts';
import { parseTaken } from '../health-report.ts';
import { describeError, isFromApp, LOCAL_ORIGIN, MAX_BODY, parseJsonBody, sendJson } from '../http.ts';
import { parseLyricsQuery } from '../lyrics.ts';
import { parseHandedIdentity, REGISTRY_API } from '../registry.ts';
import { parseDeviceId } from '../setup-done.ts';
import { validSoloistPerson, validSoloistRequest } from '../soloist.ts';
import { validTimezone } from '../timezone.ts';

/** The largest report body read: Chromium batches the Reporting API's reports. */
const MAX_CSP_REPORT = 16_384;

/**
 * POST /csp-report: writes each violation to the journal. Chromium sends report-uri's reports with the page's origin
 * and Sec-Fetch-Site same-origin; the Reporting API's uploads leave the browser's network service, so a missing or
 * "null" Origin is taken too. Another page's origin is refused, and the journal takes at most 30 lines a minute.
 */
export async function postCspReport(
  request: IncomingMessage,
  response: ServerResponse,
  origin: string,
  deps: Deps
): Promise<void> {
  const from = request.headers.origin;
  if (from !== undefined && from !== 'null' && from !== origin && from !== LOCAL_ORIGIN) {
    response.writeHead(403).end();
    return;
  }
  if (!isReportType(request.headers['content-type'])) {
    response.writeHead(415).end();
    return;
  }
  const violations = parseCspReport(await parseJsonBody(request, MAX_CSP_REPORT));
  for (const found of violations) {
    deps.cspLog({ level: 'warn', source: '', message: describeViolation(found) });
  }
  response.writeHead(204).end();
}

/** POST /health/report/ack: keeps what countdown-server took with a report; the status to answer with. */
export async function ackStatus(request: IncomingMessage, deps: Deps): Promise<number> {
  const taken = parseTaken(await parseJsonBody(request));
  if (taken === null) return 400;
  await deps.healthReport.ack(taken);
  return 204;
}

/** POST /soloist/person: runs Soloist for the person now active on the kiosk; answers its state. */
export async function postSoloistPerson(request: IncomingMessage, response: ServerResponse, deps: Deps): Promise<void> {
  const soloistRequest = validSoloistRequest(await parseJsonBody(request));
  if (soloistRequest === null) {
    response.writeHead(400).end();
    return;
  }
  sendJson(response, 200, { state: await deps.soloist(soloistRequest) });
}

/** POST /soloist/forget: forgets a person's Spotify session; the status to answer with. */
export async function forgetSoloistStatus(request: IncomingMessage, deps: Deps): Promise<number> {
  const person = validSoloistPerson(await parseJsonBody(request));
  if (person === null) return 400;
  await deps.forgetSoloist(person);
  return 204;
}

/** GET /screen: the screen, and to the app which Pi it is, both of which it registers with. 503 with no screen. */
export async function getScreen(response: ServerResponse, deps: Deps, isApp: boolean): Promise<void> {
  const screen = await deps.screen();
  if (!screen) {
    response.writeHead(503).end();
    return;
  }
  const serial = isApp ? await deps.serial() : null;
  sendJson(response, 200, { ...screen, ...(serial !== null && { serial }) });
}

/** Sets the screen's backlight from the body of POST /display/brightness; the status to answer with. */
export async function brightnessStatus(request: IncomingMessage, deps: Deps): Promise<number> {
  const body = await parseJsonBody(request);
  const percent = validBrightness(body);
  if (percent === null) return 400;
  return (await deps.setBrightness(percent, isFadeAsked(body))) === 0 ? 404 : 204;
}

/** POST /clock/timezone: 400 for a body with no zone's name, 422 for a name tzdata doesn't have, else 204. */
export async function timezoneStatus(request: IncomingMessage, deps: Deps): Promise<number> {
  const zone = validTimezone(await parseJsonBody(request));
  if (zone === null) return 400;
  return (await deps.setTimezone(zone)) === 'unknown' ? 422 : 204;
}

/** Keeps the body of POST /setup/claude; the status to answer with. */
export async function claudeSetupStatus(request: IncomingMessage, deps: Deps): Promise<number> {
  const isOn = ((await parseJsonBody(request)) as { on?: unknown } | null)?.on;
  if (typeof isOn !== 'boolean') return 400;
  await deps.setClaudeSetup(isOn);
  return 204;
}

/**
 * POST /setup/finish: the setup wizard's Done. 400 for a timezone that is no zone's name, 422 for a name tzdata doesn't
 * have, else 204, and the session restarts a moment later. The dashboard that comes back then finds the zone set
 * already, so its own POST /clock/timezone restarts nothing (#887: that restart, over the dashboard, was a flicker).
 * The device ID it is given is kept first (setup-done.ts), so the app that comes back knows the setup is done even when
 * Chromium was stopped before it wrote its own storage out.
 */
export async function setupFinishStatus(request: IncomingMessage, deps: Deps): Promise<number> {
  const body = (await parseJsonBody(request, MAX_BODY, {})) as { timezone?: unknown; deviceId?: unknown } | null;
  const asked = body?.timezone ?? null;
  const zone = asked === null ? null : validTimezone(body);
  if (asked !== null && zone === null) return 400;
  const deviceId = parseDeviceId(body?.deviceId);
  if (deviceId === null && body?.deviceId !== undefined) return 400;
  return (await deps.finishSetup(zone, deviceId)) === 'unknown' ? 422 : 204;
}

/** GET /lyrics: the app's origin only, since each request makes the Pi call out to the lyrics sources. */
export async function getLyrics(
  request: IncomingMessage,
  response: ServerResponse,
  origin: string,
  deps: Deps
): Promise<void> {
  const query = parseLyricsQuery(new URL(request.url ?? '', LOCAL_ORIGIN).searchParams);
  if (!isFromApp(request, origin)) {
    response.writeHead(403).end();
  } else if (query) {
    // The app hangs up when it moves on to another song; the lookup then stops asking the sources.
    const gone = new AbortController();
    response.once('close', () => {
      gone.abort();
    });
    try {
      const hit = await deps.lyrics(query, gone.signal);
      if (hit) sendJson(response, 200, hit);
      else response.writeHead(404).end();
    } catch {
      if (!gone.signal.aborted) response.writeHead(502).end();
    }
  } else {
    response.writeHead(400).end();
  }
}

/**
 * POST /registry: keeps the app's identity on countdown-server when that server is the production registry, which the
 * updater asks for the Pi's channel. Only the copy of the app this service serves, never a hosted one. With the identity
 * kept, the Pi can join the owner's tailnet (kiosk-tailscale-join.service, as root, which reads the identity itself).
 */
export async function postRegistry(
  request: IncomingMessage,
  response: ServerResponse,
  origin: string,
  deps: Deps
): Promise<void> {
  if (origin !== LOCAL_ORIGIN || request.headers.origin !== LOCAL_ORIGIN) {
    response.writeHead(403).end();
    return;
  }
  const handed = parseHandedIdentity(await parseJsonBody(request));
  if (!handed) {
    response.writeHead(400).end();
    return;
  }
  if (handed.api !== REGISTRY_API) {
    response.writeHead(409).end();
    return;
  }
  await deps.registry.save(handed.identity);
  try {
    await deps.perform('tailscale-join');
  } catch (error) {
    // The identity is kept all the same; the next network connection starts the join again (50-kiosk-online).
    console.warn(`registry: could not start kiosk-tailscale-join.service: ${describeError(error)}`);
  }
  response.writeHead(204).end();
}

/**
 * The handover (handover.ts). Only the hosted app may hand its data over (POST /handover), and only the local copy may
 * take it (GET /handover) and have it deleted (POST /handover/done).
 */
export async function handleHandover(
  request: IncomingMessage,
  response: ServerResponse,
  origin: string,
  store: HandoverStore
): Promise<void> {
  const isLocal = origin === LOCAL_ORIGIN && isFromApp(request, origin);
  if (request.method === 'POST' && request.url === '/handover') {
    if (origin === LOCAL_ORIGIN || request.headers.origin !== origin) {
      response.writeHead(403).end();
      return;
    }
    const handover = parseHandover(await parseJsonBody(request, MAX_HANDOVER));
    if (handover) await store.save(handover);
    response.writeHead(handover ? 204 : 400).end();
  } else if (!isLocal) {
    response.writeHead(403).end();
  } else if (request.method === 'GET') {
    const handover = await store.read();
    if (handover) sendJson(response, 200, { items: handover });
    else response.writeHead(404).end();
  } else {
    await store.remove();
    response.writeHead(204).end();
  }
}

const FRAME_BOUNDARY = 'frame';

/** GET /camera/stream: sends the camera's frames until the app goes away or the camera stops. */
export async function streamCamera(response: ServerResponse, deps: Deps, mode: CameraMode): Promise<void> {
  if (!(await deps.camera.available())) {
    response.writeHead(404).end();
    return;
  }
  if (response.writableEnded || response.destroyed) return;
  response.writeHead(200, {
    'Content-Type': `multipart/x-mixed-replace; boundary=${FRAME_BOUNDARY}`,
    'Cache-Control': 'no-store'
  });
  // The page learns that the stream is open before the first frame comes.
  response.flushHeaders();
  const stop = deps.camera.watch(
    {
      frame: jpeg => {
        // A page that is behind gets the next frame instead of a queue of old ones, and an ended stream none.
        if (response.writableNeedDrain || response.writableEnded) return;
        response.write(`--${FRAME_BOUNDARY}\r\nContent-Type: image/jpeg\r\nContent-Length: ${jpeg.length}\r\n\r\n`);
        response.write(jpeg);
        response.write('\r\n');
      },
      end: () => {
        response.end();
      }
    },
    mode
  );
  response.once('close', stop);
}
