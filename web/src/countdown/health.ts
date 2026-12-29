// The kiosk's health report to countdown-server (POST /api/devices/health, countdown-api's reportHealth): the version it
// runs, its status, its Pi's vitals, which Pi it is and its Tailscale node, what it logged as a warning or worse, and a
// failed nightly update's journal lines.
// The server keeps the latest status and vitals, and forwards the lines to VictoriaLogs. The Pi's service makes its half
// (GET /health/report, server/src/health-report.ts); this puts the app's status (status.ts) with it and sends it with
// the device secret, which stays here. Once the server has taken a report with a failure or errors, the service is told
// (POST /health/report/ack), so each goes once.
//
// It reports 10 seconds after the page starts, every 5 minutes, and within 10 seconds of a change of state
// (reported.ts). The app hears of its own changes; those the Pi's service knows of, it asks for every 5 seconds
// (GET /health/state), which stays on the Pi. The nightly update ends by restarting the kiosk, which starts the page
// again, so a report follows each nightly run. All of it is best effort and silent.

import type { KioskHealthReport } from 'countdown-api';
import { reportHealth } from '../../../vendor/countdown-api/src/countdown_api/client';
import type { Client } from '../../../vendor/countdown-api/src/countdown_api/client';
import type { TailscaleState } from '../utils/kiosk';
import { KIOSK_SERVICE } from '../utils/kioskService';
import { serverClient } from './config';
import { isNews, stateOf } from './reported';
import type { ReportedState } from './reported';
import { getAppStatus, subscribeAppStatus } from './status';
import type { AppStatus } from './status';

/** How long after the page starts the first report goes. */
export const FIRST_REPORT_MS = 10_000;
export const REPORT_MS = 5 * 60_000;
/** How long the state has to stay as it is before a change of it is reported. */
export const SETTLE_MS = 5000;
/** The least time from one report to the next; it doubles with each failure in a row, up to REPORT_MS. */
export const MIN_GAP_MS = 10_000;
/** How far apart the Pi's service is asked for its state. */
export const PI_STATE_MS = 5000;

/**
 * What the Pi's service answers: its half of the report, and what the app needs to finish it. A service of before the
 * status report has only the version and the failure.
 */
interface PiReport extends Omit<KioskHealthReport, 'status'> {
  /** How far `errors` goes, to tell the service once they were taken; null when there are none. */
  errors_cursor?: string | null;
  tailscale?: TailscaleState;
}

/** The Pi's part of what is reported at once, as GET /health/state answers it. */
interface PiState {
  version: string;
  under_voltage: boolean | null;
  /** Left out by a report from a service of before the status report. */
  tailscale?: TailscaleState | undefined;
}

/** Made here, so that two that say the same compare equal as text. */
const piState = ({ version, under_voltage, tailscale }: PiState): PiState => ({ version, under_voltage, tailscale });

/** Whether countdown-server can be reported to: an unregistered kiosk has no secret, and a mocked server is nobody. */
const reportingClient = (client: Client | null = serverClient()): Client | null =>
  import.meta.env.VITE_COUNTDOWN_CONFIG === 'mock' ? null : client;

/** What the Pi's service says now, or null when it doesn't (not the Pi, or a service from before /health/state). */
async function readState(): Promise<PiState | null> {
  try {
    const response = await fetch(`${KIOSK_SERVICE}/health/state`);
    if (!response.ok) return null;
    const body = (await response.json()) as PiState | null;
    return typeof body?.version === 'string' ? piState(body) : null;
  } catch {
    return null;
  }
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

/**
 * Sends one report: the report when countdown-server took it (and the Pi's service was told what it carried), else null.
 * `onRead` hears the Pi's half as soon as it is read, taken or not.
 */
export async function sendHealthReport(
  status: AppStatus | null = getAppStatus(),
  client: Client | null = serverClient(),
  onRead?: (pi: PiReport) => void
): Promise<KioskHealthReport | null> {
  const server = reportingClient(client);
  if (!server) return null;
  const pi = await readReport();
  if (!pi) return null;
  onRead?.(pi);
  try {
    const report = reportOf(pi, status);
    const { response } = await reportHealth(server, report);
    if (!response.ok) return null;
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
    return report;
  } catch {
    return null;
  }
}

/**
 * Reports FIRST_REPORT_MS after the start, REPORT_MS after each report, and SETTLE_MS after the last change of the app's
 * status or the Pi's state, unless countdown-server has it all already (reported.ts). A report rests for MIN_GAP_MS
 * before the next, and they go one at a time. A change that a failed report carried is tried again after the rest, which
 * grows with each failure in a row, so a short outage clears quickly and a server that is down or refuses the reports
 * isn't asked every few seconds. Returns the function that stops it.
 */
export function startHealthReports(): () => void {
  let restTimer: ReturnType<typeof setTimeout> | undefined;
  let dueTimer: ReturnType<typeof setTimeout> | undefined;
  let settleTimer: ReturnType<typeof setTimeout> | undefined;
  let stateTimer: ReturnType<typeof setTimeout> | undefined;
  let isStopped = false;
  let isSending = false;
  let isResting = false;
  // The first report goes whatever the state, as one does every REPORT_MS.
  let isDue = true;
  let hasSettled = true;
  /** The state in the last report taken. */
  let taken: ReportedState | null = null;
  /** What the Pi's service said last, to GET /health/state or in a report. */
  let pi: PiState | null = null;
  /** How many reports in a row failed. */
  let failures = 0;

  /** The state now, as far as it is known. */
  const current = (): ReportedState => {
    const status = getAppStatus();
    return {
      ...(pi && { version: pi.version, vitals: { under_voltage: pi.under_voltage } }),
      ...(status && { status: { ...status, ...(pi?.tailscale && { tailscale: pi.tailscale }) } })
    };
  };
  const rest = (ms: number) => {
    isResting = true;
    restTimer = setTimeout(() => {
      isResting = false;
      reportIfWanted();
    }, ms);
  };
  const unsettle = () => {
    hasSettled = false;
    clearTimeout(settleTimer);
    settleTimer = setTimeout(() => {
      hasSettled = true;
      reportIfWanted();
    }, SETTLE_MS);
  };
  const observe = (next: PiState) => {
    if (JSON.stringify(next) === JSON.stringify(pi)) return;
    pi = next;
    unsettle();
  };
  const send = async () => {
    isSending = true;
    isDue = false;
    clearTimeout(dueTimer);
    const report = await sendHealthReport(getAppStatus(), serverClient(), ({ version, vitals, tailscale }) => {
      observe(piState({ version, under_voltage: vitals?.under_voltage ?? null, tailscale }));
    });
    if (report) {
      taken = stateOf(report);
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
    if (isStopped || isSending || isResting) return;
    if (isDue || (hasSettled && isNews(current(), taken))) void send();
  };
  // One at a time: the next is asked for once this one is answered.
  const watchPi = async () => {
    const state = reportingClient() ? await readState() : null;
    if (isStopped) return;
    if (state) observe(state);
    stateTimer = setTimeout(() => void watchPi(), PI_STATE_MS);
  };
  const stopWatching = subscribeAppStatus(unsettle);
  rest(FIRST_REPORT_MS);
  void watchPi();

  return () => {
    isStopped = true;
    stopWatching();
    for (const timer of [restTimer, dueTimer, settleTimer, stateTimer]) clearTimeout(timer);
  };
}
