import type { KioskHealthReport } from 'countdown-api';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fixture from '../../../vendor/countdown-api/src/countdown_api/fixtures/kiosk_health.json';
import touchscreen from '../../../vendor/countdown-api/src/countdown_api/fixtures/touchscreen.json';
import { deferred } from '../test/deferred';
import { KIOSK_SERVICE } from '../utils/kioskService';
import { stubRuntimeConfig } from '../config/runtimeConfig';
import { FIRST_REPORT_MS, MIN_GAP_MS, REPORT_MS, sendHealthReport, SETTLE_MS, startHealthReports } from './health';
import * as registration from './registration';
import { shareStatus } from './status';
import type { AppStatus } from './status';

const API = 'https://countdown.build';
const SECRET = touchscreen.registration.secret;
/** The contract's example report, a failed update: what the Pi's service answers, and the app sends as it is. */
const REPORT = fixture.report as KioskHealthReport;
/** A report from a Pi service of before vitals and errors, with no failure: just a ping. */
const PING: KioskHealthReport = { version: REPORT.version, update_failure: null };
/** The contract's example of a report with a status, vitals and errors, in its halves: the app's and the Pi service's. */
const { status: wholeStatus, ...piHalf } = fixture.status_report;
const { tailscale, ...appHalf } = wholeStatus;
const STATUS = appHalf as AppStatus;
const CURSOR = 's=a6d65bbd;i=7;b=bbbb;m=7a1200;t=64685b8e6ebc0;x=491a06c428a77cc1';
const PI_REPORT = { ...piHalf, tailscale, errors_cursor: CURSOR };

type Answer = Error | { status: number; body?: unknown };

/** Answers the page's requests: the Pi's report, countdown-server's reportHealth and the Pi's ack, as set. */
function answer(answers: { pi?: Answer; server?: Answer | Promise<Answer> } = {}) {
  const fetch = vi.fn<(input: string | URL | Request, init?: RequestInit) => Promise<Response>>(async input => {
    const url = input instanceof Request ? input.url : String(input);
    let given: Answer = { status: 204 };
    if (url === `${KIOSK_SERVICE}/health/report`) given = answers.pi ?? { status: 200, body: REPORT };
    else if (url === `${API}/api/devices/health`) given = (await answers.server) ?? { status: 204 };
    if (given instanceof Error) throw given;
    const body = given.body === undefined ? null : JSON.stringify(given.body);
    return new Response(body, { status: given.status });
  });
  vi.stubGlobal('fetch', fetch);
  return fetch;
}

const requests = (fetch: ReturnType<typeof answer>) =>
  fetch.mock.calls.map(([input, init]) => new Request(input, init));

function register() {
  vi.spyOn(registration, 'deviceCredentials').mockReturnValue({ deviceId: touchscreen.device_id, secret: SECRET });
}

beforeEach(() => {
  stubRuntimeConfig('countdownApi', API);
});

afterEach(() => {
  shareStatus(null);
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('sendHealthReport', () => {
  it("sends the Pi's report with the device secret, as the contract's example, then tells the Pi the failure went", async () => {
    register();
    const fetch = answer();

    await expect(sendHealthReport()).resolves.toBe(true);

    const [read, report, ack] = requests(fetch);
    expect(read?.url).toBe(`${KIOSK_SERVICE}/health/report`);
    expect(report?.url).toBe(`${API}/api/devices/health`);
    expect(report?.method).toBe('POST');
    expect(report?.headers.get('Authorization')).toBe(`Bearer ${SECRET}`);
    await expect(report?.json()).resolves.toEqual(fixture.report);
    expect(ack?.url).toBe(`${KIOSK_SERVICE}/health/report/ack`);
    await expect(ack?.json()).resolves.toEqual({ at: REPORT.update_failure?.at });
  });

  it('sends a ping with no failure, and has nothing to tell the Pi', async () => {
    register();
    const fetch = answer({ pi: { status: 200, body: PING } });

    await expect(sendHealthReport()).resolves.toBe(true);

    const [, report, ...rest] = requests(fetch);
    await expect(report?.json()).resolves.toEqual(PING);
    expect(rest).toEqual([]);
  });

  it("puts its own status with the Pi's half, as the contract's example, then tells the Pi how far the errors went", async () => {
    register();
    shareStatus(STATUS);
    const fetch = answer({ pi: { status: 200, body: PI_REPORT } });

    await expect(sendHealthReport()).resolves.toBe(true);

    const [, report, ack] = requests(fetch);
    await expect(report?.json()).resolves.toEqual(fixture.status_report);
    expect(ack?.url).toBe(`${KIOSK_SERVICE}/health/report/ack`);
    await expect(ack?.json()).resolves.toEqual({ errors_cursor: CURSOR });
  });

  it('tells the Pi of a failure and of the errors at once', async () => {
    register();
    const fetch = answer({ pi: { status: 200, body: { ...PI_REPORT, update_failure: REPORT.update_failure } } });
    await expect(sendHealthReport()).resolves.toBe(true);
    const told = requests(fetch).slice(2);
    expect(told).toHaveLength(1);
    await expect(told[0]?.json()).resolves.toEqual({ at: REPORT.update_failure?.at, errors_cursor: CURSOR });
  });

  it('leaves the status out while the app has none, as in the setup wizard', async () => {
    register();
    const fetch = answer({ pi: { status: 200, body: { ...PI_REPORT, errors: [], errors_cursor: null } } });
    await expect(sendHealthReport()).resolves.toBe(true);
    const [, report, ...rest] = requests(fetch);
    await expect(report?.json()).resolves.toEqual({ ...piHalf, errors: [] });
    expect(rest).toEqual([]);
  });

  it('sends its status with an older Pi service, which gives no vitals, errors or Tailscale state', async () => {
    register();
    shareStatus(STATUS);
    const fetch = answer({ pi: { status: 200, body: PING } });
    await expect(sendHealthReport()).resolves.toBe(true);
    const [, report] = requests(fetch);
    await expect(report?.json()).resolves.toEqual({ ...PING, status: { ...STATUS, tailscale: 'unknown' } });
  });

  it('keeps the failure on the Pi when countdown-server does not take the report', async () => {
    register();
    const refused = answer({ server: { status: 503 } });
    await expect(sendHealthReport()).resolves.toBe(false);
    const unreachable = answer({ server: new TypeError('Failed to fetch') });
    await expect(sendHealthReport()).resolves.toBe(false);
    for (const fetch of [refused, unreachable]) {
      expect(requests(fetch).map(request => request.url)).toEqual([
        `${KIOSK_SERVICE}/health/report`,
        `${API}/api/devices/health`
      ]);
    }
  });

  it('sends nothing off the Pi, unregistered, or from a service with no report', async () => {
    let fetch = answer();
    await expect(sendHealthReport()).resolves.toBe(false);
    expect(fetch).not.toHaveBeenCalled();

    register();
    const unreachable = answer({ pi: new TypeError('Failed to fetch') });
    await expect(sendHealthReport()).resolves.toBe(false);
    const tooOld = answer({ pi: { status: 404 } });
    await expect(sendHealthReport()).resolves.toBe(false);
    const odd = answer({ pi: { status: 200, body: { report: {}, cursor: 1 } } });
    await expect(sendHealthReport()).resolves.toBe(false);
    for (const asked of [unreachable, tooOld, odd]) {
      expect(requests(asked).map(request => request.url)).toEqual([`${KIOSK_SERVICE}/health/report`]);
    }

    vi.stubEnv('VITE_COUNTDOWN_CONFIG', 'mock');
    fetch = answer();
    await expect(sendHealthReport()).resolves.toBe(false);
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe('startHealthReports', () => {
  const reportsSent = (fetch: ReturnType<typeof answer>) =>
    requests(fetch).filter(request => request.url === `${API}/api/devices/health`).length;

  it('reports a minute after the start, then every 15 minutes, until stopped', async () => {
    vi.useFakeTimers();
    register();
    const fetch = answer();
    const stop = startHealthReports();

    await vi.advanceTimersByTimeAsync(FIRST_REPORT_MS - 1);
    expect(reportsSent(fetch)).toBe(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(reportsSent(fetch)).toBe(1);
    await vi.advanceTimersByTimeAsync(REPORT_MS);
    expect(reportsSent(fetch)).toBe(2);

    stop();
    await vi.advanceTimersByTimeAsync(3 * REPORT_MS);
    expect(reportsSent(fetch)).toBe(2);
  });

  it('reports a change of status 10 seconds after the last one, and then 15 minutes on', async () => {
    vi.useFakeTimers();
    register();
    shareStatus(STATUS);
    const fetch = answer({ pi: { status: 200, body: PING } });
    const stop = startHealthReports();
    await vi.advanceTimersByTimeAsync(FIRST_REPORT_MS + MIN_GAP_MS);
    expect(reportsSent(fetch)).toBe(1);

    shareStatus({ ...STATUS, screen: 'awake' });
    await vi.advanceTimersByTimeAsync(SETTLE_MS - 1);
    shareStatus({ ...STATUS, screen: 'asleep' });
    await vi.advanceTimersByTimeAsync(SETTLE_MS - 1);
    expect(reportsSent(fetch)).toBe(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(reportsSent(fetch)).toBe(2);
    await expect(requests(fetch).at(-1)?.json()).resolves.toMatchObject({ status: { screen: 'asleep' } });

    await vi.advanceTimersByTimeAsync(REPORT_MS - 1);
    expect(reportsSent(fetch)).toBe(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(reportsSent(fetch)).toBe(3);
    stop();
  });

  it('reports at most once a minute, from the start on, and not while the status still changes', async () => {
    vi.useFakeTimers();
    register();
    const fetch = answer({ pi: { status: 200, body: PING } });
    const stop = startHealthReports();
    // The app comes up: the first report waits its minute all the same, and carries the status.
    shareStatus(STATUS);
    await vi.advanceTimersByTimeAsync(FIRST_REPORT_MS - 1);
    expect(reportsSent(fetch)).toBe(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(reportsSent(fetch)).toBe(1);

    shareStatus({ ...STATUS, playing: false });
    await vi.advanceTimersByTimeAsync(MIN_GAP_MS - 1);
    expect(reportsSent(fetch)).toBe(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(reportsSent(fetch)).toBe(2);

    // Settled once, then changed again just before the minute is over.
    shareStatus(STATUS);
    await vi.advanceTimersByTimeAsync(MIN_GAP_MS - 1);
    shareStatus({ ...STATUS, screen: 'asleep' });
    await vi.advanceTimersByTimeAsync(SETTLE_MS - 1);
    expect(reportsSent(fetch)).toBe(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(reportsSent(fetch)).toBe(3);
    stop();
  });

  it('has nothing to report of a status that is back to the one sent, or gone', async () => {
    vi.useFakeTimers();
    register();
    shareStatus(STATUS);
    const fetch = answer({ pi: { status: 200, body: PING } });
    const stop = startHealthReports();
    await vi.advanceTimersByTimeAsync(FIRST_REPORT_MS + MIN_GAP_MS);
    shareStatus({ ...STATUS, playing: false });
    await vi.advanceTimersByTimeAsync(SETTLE_MS - 1);
    shareStatus({ ...STATUS });
    await vi.advanceTimersByTimeAsync(MIN_GAP_MS);
    shareStatus(null);
    await vi.advanceTimersByTimeAsync(MIN_GAP_MS);
    expect(reportsSent(fetch)).toBe(1);
    stop();
  });

  it('never sends two at a time: a change meanwhile waits for the report under way, and its minute', async () => {
    vi.useFakeTimers();
    register();
    shareStatus(STATUS);
    const taken = deferred<Answer>();
    const fetch = answer({ pi: { status: 200, body: PING }, server: taken.promise });
    const stop = startHealthReports();
    await vi.advanceTimersByTimeAsync(FIRST_REPORT_MS);
    expect(reportsSent(fetch)).toBe(1);
    shareStatus({ ...STATUS, playing: false });
    await vi.advanceTimersByTimeAsync(REPORT_MS + MIN_GAP_MS);
    expect(reportsSent(fetch)).toBe(1);

    taken.resolve({ status: 204 });
    await vi.advanceTimersByTimeAsync(MIN_GAP_MS - 1);
    expect(reportsSent(fetch)).toBe(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(reportsSent(fetch)).toBe(2);
    await expect(requests(fetch).at(-1)?.json()).resolves.toMatchObject({ status: { playing: false } });
    stop();
  });

  it('stops while a report is under way or a change waits', async () => {
    vi.useFakeTimers();
    register();
    shareStatus(STATUS);
    const fetch = answer({ pi: { status: 200, body: PING } });
    const stop = startHealthReports();
    await vi.advanceTimersByTimeAsync(FIRST_REPORT_MS);
    shareStatus({ ...STATUS, playing: false });
    stop();
    shareStatus({ ...STATUS, screen: 'asleep' });
    await vi.advanceTimersByTimeAsync(3 * REPORT_MS);
    expect(reportsSent(fetch)).toBe(1);
  });

  /** Answers as `server` says at each report, and notes the minute after now that each one came. */
  function reportMinutes(server: () => Answer) {
    const start = Date.now();
    const minutes: number[] = [];
    answer({
      pi: { status: 200, body: PING },
      get server() {
        minutes.push((Date.now() - start) / 60_000);
        return server();
      }
    });
    return minutes;
  }

  it('waits longer after each failure in a row, up to 15 minutes, whatever the status does meanwhile', async () => {
    vi.useFakeTimers();
    register();
    const minutes = reportMinutes(() => ({ status: 503 }));
    const stop = startHealthReports();
    // Shared once reporting started, as the app is drawn after it.
    shareStatus(STATUS);
    await vi.advanceTimersByTimeAsync(2.5 * 60_000);
    shareStatus({ ...STATUS, playing: false });
    await vi.advanceTimersByTimeAsync(17.5 * 60_000);
    shareStatus({ ...STATUS, screen: 'asleep' });
    await vi.advanceTimersByTimeAsync(26 * 60_000);
    expect(minutes).toEqual([1, 2, 4, 8, 16, 31, 46]);
    stop();
  });

  it('is back to a minute between reports once one was taken', async () => {
    vi.useFakeTimers();
    register();
    const answers = [503, 503, 204, 503, 204];
    const minutes = reportMinutes(() => ({ status: answers.shift() ?? 204 }));
    const stop = startHealthReports();
    shareStatus(STATUS);
    await vi.advanceTimersByTimeAsync(4 * 60_000);
    expect(minutes).toEqual([1, 2, 4]);
    // The next change goes after the usual minute, and its failure is the first in a row again.
    shareStatus({ ...STATUS, playing: false });
    await vi.advanceTimersByTimeAsync(17 * 60_000);
    expect(minutes).toEqual([1, 2, 4, 5, 6, 21]);
    stop();
  });

  it('carries on after a report that failed', async () => {
    vi.useFakeTimers();
    register();
    const fetch = answer({ server: { status: 502 } });
    const stop = startHealthReports();
    await vi.advanceTimersByTimeAsync(FIRST_REPORT_MS + REPORT_MS);
    expect(reportsSent(fetch)).toBe(2);
    // The Pi was not told: the failure waits there for the next.
    expect(requests(fetch).some(request => request.url.endsWith('/health/report/ack'))).toBe(false);
    stop();
  });
});
