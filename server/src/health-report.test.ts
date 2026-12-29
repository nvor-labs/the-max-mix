// @vitest-environment node
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { errorJournalArgs, parseJournal, readHealthReport, readHealthState, reportedFile } from './health-report.ts';
import type { HealthSources } from './health-report.ts';
import type { Vitals } from './vitals.ts';

const AT = Date.parse('2026-12-05T04:40:00Z');
/** When the service started. */
const STARTED = Date.parse('2026-12-05T04:41:00Z');

/** One `journalctl --output=json` line. */
function entry(minutes: number, priority: number, message: unknown, unit = 'kiosk-update-nightly.service'): string {
  return JSON.stringify({
    __REALTIME_TIMESTAMP: String((Date.parse('2026-12-05T04:30:00Z') + minutes * 60_000) * 1000),
    PRIORITY: String(priority),
    MESSAGE: message,
    _SYSTEMD_UNIT: unit
  });
}

describe('parseJournal', () => {
  it('reads each entry at its time and level, and skips what is not a text line', () => {
    const text = [
      entry(0, 6, 'Checking the beta channel'),
      entry(1, 7, 'pointer: v1.0.1+bbb'),
      entry(2, 4, 'Going back to the previous version; v1.0.1+bbb is not installed again.', 'kiosk-health.service'),
      entry(3, 3, '  The download broke off.  '),
      entry(4, 2, 'Out of space'),
      entry(5, 6, [104, 105]),
      entry(6, 6, ' '.repeat(3)),
      'not json',
      ''
    ].join('\n');
    expect(parseJournal(text)).toEqual([
      {
        at: '2026-12-05T04:30:00.000Z',
        level: 'info',
        _msg: 'Checking the beta channel',
        unit: 'kiosk-update-nightly.service'
      },
      {
        at: '2026-12-05T04:31:00.000Z',
        level: 'debug',
        _msg: 'pointer: v1.0.1+bbb',
        unit: 'kiosk-update-nightly.service'
      },
      {
        at: '2026-12-05T04:32:00.000Z',
        level: 'warn',
        _msg: 'Going back to the previous version; v1.0.1+bbb is not installed again.',
        unit: 'kiosk-health.service'
      },
      {
        at: '2026-12-05T04:33:00.000Z',
        level: 'error',
        _msg: 'The download broke off.',
        unit: 'kiosk-update-nightly.service'
      },
      { at: '2026-12-05T04:34:00.000Z', level: 'fatal', _msg: 'Out of space', unit: 'kiosk-update-nightly.service' }
    ]);
  });

  it('names the user unit that logged a line, not the manager every one of that user’s runs under', () => {
    const line = JSON.stringify({
      ...(JSON.parse(entry(0, 3, 'app error (player): boom', 'user@1001.service')) as object),
      _SYSTEMD_USER_UNIT: 'kiosk-server.service'
    });
    expect(parseJournal(line)).toMatchObject([{ _msg: 'app error (player): boom', unit: 'kiosk-server.service' }]);
  });
});

describe('errorJournalArgs', () => {
  it('asks for the kiosk’s system units or its user unit, by the options that journalctl takes either of', () => {
    const args = errorJournalArgs(null);
    expect(args).toContain('--priority=warning');
    // As _SYSTEMD_USER_UNIT=kiosk-server.service it would have to match as well as --unit, which no line does.
    expect(args).toContain('--user-unit=kiosk-server.service');
    expect(args.filter(arg => !arg.startsWith('--'))).toEqual([]);
    // The newest: with --after-cursor, --lines counts from the cursor and gives the oldest.
    expect(args).toContain('--lines=100');
    expect(args.some(arg => arg.includes('cursor'))).toBe(false);
    expect(args.some(arg => arg.startsWith('--since'))).toBe(false);
    expect(errorJournalArgs(AT)).toEqual([...args, '--since=@1796445600']);
  });

  it('names every system unit of the image but the Bluetooth pings and the VNC connections', async () => {
    const folder = path.join(import.meta.dirname, '../../image/rootfs/etc/systemd/system');
    const units = (await readdir(folder)).filter(name => /^kiosk.*\.service$/.test(name));
    const asked = errorJournalArgs(null)
      .filter(arg => arg.startsWith('--unit='))
      .map(arg => arg.slice('--unit='.length));
    // Each ping, and each VNC connection, is an instance with a name of its own, thousands in a journal: journalctl
    // takes minutes over a pattern that matches them.
    expect(asked.toSorted((a, b) => a.localeCompare(b))).toEqual(
      units.filter(name => !name.includes('@')).toSorted((a, b) => a.localeCompare(b))
    );
    expect(asked.join('')).not.toContain('*');
  });
});

const VITALS: Vitals = {
  cpu_temp_c: 61.3,
  cpu_percent: 37.5,
  throttled: false,
  under_voltage: true,
  uptime_s: 432_010,
  disk_free_mb: 20_480,
  memory_available_mb: 5120,
  memory_total_mb: 8443,
  wifi_rssi_dbm: -58
};
/** What a report carries besides the failure, from the fakes below when nothing was logged. */
const REST = { vitals: VITALS, tailscale: 'joined', errors: [], errors_cursor: null } as const;

/** The report's sources, as set, and the journal's time spans asked for. */
function sources(overrides: Partial<HealthSources> = {}) {
  const asked: [number, number][] = [];
  const all: HealthSources = {
    history: () =>
      Promise.resolve({ running: 'v1.0.0+aaa', nightly: { at: AT, result: 'rolled_back', version: 'v1.0.1+bbb' } }),
    journal: (since, until) => {
      asked.push([since, until]);
      return Promise.resolve(entry(9, 4, 'v1.0.1+bbb did not start properly', 'kiosk-health.service'));
    },
    reported: () => Promise.resolve(null),
    errors: () => Promise.resolve(''),
    errorsSent: () => Promise.resolve(null),
    startedAt: STARTED,
    vitals: () => Promise.resolve(VITALS),
    underVoltage: () => Promise.resolve(true),
    tailscale: () => Promise.resolve('joined'),
    tailscaleNode: () => Promise.resolve(null),
    registryId: () => Promise.resolve(null),
    serial: () => Promise.resolve(null),
    ...overrides
  };
  return { all, asked };
}

describe('readHealthReport', () => {
  it('says which Pi it is, its node on the tailnet and its ID on the registry, when it can', async () => {
    const { all } = sources({
      serial: () => Promise.resolve('10000000a1b2c3d4'),
      tailscaleNode: () => Promise.resolve({ id: 'nExample4CNTRL', name: 'the-max-mix-2.example.ts.net' }),
      registryId: () => Promise.resolve('a1b2c3d4e5f6')
    });
    await expect(readHealthReport(all)).resolves.toMatchObject({
      serial: '10000000a1b2c3d4',
      tailscale_node_id: 'nExample4CNTRL',
      tailscale_name: 'the-max-mix-2.example.ts.net',
      registry_device_id: 'a1b2c3d4e5f6'
    });
  });

  it('carries a failed update not reported yet, with its run’s journal lines', async () => {
    const { all, asked } = sources();
    await expect(readHealthReport(all)).resolves.toEqual({
      version: 'v1.0.0+aaa',
      update_failure: {
        at: '2026-12-05T04:40:00.000Z',
        version: 'v1.0.1+bbb',
        result: 'rolled_back',
        logs: [
          {
            at: '2026-12-05T04:39:00.000Z',
            level: 'warn',
            _msg: 'v1.0.1+bbb did not start properly',
            unit: 'kiosk-health.service'
          }
        ]
      },
      ...REST
    });
    // From half an hour before the failure, to a little after it.
    expect(asked).toEqual([[AT - 30 * 60_000, AT + 2 * 60_000]]);
  });

  it('has no failure once it was reported, after a run that went well, or before any', async () => {
    const reported = sources({ reported: () => Promise.resolve('2026-12-05T04:40:00.000Z') });
    await expect(readHealthReport(reported.all)).resolves.toEqual({
      version: 'v1.0.0+aaa',
      update_failure: null,
      ...REST
    });
    expect(reported.asked).toEqual([]);
    const fine = sources({
      history: () => Promise.resolve({ running: 'v1.0.1+bbb', nightly: { at: AT, result: 'installed' } })
    });
    await expect(readHealthReport(fine.all)).resolves.toEqual({ version: 'v1.0.1+bbb', update_failure: null, ...REST });
    const none = sources({ history: () => Promise.resolve({ running: null, nightly: null }) });
    await expect(readHealthReport(none.all)).resolves.toEqual({ version: 'unknown', update_failure: null, ...REST });
  });

  it('reports a failure with no version and no lines when the journal cannot be read', async () => {
    const { all } = sources({
      history: () => Promise.resolve({ running: 'v1.0.0+aaa', nightly: { at: AT, result: 'failed' } }),
      journal: () => Promise.reject(new Error('journalctl: not found'))
    });
    await expect(readHealthReport(all)).resolves.toEqual({
      version: 'v1.0.0+aaa',
      update_failure: { at: '2026-12-05T04:40:00.000Z', version: null, result: 'failed', logs: [] },
      ...REST
    });
  });
});

/** A journal that lines are logged to, read as journalctl reads it: the newest 100, oldest first. */
function journal() {
  const lines: string[] = [];
  let sent: string | null = null;
  let minute = 0;
  /** A line logged at `at`, in minutes, with the cursor journald gives it: its time is in it, as `t`. */
  const lineAt = (at: number, message: string) => {
    const fields = JSON.parse(entry(at, 3, message)) as { __REALTIME_TIMESTAMP: string };
    const time = Number(fields.__REALTIME_TIMESTAMP).toString(16);
    return JSON.stringify({ ...fields, __CURSOR: `s=a;i=${lines.length};b=b;m=1;t=${time};x=1` });
  };
  const spans: (number | null)[] = [];
  const { all } = sources({
    history: () => Promise.resolve({ running: 'v1.0.0+aaa', nightly: null }),
    errors: since => {
      spans.push(since);
      return Promise.resolve(lines.slice(-100).join('\n'));
    },
    errorsSent: () => Promise.resolve(sent)
  });
  return {
    spans,
    log: (...messages: string[]) => {
      for (const message of messages) {
        minute += 1;
        lines.push(lineAt(minute, message));
      }
    },
    /** Another folder of the journal is the one in use: these lines from before, and none of those logged so far. */
    switchTo: (...messages: string[]) => {
      lines.splice(0, lines.length, ...messages.map((message, index) => lineAt(index - messages.length, message)));
    },
    /** The oldest lines go, as journald makes room. */
    vacuum: (count: number) => lines.splice(0, count),
    read: async () => {
      const { errors, errors_cursor: cursor } = await readHealthReport(all);
      return { messages: errors?.map(line => line._msg), cursor };
    },
    ack: (cursor: string | null | undefined) => {
      if (cursor) sent = cursor;
    }
  };
}

const unwanted = () => Promise.reject(new Error('not for the state'));

describe('readHealthState', () => {
  it('says the version, the power supply and Tailscale, and reads nothing else', async () => {
    const { all } = sources({ vitals: unwanted, errors: unwanted, journal: unwanted, tailscaleNode: unwanted });
    await expect(readHealthState(all)).resolves.toEqual({
      version: 'v1.0.0+aaa',
      under_voltage: true,
      tailscale: 'joined'
    });
    const unknown = sources({
      history: () => Promise.resolve({ running: null, nightly: null }),
      underVoltage: () => Promise.resolve(null)
    });
    await expect(readHealthState(unknown.all)).resolves.toEqual({
      version: 'unknown',
      under_voltage: null,
      tailscale: 'joined'
    });
  });
});

describe('the errors of a health report', () => {
  it('sends each line once, oldest first', async () => {
    const pi = journal();
    pi.log('one', 'two');
    const first = await pi.read();
    expect(first.messages).toEqual(['one', 'two']);
    pi.ack(first.cursor);
    await expect(pi.read()).resolves.toEqual({ messages: [], cursor: null });
    pi.log('three');
    const second = await pi.read();
    expect(second.messages).toEqual(['three']);
    pi.ack(second.cursor);
    await expect(pi.read()).resolves.toEqual({ messages: [], cursor: null });
  });

  it('keeps a line logged while the report was on its way for the next one', async () => {
    const pi = journal();
    pi.log('one');
    const report = await pi.read();
    pi.log('meanwhile');
    pi.ack(report.cursor);
    await expect(pi.read()).resolves.toMatchObject({ messages: ['meanwhile'] });
  });

  it('sends the lines again when the report was not taken', async () => {
    const pi = journal();
    pi.log('one');
    await pi.read();
    pi.log('two');
    await expect(pi.read()).resolves.toMatchObject({ messages: ['one', 'two'] });
  });

  it('carries the newest 100, and goes on from there', async () => {
    const pi = journal();
    pi.log('sent');
    pi.ack((await pi.read()).cursor);
    pi.log(...Array.from({ length: 150 }, (_, index) => `line ${index}`));
    const report = await pi.read();
    expect(report.messages).toHaveLength(100);
    expect(report.messages?.[0]).toBe('line 50');
    expect(report.messages?.at(-1)).toBe('line 149');
    pi.ack(report.cursor);
    await expect(pi.read()).resolves.toMatchObject({ messages: [] });
  });

  it('carries what is newer when the last line sent has left the journal', async () => {
    const pi = journal();
    pi.log('sent');
    pi.ack((await pi.read()).cursor);
    pi.log('new');
    pi.vacuum(1);
    await expect(pi.read()).resolves.toMatchObject({ messages: ['new'] });
  });

  it('leaves out what is older than the last line sent, when an older journal is the one in use', async () => {
    const pi = journal();
    pi.log('sent');
    pi.ack((await pi.read()).cursor);
    pi.switchTo('from an older version', 'and another');
    await expect(pi.read()).resolves.toEqual({ messages: [], cursor: null });
    pi.log('new');
    const report = await pi.read();
    expect(report.messages).toEqual(['new']);
    pi.ack(report.cursor);
    await expect(pi.read()).resolves.toMatchObject({ messages: [] });
  });

  it('starts with what was logged since the service started, and then goes on across restarts', async () => {
    const pi = journal();
    pi.log('one');
    pi.ack((await pi.read()).cursor);
    await pi.read();
    expect(pi.spans).toEqual([STARTED, null]);
  });

  it('leaves the errors out, and keeps the rest, when the journal cannot be read', async () => {
    const { all } = sources({
      history: () => Promise.resolve({ running: 'v1.0.0+aaa', nightly: null }),
      errors: () => Promise.reject(new Error('journalctl: not found'))
    });
    await expect(readHealthReport(all)).resolves.toEqual({
      version: 'v1.0.0+aaa',
      update_failure: null,
      vitals: VITALS,
      tailscale: 'joined',
      errors_cursor: null
    });
  });
});

describe('reportedFile', () => {
  let folder: string | undefined;
  afterEach(async () => {
    if (folder) await rm(folder, { recursive: true, force: true });
  });

  it('keeps the time reported across restarts, and has none before the first', async () => {
    folder = await mkdtemp(path.join(tmpdir(), 'health-'));
    const file = path.join(folder, 'the-max-mix', 'health-reported');
    await expect(reportedFile(file).read()).resolves.toBeNull();
    await reportedFile(file).write('2026-12-05T04:40:00.000Z');
    await expect(reportedFile(file).read()).resolves.toBe('2026-12-05T04:40:00.000Z');
  });
});
