// What the app reports of its own (POST /log, POST /csp-report), as lines in the kiosk service's journal.
import { monotonicNow } from './watchdog.ts';

const MAX_MESSAGE = 2000;

/** At most this many app log lines a minute reach the journal, so a page stuck in an error loop cannot flood it. */
const LOGS_PER_MINUTE = 30;

/** An error the app reported, for the journal. */
export interface AppLog {
  level: 'error' | 'warn';
  source: string;
  message: string;
}

/** The body of POST /log as an entry (cut to a sensible length), or null when it is not one. */
export function parseAppLog(value: unknown): AppLog | null {
  if (typeof value !== 'object' || value === null) return null;
  const { level, source, message } = value as Record<string, unknown>;
  if (typeof message !== 'string' || (level !== 'error' && level !== 'warn')) return null;
  return {
    level,
    source: typeof source === 'string' ? source.replaceAll(/[^\w.-]/g, '').slice(0, 40) : '',
    // One journal line per entry: a stack trace's lines are joined.
    message: message
      .slice(0, MAX_MESSAGE)
      .split('\n')
      .map(line => line.trim())
      .filter(Boolean)
      .join(' | ')
  };
}

/**
 * Writes app log entries to the journal (this service's stderr), at most LOGS_PER_MINUTE a minute: errors at err and
 * warnings at warning priority (journal.ts).
 */
export function journalLog(
  write: (line: string, level: AppLog['level']) => void = (line, level) => {
    if (level === 'warn') console.warn(line);
    else console.error(line);
  },
  now = monotonicNow,
  /** What each line starts with. */
  name = 'app'
) {
  let windowStart = 0;
  let written = 0;
  let dropped = 0;
  return (entry: AppLog): void => {
    if (now() - windowStart >= 60_000) {
      if (dropped > 0) write(`${name}: ${dropped} more log lines were dropped`, 'warn');
      windowStart = now();
      written = 0;
      dropped = 0;
    }
    if (written >= LOGS_PER_MINUTE) {
      dropped += 1;
      return;
    }
    written += 1;
    const from = entry.source ? ` (${entry.source})` : '';
    write(`${name} ${entry.level}${from}: ${entry.message}`, entry.level);
  };
}
