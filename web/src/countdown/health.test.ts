import type { KioskHealthReport } from 'countdown-api';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fixture from '../../../vendor/countdown-api/src/countdown_api/fixtures/kiosk_health.json';
import touchscreen from '../../../vendor/countdown-api/src/countdown_api/fixtures/touchscreen.json';
import { deferred } from '../test/deferred';
import { KIOSK_SERVICE } from '../utils/kioskService';
import { stubRuntimeConfig } from '../config/runtimeConfig';
import {
  FIRST_REPORT_MS,
  MIN_GAP_MS,
  PI_STATE_MS,
  REPORT_MS,
  sendHealthReport,
  SETTLE_MS,
  startHealthReports
} from './health';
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

/** What the Pi's service says of what is reported at once (GET /health/state), as PI_REPORT has it. */
const PI_STATE = { version: PI_REPORT.version, under_voltage: PI_REPORT.vitals.under_voltage, tailscale };

/**
 * Answers the page's requests: the Pi's report and state, countdown-server's reportHealth and the Pi's ack, as set. With
 * no `state` the Pi's service is one from before it.
 */
function answer(answers: { pi?: Answer; state?: Answer; server?: Answer | Promise<Answer> } = {}) {
  const fetch = vi.fn<(input: string | URL | Request, init?: RequestInit) => Promise<Response>>(async input => {
    const url = input instanceof Request ? input.url : String(input);
    let given: Answer;
    switch (url) {
      case `${KIOSK_SERVICE}/health/report`: {
        given = answers.pi ?? { status: 200, body: REPORT };
        break;
      }
      case `${KIOSK_SERVICE}/health/state`: {
        given = answers.state ?? { status: 404 };
        break;
      }
      case `${API}/api/devices/health`: {
        given = (await answers.server) ?? { status: 204 };
        break;
      }
      default: {
        given = { status: 204 };
      }
    }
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

    await expect(sendHealthReport()).resolves.toEqual(fixture.report);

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

    await expect(sendHealthReport()).resolves.not.toBeNull();

    const [, report, ...rest] = requests(fetch);
    await expect(report?.json()).resolves.toEqual(PING);
    expect(rest).toEqual([]);
  });

  it("puts its own status with the Pi's half, as the contract's example, then tells the Pi how far the errors went", async () => {
    register();
    shareStatus(STATUS);
    const fetch = answer({ pi: { status: 200, body: PI_REPORT } });

    await expect(sendHealthReport()).resolves.not.toBeNull();

    const [, report, ack] = requests(fetch);
    await expect(report?.json()).resolves.toEqual(fixture.status_report);
    expect(ack?.url).toBe(`${KIOSK_SERVICE}/health/report/ack`);
    await expect(ack?.json()).resolves.toEqual({ errors_cursor: CURSOR });
  });

  it('tells the Pi of a failure and of the errors at once', async () => {
    register();
    const fetch = answer({ pi: { status: 200, body: { ...PI_REPORT, update_failure: REPORT.update_failure } } });
    await expect(sendHealthReport()).resolves.not.toBeNull();
    const told = requests(fetch).slice(2);
    expect(told).toHaveLength(1);
    await expect(told[0]?.json()).resolves.toEqual({ at: REPORT.update_failure?.at, errors_cursor: CURSOR });
  });

  it('leaves the status out while the app has none, as in the setup wizard', async () => {
    register();
    const fetch = answer({ pi: { status: 200, body: { ...PI_REPORT, errors: [], errors_cursor: null } } });
    await expect(sendHealthReport()).resolves.not.toBeNull();
    const [, report, ...rest] = requests(fetch);
    await expect(report?.json()).resolves.toEqual({ ...piHalf, errors: [] });
    expect(rest).toEqual([]);
  });

  it('sends its status with an older Pi service, which gives no vitals, errors or Tailscale state', async () => {
    register();
    shareStatus(STATUS);
    const fetch = answer({ pi: { status: 200, body: PING } });
    await expect(sendHealthReport()).resolves.not.toBeNull();
    const [, report] = requests(fetch);
    await expect(report?.json()).resolves.toEqual({ ...PING, status: { ...STATUS, tailscale: 'unknown' } });
  });

  it('keeps the failure on the Pi when countdown-server does not take the report', async () => {
    register();
    const refused = answer({ server: { status: 503 } });
    await expect(sendHealthReport()).resolves.toBeNull();
    const unreachable = answer({ server: new TypeError('Failed to fetch') });
    await expect(sendHealthReport()).resolves.toBeNull();
    for (const fetch of [refused, unreachable]) {
      expect(requests(fetch).map(request => request.url)).toEqual([
        `${KIOSK_SERVICE}/health/report`,
        `${API}/api/devices/health`
      ]);
    }
  });

  it('sends nothing off the Pi, unregistered, or from a service with no report', async () => {
    let fetch = answer();
    await expect(sendHealthReport()).resolves.toBeNull();
    expect(fetch).not.toHaveBeenCalled();

    register();
    const unreachable = answer({ pi: new TypeError('Failed to fetch') });
    await expect(sendHealthReport()).resolves.toBeNull();
    const tooOld = answer({ pi: { status: 404 } });
    await expect(sendHealthReport()).resolves.toBeNull();
    const odd = answer({ pi: { status: 200, body: { report: {}, cursor: 1 } } });
    await expect(sendHealthReport()).resolves.toBeNull();
    for (const asked of [unreachable, tooOld, odd]) {
      expect(requests(asked).map(request => request.url)).toEqual([`${KIOSK_SERVICE}/health/report`]);
    }

    vi.stubEnv('VITE_COUNTDOWN_CONFIG', 'mock');
    fetch = answer();
    await expect(sendHealthReport()).resolves.toBeNull();
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe('startHealthReports', () => {
  const reports = (fetch: ReturnType<typeof answer>) =>
    requests(fetch).filter(request => request.url === `${API}/api/devices/health`);
  const reportsSent = (fetch: ReturnType<typeof answer>) => reports(fetch).length;
  const lastReport = (fetch: ReturnType<typeof answer>) => reports(fetch).at(-1)?.json();

  /** A Pi whose service and countdown-server answer as the returned object says at the time. */
  function kiosk({ report = PI_REPORT, state = PI_STATE }: { report?: object; state?: object } = {}) {
    const now = {
      report,
      state: state as object | null,
      server: 204,
      /** The second after the start that each report went. */
      sent: [] as number[]
    };
    const start = Date.now();
    const fetch = answer({
      get pi() {
        return { status: 200, body: now.report };
      },
      get state() {
        return now.state ? { status: 200, body: now.state } : { status: 404 };
      },
      get server() {
        now.sent.push((Date.now() - start) / 1000);
        return { status: now.server };
      }
    });
    return { now, fetch };
  }

  /** Starts the reports of a registered kiosk with the status, and waits until the first has gone and rested. */
  async function started() {
    vi.useFakeTimers();
    register();
    shareStatus(STATUS);
    const pi = kiosk();
    const stop = startHealthReports();
    await vi.advanceTimersByTimeAsync(FIRST_REPORT_MS + MIN_GAP_MS);
    expect(reportsSent(pi.fetch)).toBe(1);
    return { ...pi, stop };
  }

  it('reports 10 s after the start, and every 5 minutes', async () => {
    vi.useFakeTimers();
    register();
    shareStatus(STATUS);
    const { fetch } = kiosk();
    const stop = startHealthReports();
    expect([FIRST_REPORT_MS, REPORT_MS]).toEqual([10_000, 300_000]);

    await vi.advanceTimersByTimeAsync(FIRST_REPORT_MS - 1);
    expect(reportsSent(fetch)).toBe(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(reportsSent(fetch)).toBe(1);
    await vi.advanceTimersByTimeAsync(REPORT_MS - 1);
    expect(reportsSent(fetch)).toBe(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(reportsSent(fetch)).toBe(2);

    stop();
    const asked = fetch.mock.calls.length;
    await vi.advanceTimersByTimeAsync(3 * REPORT_MS);
    expect(fetch.mock.calls).toHaveLength(asked);
  });

  it('asks the Pi for its state every 5 s, and never off the Pi', async () => {
    vi.useFakeTimers();
    const unregistered = answer();
    let stop = startHealthReports();
    await vi.advanceTimersByTimeAsync(REPORT_MS);
    expect(unregistered).not.toHaveBeenCalled();
    stop();

    register();
    const { fetch } = kiosk();
    stop = startHealthReports();
    await vi.advanceTimersByTimeAsync(3 * PI_STATE_MS - 1);
    const asked = requests(fetch).filter(request => request.url === `${KIOSK_SERVICE}/health/state`);
    expect(asked).toHaveLength(3);
    stop();
  });

  it.each([
    ['a weak power supply', { under_voltage: false }],
    ['another Tailscale state', { tailscale: 'off' }],
    ['another version', { version: '2026.12.9' }]
  ])('reports %s within 10 s', async (_, change) => {
    const { now, fetch, stop } = await started();
    now.state = { ...PI_STATE, ...change };
    now.report = {
      ...PI_REPORT,
      ...change,
      vitals: { ...PI_REPORT.vitals, under_voltage: (now.state as typeof PI_STATE).under_voltage }
    };
    await vi.advanceTimersByTimeAsync(10_000);
    expect(reportsSent(fetch)).toBe(2);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(reportsSent(fetch)).toBe(2);
    stop();
  });

  it('reports a change of status 5 s after the last one', async () => {
    const { fetch, stop } = await started();
    shareStatus({ ...STATUS, screen: 'awake' });
    await vi.advanceTimersByTimeAsync(SETTLE_MS - 1);
    shareStatus({ ...STATUS, screen: 'asleep' });
    await vi.advanceTimersByTimeAsync(SETTLE_MS - 1);
    expect(reportsSent(fetch)).toBe(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(reportsSent(fetch)).toBe(2);
    await expect(lastReport(fetch)).resolves.toMatchObject({ status: { screen: 'asleep' } });
    stop();
  });

  it('never reports for a ticking value, however much it moves', async () => {
    const { now, fetch, stop } = await started();
    let step = 0;
    const move = setInterval(() => {
      step = Math.min(step + 1, 5);
      const vitals = {
        ...PI_REPORT.vitals,
        cpu_percent: step * 20,
        cpu_temp_c: 40 + step,
        memory_available_mb: step,
        wifi_rssi_dbm: -40 - step,
        disk_free_mb: step,
        uptime_s: step
      };
      now.report = { ...PI_REPORT, vitals };
    }, 30_000);
    await vi.advanceTimersByTimeAsync(150_000);
    expect(reportsSent(fetch)).toBe(1);
    // The timer's report has them as they are then.
    await vi.advanceTimersByTimeAsync(REPORT_MS);
    clearInterval(move);
    expect(reportsSent(fetch)).toBe(2);
    await expect(lastReport(fetch)).resolves.toMatchObject({ vitals: { cpu_percent: 100 } });
    stop();
  });

  it('sends one report in 10 s for a value that goes back and forth', async () => {
    const { now, fetch, stop } = await started();
    let isWeak = true;
    // Each value holds long enough to settle, and less than the rest.
    const flip = setInterval(
      () => {
        isWeak = !isWeak;
        now.state = { ...PI_STATE, under_voltage: isWeak };
        now.report = { ...PI_REPORT, vitals: { ...PI_REPORT.vitals, under_voltage: isWeak } };
      },
      PI_STATE_MS + SETTLE_MS - 3000
    );
    await vi.advanceTimersByTimeAsync(140_000);
    clearInterval(flip);
    const gaps = now.sent.slice(1).map((second, index) => second - Number(now.sent[index]));
    expect(gaps.length).toBeGreaterThan(3);
    expect(Math.min(...gaps)).toBeGreaterThanOrEqual(10);
    expect(reportsSent(fetch)).toBe(now.sent.length);
    stop();
  });

  it('waits 10, 20, 40, 80, 160 and then 300 s while the server is down, and sends the newest state after', async () => {
    vi.useFakeTimers();
    register();
    shareStatus(STATUS);
    const { now, fetch } = kiosk();
    now.server = 503;
    const stop = startHealthReports();
    await vi.advanceTimersByTimeAsync(100_000);
    shareStatus({ ...STATUS, playing: false });
    await vi.advanceTimersByTimeAsync(100_000);
    shareStatus({ ...STATUS, screen: 'asleep' });
    await vi.advanceTimersByTimeAsync(420_000);
    expect(now.sent).toEqual([10, 20, 40, 80, 160, 320, 620]);

    now.server = 204;
    await vi.advanceTimersByTimeAsync(REPORT_MS);
    expect(now.sent.at(-1)).toBe(920);
    await expect(lastReport(fetch)).resolves.toMatchObject({ status: { screen: 'asleep', playing: true } });
    // Taken, so it is back to the usual rest.
    shareStatus(STATUS);
    await vi.advanceTimersByTimeAsync(MIN_GAP_MS);
    expect(now.sent.at(-1)).toBe(930);
    stop();
  });

  it('sends nothing for a value that is back to what the server has, or gone', async () => {
    const { now, fetch, stop } = await started();
    shareStatus({ ...STATUS, playing: false });
    now.state = { ...PI_STATE, under_voltage: false };
    await vi.advanceTimersByTimeAsync(SETTLE_MS - 1);
    shareStatus({ ...STATUS });
    now.state = PI_STATE;
    await vi.advanceTimersByTimeAsync(60_000);
    shareStatus(null);
    now.state = null;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(reportsSent(fetch)).toBe(1);
    stop();
  });

  it.each([
    ['with no state to ask for', PI_REPORT],
    ['from before vitals too', PING]
  ])('reports no more often for a Pi service %s', async (_, report) => {
    vi.useFakeTimers();
    register();
    shareStatus(STATUS);
    const { now, fetch } = kiosk({ report });
    now.state = null;
    const stop = startHealthReports();
    await vi.advanceTimersByTimeAsync(FIRST_REPORT_MS + REPORT_MS - 1);
    expect(reportsSent(fetch)).toBe(1);
    // The app's own changes are reported all the same.
    shareStatus({ ...STATUS, playing: false });
    await vi.advanceTimersByTimeAsync(SETTLE_MS);
    expect(reportsSent(fetch)).toBe(2);
    stop();
  });

  it('never sends two at a time: a change meanwhile waits for the report under way, and its rest', async () => {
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
    await expect(lastReport(fetch)).resolves.toMatchObject({ status: { playing: false } });
    stop();
  });

  it('stops while a report is under way or a change waits', async () => {
    const { fetch, stop } = await started();
    shareStatus({ ...STATUS, playing: false });
    stop();
    shareStatus({ ...STATUS, screen: 'asleep' });
    await vi.advanceTimersByTimeAsync(3 * REPORT_MS);
    expect(reportsSent(fetch)).toBe(1);
  });

  it('keeps the failure on the Pi after a report that failed, and carries on', async () => {
    vi.useFakeTimers();
    register();
    const fetch = answer({ server: { status: 502 } });
    const stop = startHealthReports();
    await vi.advanceTimersByTimeAsync(FIRST_REPORT_MS + REPORT_MS);
    expect(reportsSent(fetch)).toBeGreaterThan(1);
    expect(requests(fetch).some(request => request.url.endsWith('/health/report/ack'))).toBe(false);
    stop();
  });
});
