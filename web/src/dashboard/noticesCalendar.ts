// cspell:ignore helligdager
// The notices for days in the calendar: the next bank or public holiday (GOV.UK's for the UK, and Norway's and the
// US's, which are worked out here), and the clocks changing.

import type { BankHoliday, TouchscreenHolidays } from 'countdown-api';
import type { ClockFormat } from '../utils/clockFormat';
import { formatClockTime } from '../utils/clockFormat';
import type { Language } from '../i18n/language';
import { DEFAULT_LANGUAGE, localeOf } from '../i18n/language';
import { translate } from '../i18n/translate';
import type { Notice } from './data';
import { say } from './messages';
import { dayName, daysAfter, HOUR, localDay, sameDay, squash, wallClock, zoneOffset } from './noticesShared';

/**
 * How many days ahead the next bank or public holiday is mentioned when the config doesn't say (its `holidays`, set on
 * Settings > Notices): from that many days before it, through the day itself.
 */
export const DEFAULT_HOLIDAY_DAYS_AHEAD: TouchscreenHolidays['days_ahead'] = 7;

// ---------------------------------------------------------------------------------------------------------------------
// GOV.UK's bank holidays (v1:notices:bank-holidays), every part of the UK's.

type Division = 'england-and-wales' | 'scotland' | 'northern-ireland';

// Scotland's postcode areas (TD and DG are almost all Scottish too).
const SCOTTISH_AREAS = new Set(['AB', 'DD', 'DG', 'EH', 'FK', 'G', 'HS', 'IV', 'KA', 'KW', 'KY', 'ML', 'PA', 'PH']);
SCOTTISH_AREAS.add('TD').add('ZE');

/** The part of the UK whose bank holidays a UK postcode keeps, from its area. */
export function divisionOf(postcode: string): Division {
  const area = /^[A-Z]{1,2}/.exec(postcode.trim().toUpperCase())?.[0] ?? '';
  if (area === 'BT') return 'northern-ireland';
  return SCOTTISH_AREAS.has(area) ? 'scotland' : 'england-and-wales';
}

/** The next of `events` from today, if it is at most `daysAhead` days away. */
export function holidayNotices(
  events: readonly BankHoliday[],
  now: Date,
  language: Language = DEFAULT_LANGUAGE,
  daysAhead = DEFAULT_HOLIDAY_DAYS_AHEAD
): Notice[] {
  const today = localDay(now);
  const last = localDay(daysAfter(now, daysAhead));
  const next = events
    .filter(event => event.date >= today && event.date <= last)
    .toSorted((a, b) => a.date.localeCompare(b.date))[0];
  if (!next) return [];
  const [year = 0, month = 1, day = 1] = next.date.split('-').map(Number);
  const holiday = new Date(year, month - 1, day);
  const notes = squash(next.notes);
  return [
    {
      id: `holiday:${next.date}`,
      kind: 'holiday',
      severity: 'info',
      title: say('notice.holiday.title', {}, language),
      summary: say('notice.holiday.summary', { when: dayName(holiday, now, language), name: next.title }, language),
      detail: notes ? `${next.title} (${notes.toLowerCase()})` : next.title
    }
  ];
}

// ---------------------------------------------------------------------------------------------------------------------
// Norway's public holidays, worked out here: they need no data.

/** Easter Sunday, by the anonymous Gregorian algorithm. */
function easter(year: number): Date {
  const [a, b, c] = [year % 19, Math.floor(year / 100), year % 100];
  const [d, e] = [Math.floor(b / 4), b % 4];
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const [i, k] = [Math.floor(c / 4), c % 4];
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return new Date(year, month - 1, day);
}

/** Norway's public holidays in `year` (its helligdager and the two statutory days, 1 and 17 May), in date order. */
export function norwegianHolidays(year: number): { day: Date; holiday: string }[] {
  const sunday = easter(year);
  const fromEaster = (days: number) => new Date(sunday.getFullYear(), sunday.getMonth(), sunday.getDate() + days);
  const holidays = [
    { day: new Date(year, 0, 1), holiday: 'new_year' },
    { day: fromEaster(-3), holiday: 'maundy_thursday' },
    { day: fromEaster(-2), holiday: 'good_friday' },
    { day: sunday, holiday: 'easter_sunday' },
    { day: fromEaster(1), holiday: 'easter_monday' },
    { day: new Date(year, 4, 1), holiday: 'labour_day' },
    { day: new Date(year, 4, 17), holiday: 'constitution_day' },
    { day: fromEaster(39), holiday: 'ascension_day' },
    { day: fromEaster(49), holiday: 'whit_sunday' },
    { day: fromEaster(50), holiday: 'whit_monday' },
    { day: new Date(year, 11, 25), holiday: 'christmas_day' },
    { day: new Date(year, 11, 26), holiday: 'boxing_day' }
  ];
  return holidays.toSorted((x, y) => x.day.getTime() - y.day.getTime());
}

/** The next Norwegian public holiday from today, if it is at most `daysAhead` days away. */
export function norwegianHolidayNotices(
  now: Date,
  language: Language = DEFAULT_LANGUAGE,
  daysAhead = DEFAULT_HOLIDAY_DAYS_AHEAD
): Notice[] {
  const today = daysAfter(now, 0);
  const last = daysAfter(now, daysAhead);
  const next = [now.getFullYear(), now.getFullYear() + 1]
    .flatMap(year => norwegianHolidays(year))
    .find(({ day }) => day >= today && day <= last);
  if (!next) return [];
  const name = say('notice.holiday.name', { holiday: next.holiday }, language);
  return [
    {
      id: `holiday:${localDay(next.day)}`,
      kind: 'holiday',
      severity: 'info',
      title: say('notice.holiday.public_title', {}, language),
      summary: say('notice.holiday.summary', { when: dayName(next.day, now, language), name }, language),
      detail: name
    }
  ];
}

// ---------------------------------------------------------------------------------------------------------------------
// The US's federal holidays, worked out here too: each on its date or its weekday of the month, and the day off it
// gives when its date falls at a weekend (the Friday before a Saturday, the Monday after a Sunday).

/** A federal holiday: its day, and the weekday it is observed on (the same day, unless that is at a weekend). */
interface UsHoliday {
  day: Date;
  observed: Date;
  /** Its key in us_holiday.name. */
  holiday: string;
}

/** The `nth` `weekday` (0 is Sunday) of `month` (0 is January) in `year`; a negative `nth` counts from the month's end. */
function nthWeekday(year: number, month: number, weekday: number, nth: number): Date {
  if (nth < 0) {
    const last = new Date(year, month + 1, 0);
    return new Date(year, month, last.getDate() - ((last.getDay() - weekday + 7) % 7) + (nth + 1) * 7);
  }
  const first = new Date(year, month, 1);
  return new Date(year, month, 1 + ((weekday - first.getDay() + 7) % 7) + (nth - 1) * 7);
}

/** Days from a Sunday (0) or a Saturday (6) to the weekday it is observed on. */
const WEEKEND_SHIFT: Readonly<Record<number, number>> = { 0: 1, 6: -1 };

/** The weekday a fixed-date holiday is observed on: a Saturday's on the Friday before, a Sunday's on the Monday after. */
function observedOn(day: Date): Date {
  const shift = WEEKEND_SHIFT[day.getDay()] ?? 0;
  return new Date(day.getFullYear(), day.getMonth(), day.getDate() + shift);
}

const [MONDAY, THURSDAY] = [1, 4];

/**
 * The US's eleven federal holidays in `year` (5 U.S.C. 6103), in date order, each with the day it is observed. New
 * Year's Day on a Saturday is observed on the Friday before, in the year before.
 */
export function usHolidays(year: number): UsHoliday[] {
  const fixed = (month: number, date: number, holiday: string): UsHoliday => {
    const day = new Date(year, month, date);
    return { day, observed: observedOn(day), holiday };
  };
  const weekday = (month: number, nth: number, day: number, holiday: string): UsHoliday => {
    const date = nthWeekday(year, month, day, nth);
    return { day: date, observed: date, holiday };
  };
  return [
    fixed(0, 1, 'new_year'),
    weekday(0, 3, MONDAY, 'mlk_day'),
    weekday(1, 3, MONDAY, 'presidents_day'),
    weekday(4, -1, MONDAY, 'memorial_day'),
    fixed(5, 19, 'juneteenth'),
    fixed(6, 4, 'independence_day'),
    weekday(8, 1, MONDAY, 'labor_day'),
    weekday(9, 2, MONDAY, 'columbus_day'),
    fixed(10, 11, 'veterans_day'),
    weekday(10, 4, THURSDAY, 'thanksgiving'),
    fixed(11, 25, 'christmas_day')
  ];
}

/**
 * The next US federal holiday from today, if it, or the day it is observed, is at most `daysAhead` days away: said on
 * its own day, with the day off where that is another ("Independence Day, observed Fri 3 Jul").
 */
export function usHolidayNotices(
  now: Date,
  language: Language = DEFAULT_LANGUAGE,
  daysAhead = DEFAULT_HOLIDAY_DAYS_AHEAD
): Notice[] {
  const today = daysAfter(now, 0);
  const last = daysAfter(now, daysAhead);
  const within = (day: Date) => day >= today && day <= last;
  const next = [now.getFullYear(), now.getFullYear() + 1]
    .flatMap(year => usHolidays(year))
    .find(({ day, observed }) => within(day) || within(observed));
  if (!next) return [];
  const name = translate('us_holiday.name', language, { holiday: next.holiday });
  const observed = sameDay(next.day, next.observed)
    ? name
    : translate('us_holiday.observed', language, { name, day: dayName(next.observed, now, language) });
  return [
    {
      id: `holiday:${localDay(next.day)}`,
      kind: 'holiday',
      severity: 'info',
      title: say('notice.holiday.public_title', {}, language),
      summary: say('notice.holiday.summary', { when: dayName(next.day, now, language), name }, language),
      detail: observed
    }
  ];
}

// ---------------------------------------------------------------------------------------------------------------------
// The clocks changing, worked out here too.

/** How far ahead the clocks changing is mentioned, as on the e-paper screens. */
const CLOCK_CHANGE_AHEAD_HOURS = 7 * 24;

/** The kiosk's own time zone. */
const kioskZone = () => new Intl.DateTimeFormat().resolvedOptions().timeZone;

/** When the clock in `timeZone` next goes forward or back, within a week of `now`, or null if it doesn't. On the hour. */
export function nextClockChange(now: Date, timeZone = kioskZone()): Date | null {
  let hour = Math.floor(now.getTime() / HOUR) * HOUR;
  const offset = zoneOffset(hour, timeZone);
  for (let step = 0; step <= CLOCK_CHANGE_AHEAD_HOURS; step++) {
    hour += HOUR;
    if (zoneOffset(hour, timeZone) !== offset) return new Date(hour);
  }
  return null;
}

/** The day in `timeZone` at `time`, `days` on, as a date at noon UTC (for saying it in UTC). */
function zoneDate(time: number, timeZone: string, days = 0): Date {
  const { year, month, day } = wallClock(time, timeZone);
  return new Date(Date.UTC(year, month - 1, day + days, 12));
}

/**
 * A reminder in the week before the clock in `timeZone` (the kiosk's) goes forward or back: which way, the night or
 * the day, and the time it changes at on the clock as it is before (01:00 in March, 02:00 in October in London).
 */
export function clockChangeNotices(
  now: Date,
  clockFormat: ClockFormat,
  timeZone = kioskZone(),
  language: Language = DEFAULT_LANGUAGE
): Notice[] {
  const change = nextClockChange(now, timeZone);
  if (!change) return [];
  const before = zoneOffset(change.getTime() - 1, timeZone);
  const direction = zoneOffset(change.getTime(), timeZone) > before ? 'forward' : 'back';
  // The time on the clock as it is before the change, said as UTC.
  const at = formatClockTime(new Date(change.getTime() + before), clockFormat, 'UTC');
  const day = zoneDate(change.getTime() - 1, timeZone);
  const tonight = [0, 1].some(days => zoneDate(now.getTime(), timeZone, days).getTime() === day.getTime());
  const date = day.toLocaleDateString(localeOf(language), {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    timeZone: 'UTC'
  });
  const when = tonight
    ? say('notice.clock.tonight', {}, language)
    : say('notice.clock.on', { day: date.replace(',', '') }, language);
  const summary = `${say('notice.clock.text', { direction, when }, language)} ${at}`;
  return [
    {
      id: `clock:${change.toISOString()}`,
      kind: 'holiday',
      severity: 'info',
      title: say('notice.clock.title', {}, language),
      summary,
      detail: summary
    }
  ];
}
