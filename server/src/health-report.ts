// The kiosk's health report (countdown-api's KioskHealthReport, POST /api/devices/health), which the app reads from
// GET /health/report and sends with the device secret (web/src/countdown/health.ts). Nothing leaves the Pi from here:
// the app holds the secret.
//
// A report is the version running, and, when the last nightly update failed or was rolled back and no report has
// carried it yet, that failure with the update's journal lines. Once countdown-server has taken a report with a
// failure, the app says so (POST /health/report/ack) and the failure's time is kept (reportedFile), so the next reports,
// and the ones after the nightly restart, are just pings.
import { execFile } from 'node:child_process';
import { mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { writeAtomic } from './atomic-file.ts';
import type { UpdateHistory } from './image-update.ts';

/** How many journal lines a failure carries at most: the contract's maxItems. */
const MAX_LOGS = 500;
/** A longer line is cut. */
const MAX_MESSAGE = 2000;
const JOURNALCTL = '/usr/bin/journalctl';
/** The root services that update and check the Pi, whose lines a failure carries. */
const UPDATE_UNITS = ['kiosk-update.service', 'kiosk-update-nightly.service', 'kiosk-health.service'];
/** How long before a failure's time its run's lines start: the run, or the rollback, takes less than this. */
const BEFORE_MS = 30 * 60_000;
/** How long after a failure's time its lines are still read, for the clock's and the journal's own lag. */
const AFTER_MS = 2 * 60_000;

/** A journal line, as KioskLogLine has it. */
interface LogLine {
  /** When it was logged, as an ISO date. */
  at: string;
  level: 'debug' | 'info' | 'warn' | 'error' | 'fatal';
  _msg: string;
  unit?: string;
}

/** A nightly update that failed, as KioskUpdateFailure has it. */
interface UpdateFailure {
  /** When the run finished (or the rollback happened), as an ISO date. */
  at: string;
  version: string | null;
  result: 'failed' | 'rolled_back';
  logs: LogLine[];
}

/** What GET /health/report answers: countdown-api's KioskHealthReport. */
export interface HealthReport {
  version: string;
  update_failure: UpdateFailure | null;
}

/** journald's priority as VictoriaLogs' level: 0-2 fatal, 3 error, 4 warn, 5-6 info, 7 debug. */
function levelOf(priority: number): LogLine['level'] {
  if (priority <= 2) return 'fatal';
  if (priority === 3) return 'error';
  if (priority === 4) return 'warn';
  return priority === 7 ? 'debug' : 'info';
}

/** `journalctl --output=json`'s lines, oldest first; a line that is not an entry with a text message is skipped. */
export function parseJournal(text: string): LogLine[] {
  const lines: LogLine[] = [];
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    let entry: Record<string, unknown>;
    try {
      entry = JSON.parse(line) as Record<string, unknown>;
    } catch {
      continue;
    }
    const message = entry['MESSAGE'];
    const micros = Number(entry['__REALTIME_TIMESTAMP']);
    // A message that is not valid UTF-8 comes as an array of bytes; nothing here logs one.
    if (typeof message !== 'string' || !message.trim() || !Number.isFinite(micros)) continue;
    const parsed: LogLine = {
      at: new Date(Math.floor(micros / 1000)).toISOString(),
      level: levelOf(Number(entry['PRIORITY'] ?? 6)),
      _msg: message.trim().slice(0, MAX_MESSAGE)
    };
    if (typeof entry['_SYSTEMD_UNIT'] === 'string') parsed.unit = entry['_SYSTEMD_UNIT'];
    lines.push(parsed);
  }
  return lines;
}

/** A time (ms since the epoch) as journalctl takes it: seconds since the epoch after an @. */
function journalTime(ms: number): string {
  return `@${Math.floor(ms / 1000)}`;
}

/** The update services' journal lines between `since` and `until` (ms since the epoch), the newest MAX_LOGS at most. */
export function updateJournal(since: number, until: number): Promise<string> {
  const args = [
    '--output=json',
    '--no-pager',
    `--lines=${MAX_LOGS}`,
    `--since=${journalTime(since)}`,
    `--until=${journalTime(until)}`,
    ...UPDATE_UNITS.map(unit => `--unit=${unit}`)
  ];
  return new Promise((resolve, reject) => {
    execFile(JOURNALCTL, args, { timeout: 10_000, maxBuffer: 8 * 1024 * 1024 }, (error, stdout) => {
      if (error) reject(new Error(error.message, { cause: error }));
      else resolve(stdout);
    });
  });
}

/** The time of the last failure a taken report carried, kept in `file` across restarts. */
export function reportedFile(file: string): {
  read: () => Promise<string | null>;
  write: (at: string) => Promise<void>;
} {
  return {
    read: async () => {
      try {
        return (await readFile(file, 'utf8')).trim() || null;
      } catch {
        return null;
      }
    },
    write: async at => {
      await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
      await writeAtomic(file, `${at}\n`, { mode: 0o600 });
    }
  };
}

/** What the report is made from; tests pass fakes. */
export interface HealthSources {
  history: () => Promise<UpdateHistory>;
  /** The update services' journal, as updateJournal reads it. */
  journal: (since: number, until: number) => Promise<string>;
  /** The time of the last failure reported, as reportedFile keeps it. */
  reported: () => Promise<string | null>;
}

/** The report: the running version, and the last nightly run when it failed and has not been reported. */
export async function readHealthReport(sources: HealthSources): Promise<HealthReport> {
  const [history, reported] = await Promise.all([sources.history(), sources.reported()]);
  const version = history.running ?? 'unknown';
  const nightly = history.nightly;
  if (nightly === null || (nightly.result !== 'failed' && nightly.result !== 'rolled_back')) {
    return { version, update_failure: null };
  }
  const at = new Date(nightly.at).toISOString();
  if (at === reported) return { version, update_failure: null };
  let logs: LogLine[] = [];
  try {
    logs = parseJournal(await sources.journal(nightly.at - BEFORE_MS, nightly.at + AFTER_MS));
  } catch {
    // The failure is still worth reporting without its lines.
  }
  return { version, update_failure: { at, version: nightly.version ?? null, result: nightly.result, logs } };
}
