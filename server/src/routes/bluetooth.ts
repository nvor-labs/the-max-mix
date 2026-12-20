// The Bluetooth requests:
//   GET  /bluetooth/devices   {"devices": [{"address", "name", "paired", "connected"}, …]}   the Bluetooth speakers BlueZ knows
//   POST /bluetooth/scan      look for speakers for 30 seconds, or until the next connect, remove or scan: the same answer,
//                             which GET /bluetooth/devices gives meanwhile as they are found, or 503 {"error"}: a safe message
//   POST /bluetooth/connect   {"address"}   pair (if needed), trust and connect: {"ok": true} or {"ok": false, "error"}
//   POST /bluetooth/remove    {"address"}   forget a speaker, or a phone "Pair my phone" paired
//   GET  /bluetooth/monitor   for the debug console (bluetooth-monitor.ts): {"adapter", "devices": the paired ones,
//                             "nearby": unpaired devices heard in the last minute, "verbose",
//                             "log": [{"id", "time", "message"}], "pairing", "phones": [{"address", "name",
//                             "isHere", "lastSeen"}] (presence.ts), "presenceChecking": whether a watch began so
//                             lately that a phone not heard yet may still be heard}, or 503 {"error"}
//   POST /bluetooth/monitor   {"verbose": true}: log unpaired devices too
//   POST /bluetooth/presence  {"watch": true}: listen for the saved phones for two minutes (the person switcher is
//                             open) and ping the ones not heard at once, {"watch": false}: stop
//   POST /bluetooth/pair-phone   look for phones for two minutes so one can be picked and paired (phone-pairing.ts): 204,
//                                or 503 {"error"}; its progress is "pairing" in GET /bluetooth/monitor: {"state": "idle" |
//                                "scanning" | "pairing" | "paired" | "failed", "secondsLeft"?, "nearby"?: [{"address",
//                                "name"}], "name"?, "code"?, "isConfirmed"?, "phone"?: {"address", "name"}, "error"?}
//   POST /bluetooth/pair-phone/pick   {"address"} of a phone in "nearby": pair with it: 204, or 409 {"error"}
//   POST /bluetooth/pair-phone/stop   stop looking
import type { IncomingMessage, ServerResponse } from 'node:http';
import { UNAVAILABLE as BLUETOOTH_UNAVAILABLE } from '../bluetooth-monitor.ts';
import { BluetoothError, parseAddress } from '../bluetooth.ts';
import type { BluetoothDevice } from '../bluetooth.ts';
import type { Deps } from '../deps.ts';
import { parseJsonBody, sendJson } from '../http.ts';

/** How long POST /bluetooth/pair-phone/pick waits to hear that a pick was refused before answering 204. */
const PICK_ANSWER_MS = 500;

/** Sends the Bluetooth speakers (or the safe message of why not) as JSON. */
export async function sendDevices(response: ServerResponse, devices: () => Promise<BluetoothDevice[]>): Promise<void> {
  try {
    sendJson(response, 200, { devices: await devices() });
  } catch (error) {
    sendJson(response, 503, { error: error instanceof BluetoothError ? error.message : 'Bluetooth failed.' });
  }
}

/** GET /bluetooth/monitor: what BlueZ reports, or 503 when it is not there. */
export async function sendMonitor(response: ServerResponse, deps: Deps): Promise<void> {
  try {
    const snapshot = await deps.bluetoothMonitor.snapshot();
    const presence = await deps.presence.status();
    sendJson(response, 200, {
      ...snapshot,
      pairing: deps.phonePairing.status(),
      phones: presence.phones,
      presenceChecking: presence.isChecking
    });
  } catch {
    sendJson(response, 503, { error: BLUETOOTH_UNAVAILABLE });
  }
}

export async function postBluetooth(
  url: string,
  request: IncomingMessage,
  response: ServerResponse,
  { bluetooth, phonePairing }: Pick<Deps, 'bluetooth' | 'phonePairing'>
): Promise<void> {
  if (url === '/bluetooth/scan') {
    await sendDevices(response, () => bluetooth.scan());
    return;
  }
  const body = (await parseJsonBody(request)) as { address?: unknown } | null;
  const address = parseAddress(body?.address);
  if (!address) {
    response.writeHead(400).end();
  } else if (url === '/bluetooth/remove') {
    try {
      await bluetooth.remove(address);
      await phonePairing.forget(address);
    } catch (error) {
      // The speaker stays in the app's list, which is how a failed forget shows.
      console.warn(`bluetooth: remove failed: ${String(error)}`);
    }
    response.writeHead(204).end();
  } else {
    try {
      sendJson(response, 200, await bluetooth.connect(address));
    } catch (error) {
      sendJson(response, 200, {
        ok: false,
        error: error instanceof BluetoothError ? error.message : 'Bluetooth failed.'
      });
    }
  }
}

/** What went wrong with `work`, or null when it went fine. */
async function refusalOf(work: Promise<void>): Promise<string | null> {
  try {
    await work;
    return null;
  } catch (error) {
    return error instanceof Error ? error.message : 'Bluetooth failed.';
  }
}

/**
 * POST /bluetooth/pair-phone/pick: answered once the pick is taken (or refused). The pairing itself waits for the phone
 * and shows in the status.
 */
export async function postPick(
  request: IncomingMessage,
  response: ServerResponse,
  phonePairing: Deps['phonePairing']
): Promise<void> {
  const address = parseAddress(((await parseJsonBody(request)) as { address?: unknown } | null)?.address);
  if (!address) {
    response.writeHead(400).end();
    return;
  }
  const refused = await Promise.race([
    refusalOf(phonePairing.pick(address)),
    new Promise<null>(resolve => {
      setTimeout(() => {
        resolve(null);
      }, PICK_ANSWER_MS);
    })
  ]);
  if (refused) sendJson(response, 409, { error: refused });
  else response.writeHead(204).end();
}

/** POST /bluetooth/presence: starts or stops listening for the saved phones; the status to answer with. */
export async function presenceStatus(request: IncomingMessage, deps: Deps): Promise<number> {
  const body = (await parseJsonBody(request)) as { watch?: unknown } | null;
  if (body?.watch === true) deps.presence.watch();
  else if (body?.watch === false) deps.presence.unwatch();
  else return 400;
  return 204;
}
