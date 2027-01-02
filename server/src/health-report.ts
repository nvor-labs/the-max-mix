// The kiosk's health report (countdown-api's KioskHealthReport, POST /api/devices/health), which the app reads from
// GET /health/report and sends with the device secret (web/src/countdown/health.ts). Nothing leaves the Pi from here:
// the app holds the secret.
//
// A report is the version running; the Pi's vitals (vitals.ts); its Tailscale state (tailscale.ts), which the app puts
// in the report's status with what only the app knows; which Pi it is (serial.ts) and its node on the tailnet, for when it
// is set up again, and for Devi, which reaches it by the node's name; its ID on the production registry (registry.ts),
// which keeps its update channel; what the kiosk logged as a warning or worse since the last report
// countdown-server took; and, when the last nightly update failed or was rolled back and no report has carried it yet,
// that failure with the update's journal lines. Once countdown-server has taken a report with a failure or errors, the
// app says so (POST /health/report/ack), and the failure's time and the last line's journal cursor are kept
// (reportedFile), so each goes once, across the nightly restart too.
import { execFile } from 'node:child_process';
import { mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { writeAtomic } from './atomic-file.ts';
import type { UpdateHistory } from './image-update.ts';
import type { TailscaleNode, TailscaleState } from './tailscale.ts';
import type { Vitals } from './vitals.ts';

/** How many journal lines a failure carries at most, and how many errors a report does: the contract's maxItems. */
const MAX_LOGS = 500;
const MAX_ERRORS = 100;
/** A longer line is cut. */
const MAX_MESSAGE = 2000;
const JOURNALCTL = '/usr/bin/journalctl';
/** The root services that update and check the Pi, whose lines a failure carries. */
const UPDATE_UNITS = ['kiosk-update.service', 'kiosk-update-nightly.service', 'kiosk-health.service'];
/**
 * The kiosk's own services, whose warnings and errors a report carries: the system's, and the kiosk user's. They are named
 * one by one, as journalctl looks a pattern up among every unit in the journal, and there are thousands: each Bluetooth
 * ping (kiosk-bt-ping@.service) is a unit of its own, and so is each VNC connection (kiosk-vnc@.service). Those two are
 * the ones left out. `kiosk*` took it over 45 seconds on a Pi.
 */
const KIOSK_UNITS = [
  'kiosk.service',
  'kiosk-app.service',
  'kiosk-boot-firmware.service',
  'kiosk-detect-screen.service',
  'kiosk-first-boot.service',
  'kiosk-health.service',
  'kiosk-health-fallback.service',
  'kiosk-persist.service',
  'kiosk-reset.service',
  'kiosk-restart.service',
  'kiosk-soloist-update.service',
  'kiosk-tailscale-join.service',
  'kiosk-update.service',
  'kiosk-update-nightly.service',
  'kiosk-var-lib.service',
  'kiosk-wayvnc.service'
];
const KIOSK_USER_UNIT = 'kiosk-server.service';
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

/**
 * What GET /health/report answers: the Pi's half of countdown-api's KioskHealthReport, and two things for the app, which
 * are not in the report it sends as they are here.
 */
export interface HealthReport {
  version: string;
  update_failure: UpdateFailure | null;
  vitals: Vitals;
  /** The lines since the last ones sent, oldest first, the newest MAX_ERRORS; left out when the journal can't be read. */
  errors?: LogLine[];
  /** How far `errors` goes, for the ack; null when there is nothing new. */
  errors_cursor: string | null;
  /** For the report's status, the rest of which is the app's. */
  tailscale: TailscaleState;
  /** Which Pi it is (serial.ts); left out when it can't be read. */
  serial?: string;
  /** Its node on the owner's tailnet; left out while it is on none. */
  tailscale_node_id?: string;
  /** That node's full name there, which is its address too. */
  tailscale_name?: string;
  /** Its ID on the production registry, whichever server the app reports to; left out until it has one. */
  registry_device_id?: string;
}

/** What GET /health/state answers: the Pi's part of what the app reports at once (web/src/countdown/reported.ts). */
export interface HealthState {
  version: string;
  under_voltage: boolean | null;
  tailscale: TailscaleState;
}

/** What countdown-server took with a report, as the app says (POST /health/report/ack): each is kept, and goes once. */
export interface HealthTaken {
  /** The time of the failure it carried. */
  at?: string;
  /** Its errors_cursor. */
  cursor?: string;
}

/** The body of POST /health/report/ack, {"at"?, "errors_cursor"?}, or null when it says nothing or either is not one. */
export function parseTaken(body: unknown): HealthTaken | null {
  if (typeof body !== 'object' || body === null) return null;
  const { at, errors_cursor: cursor } = body as Record<string, unknown>;
  if (at === undefined && cursor === undefined) return null;
  if (at !== undefined && (typeof at !== 'string' || Number.isNaN(Date.parse(at)))) return null;
  // Opaque text, as journald makes it: compared with the journal's own, never given to journalctl.
  if (cursor !== undefined && (typeof cursor !== 'string' || !/^[!-~]{1,500}$/.test(cursor))) return null;
  return { ...(at !== undefined && { at }), ...(cursor !== undefined && { cursor }) };
}

/** journald's priority as VictoriaLogs' level: 0-2 fatal, 3 error, 4 warn, 5-6 info, 7 debug. */
function levelOf(priority: number): LogLine['level'] {
  if (priority <= 2) return 'fatal';
  if (priority === 3) return 'error';
  if (priority === 4) return 'warn';
  return priority === 7 ? 'debug' : 'info';
}

/** A journal line, and its cursor: the journal's own name for it, the same every time it is read. */
interface Entry {
  line: LogLine;
  cursor: string | null;
  /** When it was logged, in microseconds since the epoch, as its cursor has it too. */
  micros: number;
}

function parseEntries(text: string): Entry[] {
  const entries: Entry[] = [];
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
    // A user's unit (kiosk-server.service) runs under that user's manager, which its _SYSTEMD_UNIT names.
    const unit = entry['_SYSTEMD_USER_UNIT'] ?? entry['_SYSTEMD_UNIT'];
    if (typeof unit === 'string') parsed.unit = unit;
    const cursor = entry['__CURSOR'];
    entries.push({ line: parsed, cursor: typeof cursor === 'string' ? cursor : null, micros });
  }
  return entries;
}

/** `journalctl --output=json`'s lines, oldest first; a line that is not an entry with a text message is skipped. */
export function parseJournal(text: string): LogLine[] {
  return parseEntries(text).map(entry => entry.line);
}

/** A time (ms since the epoch) as journalctl takes it: seconds since the epoch after an @. */
function journalTime(ms: number): string {
  return `@${Math.floor(ms / 1000)}`;
}

function runJournalctl(args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(JOURNALCTL, args, { timeout: 10_000, maxBuffer: 8 * 1024 * 1024 }, (error, stdout) => {
      if (error) reject(new Error(error.message, { cause: error }));
      else resolve(stdout);
    });
  });
}

/** The update services' journal lines between `since` and `until` (ms since the epoch), the newest MAX_LOGS at most. */
export function updateJournal(since: number, until: number): Promise<string> {
  return runJournalctl([
    '--output=json',
    '--no-pager',
    `--lines=${MAX_LOGS}`,
    `--since=${journalTime(since)}`,
    `--until=${journalTime(until)}`,
    ...UPDATE_UNITS.map(unit => `--unit=${unit}`)
  ]);
}

/**
 * journalctl's arguments for the newest MAX_ERRORS lines the kiosk logged as a warning or worse, of all or since a time
 * (ms since the epoch). journalctl takes a line of any --unit or --user-unit, and of those the ones of the priority. A
 * FIELD=value argument would have to match as well as the units, and no line is both a system unit's and a user unit's.
 * There is no --after-cursor either: with it, --lines counts from the cursor on, and gives the oldest lines rather than
 * the newest.
 */
export function errorJournalArgs(since: number | null): string[] {
  return [
    '--output=json',
    '--output-fields=MESSAGE,PRIORITY,_SYSTEMD_UNIT,_SYSTEMD_USER_UNIT',
    '--no-pager',
    '--quiet',
    '--priority=warning',
    `--lines=${MAX_ERRORS}`,
    ...KIOSK_UNITS.map(unit => `--unit=${unit}`),
    `--user-unit=${KIOSK_USER_UNIT}`,
    ...(since === null ? [] : [`--since=${journalTime(since)}`])
  ];
}

/** The newest MAX_ERRORS lines the kiosk logged as a warning or worse, of all or since a time (ms since the epoch). */
export function errorJournal(since: number | null): Promise<string> {
  return runJournalctl(errorJournalArgs(since));
}

/** What the last taken report carried (a failure's time, or its last error's cursor), kept in `file` across restarts. */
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
  /** The newest errors in the journal, as errorJournal reads them. */
  errors: (since: number | null) => Promise<string>;
  /** The cursor of the last error reported, as reportedFile keeps it. */
  errorsSent: () => Promise<string | null>;
  /** When this service started (ms since the epoch). */
  startedAt: number;
  vitals: () => Promise<Vitals>;
  /** The vitals' under_voltage, read alone. */
  underVoltage: () => Promise<boolean | null>;
  tailscale: () => Promise<TailscaleState>;
  tailscaleNode: () => Promise<TailscaleNode | null>;
  /** Its ID on the production registry (registryId). */
  registryId: () => Promise<string | null>;
  serial: () => Promise<string | null>;
}

/** The entries after the one with the cursor `sent`; when it isn't among them, those logged after its time. */
function entriesAfter(entries: Entry[], sent: string): Entry[] {
  const index = entries.findIndex(entry => entry.cursor === sent);
  if (index !== -1) return entries.slice(index + 1);
  const time = /;t=([\da-f]+)/.exec(sent)?.[1];
  return time === undefined ? entries : entries.filter(entry => entry.micros > Number.parseInt(time, 16));
}

/**
 * The errors since the last one sent. Before any was, only those since this service started: not the whole journal, and
 * nothing from a version that didn't know its errors would leave the Pi. The last one sent may be gone from the journal,
 * or in the folder of another machine ID (machine-id.ts), with only older lines than it in the one in use.
 */
async function newErrors(sources: HealthSources): Promise<Pick<HealthReport, 'errors' | 'errors_cursor'>> {
  const sent = await sources.errorsSent();
  let entries: Entry[];
  try {
    entries = parseEntries(await sources.errors(sent === null ? sources.startedAt : null));
  } catch {
    // The report is still worth sending without them.
    return { errors_cursor: null };
  }
  const fresh = sent === null ? entries : entriesAfter(entries, sent);
  return { errors: fresh.map(entry => entry.line), errors_cursor: fresh.at(-1)?.cursor ?? null };
}

/** The last nightly run, when it failed and has not been reported; null otherwise. */
async function newFailure(nightly: UpdateHistory['nightly'], sources: HealthSources): Promise<UpdateFailure | null> {
  if (nightly === null || (nightly.result !== 'failed' && nightly.result !== 'rolled_back')) return null;
  const at = new Date(nightly.at).toISOString();
  if (at === (await sources.reported())) return null;
  let logs: LogLine[] = [];
  try {
    logs = parseJournal(await sources.journal(nightly.at - BEFORE_MS, nightly.at + AFTER_MS));
  } catch {
    // The failure is still worth reporting without its lines.
  }
  return { at, version: nightly.version ?? null, result: nightly.result, logs };
}

/** The version as a report says it. */
const versionOf = ({ running }: UpdateHistory) => running ?? 'unknown';

/** It is asked for every few seconds, so it reads no more than it answers. */
export async function readHealthState(
  sources: Pick<HealthSources, 'history' | 'underVoltage' | 'tailscale'>
): Promise<HealthState> {
  const [history, underVoltage, tailscale] = await Promise.all([
    sources.history(),
    sources.underVoltage(),
    sources.tailscale()
  ]);
  return { version: versionOf(history), under_voltage: underVoltage, tailscale };
}

/** The Pi's half of the report. */
export async function readHealthReport(sources: HealthSources): Promise<HealthReport> {
  const [history, vitals, tailscale, node, registryId, serial, errors] = await Promise.all([
    sources.history(),
    sources.vitals(),
    sources.tailscale(),
    sources.tailscaleNode(),
    sources.registryId(),
    sources.serial(),
    newErrors(sources)
  ]);
  return {
    version: versionOf(history),
    update_failure: await newFailure(history.nightly, sources),
    vitals,
    tailscale,
    ...(serial !== null && { serial }),
    ...(node !== null && { tailscale_node_id: node.id }),
    ...(typeof node?.name === 'string' && { tailscale_name: node.name }),
    ...(registryId !== null && { registry_device_id: registryId }),
    ...errors
  };
}
