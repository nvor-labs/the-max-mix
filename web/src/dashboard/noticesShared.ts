// What the notice board's makers (notices.ts and the modules beside it) share: how bad a notice can be, saying when
// something applies, a provider's text in sentences, and the wall clock in a time zone.

import type { ClockFormat } from '../utils/clockFormat';
import { formatClockTime } from '../utils/clockFormat';
import type { Language } from '../i18n/language';
import { DEFAULT_LANGUAGE, localeOf } from '../i18n/language';
import type { Notice } from './data';
import { say } from './messages';

export type Severity = Notice['severity'];

export const HOUR = 60 * 60_000;
export const DAY = 24 * HOUR;

/** The day `days` after `now`'s, at midnight. */
export const daysAfter = (now: Date, days: number) => new Date(now.getFullYear(), now.getMonth(), now.getDate() + days);
/** Worst first. */
export const SEVERITY_ORDER: readonly Severity[] = ['severe', 'minor', 'info', 'planned', 'everyday'];

// ---------------------------------------------------------------------------------------------------------------------
// Saying when.

const pad = (n: number) => String(n).padStart(2, '0');
export const localDay = (time: Date) => `${time.getFullYear()}-${pad(time.getMonth() + 1)}-${pad(time.getDate())}`;
export const sameDay = (a: Date, b: Date) => localDay(a) === localDay(b);

export function dayName(day: Date, now: Date, language: Language): string {
  if (sameDay(day, now)) return say('notice.day.today', {}, language);
  const tomorrow = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
  return sameDay(day, tomorrow)
    ? say('notice.day.tomorrow', {}, language)
    : day.toLocaleDateString(localeOf(language), { weekday: 'short', day: 'numeric', month: 'short' }).replace(',', '');
}

/** A day within the week as its weekday ("Sat"), further off as its date ("4 Oct"). */
function shortDay(day: Date, now: Date, language: Language): string {
  const days = (day.getTime() - now.getTime()) / DAY;
  return day.toLocaleDateString(
    localeOf(language),
    days < 6 ? { weekday: 'short' } : { day: 'numeric', month: 'short' }
  );
}

// A closure that ends in the small hours (TfL's often end at 04:30 Monday) is the day before's, for saying its days.
const lastDay = (end: Date) => (end.getHours() < 5 ? new Date(end.getTime() - 5 * HOUR) : end);

/** When something applies, as short as it can be said: "18:00–21:00", "until 21:00", "Sat–Sun", "until 4 Oct". */
export function sayWhen(
  starts: Date | null,
  ends: Date | null,
  now: Date,
  clockFormat: ClockFormat,
  language: Language = DEFAULT_LANGUAGE
): string | null {
  if (!ends) return null;
  // A time today on its own ("21:00"), on another day with its day ("Sat 09:00").
  const time = (t: Date) => {
    const clock = formatClockTime(t, clockFormat);
    return sameDay(t, now) ? clock : `${shortDay(t, now, language)} ${clock}`;
  };
  if (!starts || starts <= now) {
    const when = ends.getTime() - now.getTime() < DAY ? time(ends) : shortDay(lastDay(ends), now, language);
    return say('notice.until', { when }, language);
  }
  if (ends.getTime() - starts.getTime() < DAY) return `${time(starts)}–${formatClockTime(ends, clockFormat)}`;
  const first = shortDay(starts, now, language);
  const last = shortDay(lastDay(ends), now, language);
  return first === last ? first : `${first}–${last}`;
}

export const squash = (text: string | null | undefined) => (text ?? '').split(/\s/).filter(Boolean).join(' ');
export const joined = (...parts: (string | null)[]) => parts.filter(Boolean).join(' ');

// Words a sentence can't end on, so "St. Paul's" isn't taken for the end of one.
const ABBREVIATIONS = new Set(['st', 'rd', 'ave', 'mt', 'no']);

/** A provider's text without the "NORTHERN LINE:" or "WATERLOO ROAD, Southwark:" before it, which the title says. */
function withoutLead(text: string): string {
  const colon = text.indexOf(': ');
  const rest = colon > 0 && colon < 60 ? text.slice(colon + 2) : text;
  return rest.charAt(0).toUpperCase() + rest.slice(1);
}

/** A provider's text, its lead left out, in its sentences. */
function sentences(text: string): string[] {
  const rest = withoutLead(text);
  const said: string[] = [];
  let start = 0;
  for (let end = rest.indexOf('. '); end !== -1; end = rest.indexOf('. ', end + 1)) {
    const lastWord = rest.slice(start, end).split(' ').at(-1)?.toLowerCase() ?? '';
    if (ABBREVIATIONS.has(lastWord)) continue;
    said.push(rest.slice(start, end + 1));
    start = end + 2;
  }
  return [...said, rest.slice(start)].filter(Boolean);
}

/** The first sentence of a provider's text, without the "NORTHERN LINE:" or "WATERLOO ROAD, Southwark:" before it. */
export const headline = (text: string): string => sentences(text)[0] ?? '';

/** "GOOD SERVICE on the rest of the line." as "Good service on the rest of the line.": TfL shouts its statuses. */
const calmed = (sentence: string) =>
  sentence.replace(/^[A-Z]{2,}(?: [A-Z]{2,})+\b/, words => words.charAt(0) + words.slice(1).toLowerCase());

/** A provider's text for a tap: its lead left out (the title says it), a sentence to a line. */
export const readable = (text: string): string =>
  sentences(text)
    .map(sentence => calmed(sentence))
    .join('\n');

// ---------------------------------------------------------------------------------------------------------------------
// The wall clock in a time zone.

// A clock in each time zone asked about, made once: making one is slow.
const zoneClocks = new Map<string, Intl.DateTimeFormat>();

/** The wall clock in `timeZone` at `time`: its year, month (1–12), day, hour and minute. */
export function wallClock(time: number, timeZone: string) {
  let clock = zoneClocks.get(timeZone);
  if (!clock) {
    clock = new Intl.DateTimeFormat('en-GB', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      minute: 'numeric'
    });
    zoneClocks.set(timeZone, clock);
  }
  const parts: Partial<Record<Intl.DateTimeFormatPartTypes, number>> = {};
  const formatted = clock.formatToParts(new Date(time));
  for (const part of formatted) parts[part.type] = Number(part.value);
  const { year = 0, month = 1, day = 1, hour = 0, minute = 0 } = parts;
  return { year, month, day, hour, minute };
}

/** The day in `timeZone` at `time`, as "YYYY-MM-DD". */
export function zoneDay(time: number, timeZone: string): string {
  const { year, month, day } = wallClock(time, timeZone);
  return `${String(year)}-${pad(month)}-${pad(day)}`;
}

/** The kiosk's own time zone, which the Pi takes from its config's (useTimezone.ts). */
export const kioskZone = () => new Intl.DateTimeFormat().resolvedOptions().timeZone;

/** How far `timeZone` is ahead of UTC at `time`, in milliseconds. */
export function zoneOffset(time: number, timeZone: string): number {
  const { year, month, day, hour, minute } = wallClock(time, timeZone);
  return Date.UTC(year, month - 1, day, hour, minute) - Math.floor(time / 60_000) * 60_000;
}
