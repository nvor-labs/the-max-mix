// The kiosk's health report to countdown-server (POST /api/devices/health, countdown-api's reportHealth): the version it
// runs, its status, its Pi's vitals, which Pi it is and its Tailscale node, what it logged as a warning or worse, and a
// failed nightly update's journal lines.
// The server keeps the latest status and vitals, and forwards the lines to VictoriaLogs. The Pi's service makes its half
// (GET /health/report, server/src/health-report.ts); this puts the app's status (status.ts) with it and sends it with
// the device secret, which stays here. Once the server has taken a report with a failure or errors, the service is told
// (POST /health/report/ack), so each goes once.
//
// It reports a minute after the page starts, every 15 minutes, and soon after the app's status changes. The nightly
// update ends by restarting the kiosk, which starts the page again, so a report follows each nightly run. All of it is
// best effort and silent.

import type { KioskHealthReport } from 'countdown-api';
import { reportHealth } from '../../../vendor/countdown-api/src/countdown_api/client';
import type { Client } from '../../../vendor/countdown-api/src/countdown_api/client';
import type { TailscaleState } from '../utils/kiosk';
import { KIOSK_SERVICE } from '../utils/kioskService';
import { serverClient } from './config';
import { getAppStatus, isSameStatus, subscribeAppStatus } from './status';
import type { AppStatus } from './status';

/** How long after the page starts the first report goes: the Pi's service and the network have settled by then. */
export const FIRST_REPORT_MS = 60_000;
export const REPORT_MS = 15 * 60_000;
/** How long the status has to stay as it is before a change of it is reported. */
export const SETTLE_MS = 10_000;
/** The least time from one report to the next; it doubles with each failure in a row, up to REPORT_MS. */
export const MIN_GAP_MS = 60_000;

/**
 * What the Pi's service answers: its half of the report, and what the app needs to finish it. A service of before the
 * status report has only the version and the failure.
 */
interface PiReport extends Omit<KioskHealthReport, 'status'> {
  /** How far `errors` goes, to tell the service once they were taken; null when there are none. */
  errors_cursor?: string | null;
  tailscale?: TailscaleState;
}

function isReport(value: unknown): value is PiReport {
  if (typeof value !== 'object' || value === null) return false;
  const { version, update_failure: failure } = value as Record<string, unknown>;
  return typeof version === 'string' && typeof failure === 'object';
}

/** The Pi's half of the report, or null when its service doesn't answer it (not the Pi, or one from before reports). */
async function readReport(): Promise<PiReport | null> {
  try {
    const response = await fetch(`${KIOSK_SERVICE}/health/report`);
    if (!response.ok) return null;
    const body: unknown = await response.json();
    return isReport(body) ? body : null;
  } catch {
    return null;
  }
}

/** The whole report. countdown-server refuses one with a field it doesn't know, so each is named. */
function reportOf(pi: PiReport, status: AppStatus | null): KioskHealthReport {
  return {
    version: pi.version,
    update_failure: pi.update_failure,
    ...(status && { status: { ...status, tailscale: pi.tailscale ?? 'unknown' } }),
    ...(pi.vitals && { vitals: pi.vitals }),
    ...(pi.errors && { errors: pi.errors }),
    ...(pi.serial && { serial: pi.serial }),
    ...(pi.tailscale_node_id && { tailscale_node_id: pi.tailscale_node_id }),
    ...(pi.tailscale_name && { tailscale_name: pi.tailscale_name }),
    ...(pi.registry_device_id && { registry_device_id: pi.registry_device_id })
  };
}

/** Sends one report; true when countdown-server took it (and the Pi's service was told what it carried). */
export async function sendHealthReport(
  status: AppStatus | null = getAppStatus(),
  client: Client | null = serverClient()
): Promise<boolean> {
  // An unregistered kiosk has no secret to report with. A build that mocks the server has nobody to report to.
  if (!client || import.meta.env.VITE_COUNTDOWN_CONFIG === 'mock') return false;
  const pi = await readReport();
  if (!pi) return false;
  try {
    const { response } = await reportHealth(client, reportOf(pi, status));
    if (!response.ok) return false;
    if (pi.update_failure || pi.errors_cursor) {
      await fetch(`${KIOSK_SERVICE}/health/report/ack`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...(pi.update_failure && { at: pi.update_failure.at }),
          ...(pi.errors_cursor && { errors_cursor: pi.errors_cursor })
        })
      });
    }
    return true;
  } catch {
    return false;
  }
}

/**
 * Reports a minute after the start, 15 minutes after each report, and SETTLE_MS after the last change of the app's status
 * unless it is back to the one countdown-server has. A report rests for MIN_GAP_MS before the next, and they go one at a
 * time. A status that a failed report carried is tried again after the rest, which grows with each failure in a row, so a
 * short outage clears quickly and a server that is down or refuses the reports isn't asked every minute. Returns the
 * function that stops it.
 */
export function startHealthReports(): () => void {
  let restTimer: ReturnType<typeof setTimeout> | undefined;
  let dueTimer: ReturnType<typeof setTimeout> | undefined;
  let settleTimer: ReturnType<typeof setTimeout> | undefined;
  let isStopped = false;
  let isSending = false;
  let isResting = false;
  // The first report goes whatever the status, as one does every REPORT_MS.
  let isDue = true;
  let hasSettled = false;
  /** The status in the last report taken. */
  let taken: AppStatus | null = null;
  /** How many reports in a row failed. */
  let failures = 0;

  const isNews = () => getAppStatus() !== null && !isSameStatus(getAppStatus(), taken);
  const rest = (ms: number) => {
    isResting = true;
    restTimer = setTimeout(() => {
      isResting = false;
      reportIfWanted();
    }, ms);
  };
  const send = async () => {
    isSending = true;
    isDue = false;
    clearTimeout(dueTimer);
    const status = getAppStatus();
    if (await sendHealthReport(status)) {
      taken = status;
      failures = 0;
    } else failures += 1;
    isSending = false;
    if (isStopped) return;
    rest(Math.min(REPORT_MS, MIN_GAP_MS * 2 ** Math.max(0, failures - 1)));
    dueTimer = setTimeout(() => {
      isDue = true;
      reportIfWanted();
    }, REPORT_MS);
  };
  const reportIfWanted = () => {
    if (isSending || isResting) return;
    if (isDue || (hasSettled && isNews())) void send();
  };
  const stopWatching = subscribeAppStatus(() => {
    hasSettled = false;
    clearTimeout(settleTimer);
    settleTimer = setTimeout(() => {
      hasSettled = true;
      reportIfWanted();
    }, SETTLE_MS);
  });
  rest(FIRST_REPORT_MS);

  return () => {
    isStopped = true;
    stopWatching();
    for (const timer of [restTimer, dueTimer, settleTimer]) clearTimeout(timer);
  };
}
