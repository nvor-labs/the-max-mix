// The UK's notices: TfL's line statuses, its station and road disruptions, the Met Office's weather warnings and the
// Environment Agency's flood warnings. GOV.UK's bank holidays are with the other holidays, in noticesCalendar.ts.

import type { FloodWarning, MetOfficeFeedItem, NoticeShort } from 'countdown-api';
import type { ClockFormat } from '../utils/clockFormat';
import type { Language } from '../i18n/language';
import { DEFAULT_LANGUAGE } from '../i18n/language';
import type { Notice } from './data';
import { say } from './messages';
import type { Severity } from './noticesShared';
import { DAY, headline, joined, readable, sayWhen, SEVERITY_ORDER, squash, zoneOffset } from './noticesShared';

// ---------------------------------------------------------------------------------------------------------------------
// TfL's line statuses (v1:notices:tfl-lines:<stop id>), in TfL's /Line/{ids}/Status shape, which the contract leaves
// open: the parts read here.

interface TflValidityPeriod {
  fromDate: string;
  toDate: string;
}

export interface TflLine {
  id: string;
  name: string;
  modeName?: string;
  lineStatuses?: { statusSeverityDescription: string; reason?: string | null; validityPeriods?: TflValidityPeriod[] }[];
}

// TfL's statuses worth a notice (/Line/Meta/Severity lists them all, the same for every mode), as on the e-paper
// screens (countdown's renderer, notices/tfl.py): how bad each is, and its key in the catalog's notice.line.status.
// Suspended is the worst (red); a part suspension and severe delays are a disruption (amber); issues are only said.
// Closures are planned works whenever they are in force.
const LINE_STATUSES = new Map<string, readonly [Severity, string]>([
  ['Suspended', ['severe', 'suspended']],
  ['Part Suspended', ['minor', 'part_suspended']],
  ['Severe Delays', ['minor', 'severe_delays']],
  ['Issues Reported', ['info', 'issues']],
  ['Part Closure', ['planned', 'part_closed']],
  ['Planned Closure', ['planned', 'closed']],
  ['Closed', ['planned', 'closed']],
  ['Not Running', ['planned', 'not_running']]
]);
// Everything else isn't: minor delays, a reduced service, bus diversions ("Special Service"), Service Closed (after the
// last train), Good Service.

/**
 * The period a status applies in at `now`: undefined for a status with no periods, which applies; null for one whose
 * periods are all over or still to come (a closure later this week), which doesn't.
 */
function periodInForce(periods: TflValidityPeriod[], now: Date): TflValidityPeriod | null | undefined {
  if (periods.length === 0) return undefined;
  const time = now.getTime();
  return periods.find(p => Date.parse(p.fromDate) <= time && time <= Date.parse(p.toDate)) ?? null;
}

// TfL's period for a disruption is usually just "today", which says nothing: its end is said only for one that runs
// for days.
function periodWhen(
  period: TflValidityPeriod | undefined,
  now: Date,
  clockFormat: ClockFormat,
  language: Language
): string | null {
  if (!period) return null;
  const from = new Date(period.fromDate);
  const to = new Date(period.toDate);
  return to.getTime() - from.getTime() >= DAY ? sayWhen(null, to, now, clockFormat, language) : null;
}

interface LineEntry {
  notice: Notice;
  mode: string;
  lines: string[];
  /** The status's key in notice.line.status. */
  status: string;
}

/** A line's notice's title: "Northern line: Severe delays", "Bus 333: Suspended", "Buses 333, 415: Part suspended". */
function lineTitle({ mode, lines, status }: LineEntry, language: Language): string {
  return say(
    'notice.line.title',
    {
      label: say('notice.line.label', { mode, count: lines.length, lines: lines.join(', ') }, language),
      status: say('notice.line.status', { status }, language)
    },
    language
  );
}

/**
 * The notices for the statuses of `lines` that are worth one and apply at `now`. A reason a model has shortened
 * (`shorts`, stored beside the statuses) is said in its short form; any other by its first sentence.
 */
export function lineNotices(
  lines: readonly TflLine[],
  now: Date,
  clockFormat: ClockFormat,
  shorts: readonly NoticeShort[] = [],
  language: Language = DEFAULT_LANGUAGE
): Notice[] {
  const shortOf = new Map(shorts.map(short => [short.text, short.summary]));
  const entries: LineEntry[] = [];
  // TfL repeats a bus closure word for word on every route it affects, which is one notice.
  const byReason = new Map<string, LineEntry>();
  for (const line of lines) {
    const mode = line.modeName ?? '';
    const name = mode === 'bus' ? line.name : line.name.replace(/ line$/i, '');
    const statuses = line.lineStatuses ?? [];
    for (const status of statuses) {
      const description = status.statusSeverityDescription;
      const known = LINE_STATUSES.get(description);
      if (!known) continue;
      const period = periodInForce(status.validityPeriods ?? [], now);
      if (period === null) continue;
      const [severity, key] = known;
      const reason = squash(status.reason);
      const seen = reason ? byReason.get(`${mode}:${reason}`) : undefined;
      if (seen) {
        if (!seen.lines.includes(name)) seen.lines.push(name);
        // The worse of the two counts, and names the notice.
        if (SEVERITY_ORDER.indexOf(severity) < SEVERITY_ORDER.indexOf(seen.notice.severity)) {
          seen.notice.severity = severity;
          seen.status = key;
        }
        continue;
      }
      const entry: LineEntry = {
        mode,
        lines: [name],
        status: key,
        notice: {
          id: `tfl:${line.id}:${description}`,
          kind: severity === 'planned' ? 'closure' : 'delays',
          severity,
          title: '',
          summary: reason
            ? (shortOf.get(reason) ?? headline(reason))
            : joined(
                say('notice.line.status', { status: key }, language),
                periodWhen(period, now, clockFormat, language)
              ),
          detail: reason ? readable(reason) : description
        }
      };
      if (reason) byReason.set(`${mode}:${reason}`, entry);
      entries.push(entry);
    }
  }
  return entries.map(entry => ({ ...entry.notice, title: lineTitle(entry, language) }));
}

// ---------------------------------------------------------------------------------------------------------------------
// The Met Office's warnings feed for the postcode's region (v1:notices:met-office:<postcode>).

const WARNING_TITLE = /^(red|amber|yellow) warning of (.+?) affecting/i;
const WARNING_AREAS = / affecting (.+?)(?: valid from |$)/i;
const WARNING_VALIDITY = /valid from (\d{2})(\d{2}) \w{3} (\d{1,2}) (\w{3}) to (\d{2})(\d{2}) \w{3} (\d{1,2}) (\w{3})/i;
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

/** How far Europe/London is ahead of UTC at `time`, in milliseconds. */
const londonOffset = (time: number) => zoneOffset(time, 'Europe/London');

/** A UK wall-clock time with no year (the feed leaves it out), as an instant: the year that puts it nearest `now`. */
function ukTime(hour: string, minute: string, day: string, month: string, now: Date): Date | null {
  const monthIndex = MONTHS.indexOf(month.toLowerCase());
  if (monthIndex === -1) return null;
  const instant = (year: number) => {
    const wall = Date.UTC(year, monthIndex, Number(day), Number(hour), Number(minute));
    return wall - londonOffset(wall - londonOffset(wall));
  };
  const year = now.getUTCFullYear();
  let nearest = instant(year);
  for (const candidate of [instant(year - 1), instant(year + 1)]) {
    if (Math.abs(candidate - now.getTime()) < Math.abs(nearest - now.getTime())) nearest = candidate;
  }
  return new Date(nearest);
}

/** The notices for the Met Office's warnings that haven't ended at `now`. */
export function weatherNotices(
  items: readonly MetOfficeFeedItem[],
  now: Date,
  clockFormat: ClockFormat,
  language: Language
): Notice[] {
  const notices: Notice[] = [];
  for (const [index, item] of items.entries()) {
    const title = squash(item.title);
    const description = squash(item.description);
    const match = WARNING_TITLE.exec(title);
    if (!match) continue;
    const [, colour = '', hazard = ''] = match;
    const [
      ,
      fromHour = '',
      fromMinute = '',
      fromDay = '',
      fromMonth = '',
      toHour = '',
      toMinute = '',
      toDay = '',
      toMonth = ''
    ] = WARNING_VALIDITY.exec(description) ?? [];
    const starts = ukTime(fromHour, fromMinute, fromDay, fromMonth, now);
    const ends = ukTime(toHour, toMinute, toDay, toMonth, now);
    if (ends && ends < now) continue;
    const level = colour.toLowerCase();
    const warning = say('notice.weather.warning', { colour: level, hazard: hazard.toLowerCase() }, language);
    const when = sayWhen(starts, ends, now, clockFormat, language);
    // "London & South East England: Lambeth, Southwark": the places, from between "affecting" and "valid from".
    const where = WARNING_AREAS.exec(description)?.[1]?.trim() ?? '';
    notices.push({
      id: `met-office:${index}:${level}:${hazard.toLowerCase()}`,
      kind: 'weather',
      severity: level === 'yellow' ? 'minor' : 'severe',
      title: say('notice.weather.title', {}, language),
      summary: joined(warning, when),
      detail: where || description || title,
      items: [{ id: 'warning', title: warning.charAt(0).toUpperCase() + warning.slice(1), line: when ?? '' }]
    });
  }
  return notices;
}

// ---------------------------------------------------------------------------------------------------------------------
// What's wrong at the TfL stops themselves (v1:notices:tfl-stations:<stop id>): lifts out of order, closed entrances,
// in TfL's /StopPoint/{ids}/Disruption shape, which the contract leaves open: the parts read here.

export interface TflDisruptedPoint {
  commonName?: string;
  description?: string;
  toDate?: string | null;
}

/** "Kennington" for "Kennington Underground Station", as on the e-paper screens. */
const shortStationName = (name: string) => name.replace(/ (Underground|Rail|DLR)? ?Station$/, '').trim();

/** A provider's text in the short form a model made of it, matched with its whitespace squashed. */
function shortsOf(shorts: readonly NoticeShort[]): Map<string, string> {
  return new Map(shorts.map(short => [squash(short.text), short.summary]));
}

/**
 * The notices for what TfL says is wrong at the stops (`points`), leaving out what's over by `now`, each once: TfL often
 * lists the same one more than once, for different dates. Never more than info, as on the e-paper screens.
 */
export function stationNotices(
  points: readonly TflDisruptedPoint[],
  now: Date,
  shorts: readonly NoticeShort[] = [],
  language: Language = DEFAULT_LANGUAGE
) {
  const shortOf = shortsOf(shorts);
  const notices: Notice[] = [];
  const seen = new Set<string>();
  for (const point of points) {
    if (point.toDate && Date.parse(point.toDate) < now.getTime()) continue;
    // TfL leads with the station's name in capitals ("KENNINGTON UNDERGROUND STATION: ..."), which the title says.
    const description = squash(point.description);
    const colon = description.indexOf(':');
    const text = colon === -1 ? description : description.slice(colon + 1).trim();
    const station = shortStationName(squash(point.commonName));
    if (!text || seen.has(`${station}:${text}`)) continue;
    seen.add(`${station}:${text}`);
    notices.push({
      id: `station:${station}:${text}`,
      kind: 'delays',
      severity: 'info',
      title: say('notice.station.title', { station }, language),
      summary: shortOf.get(description) ?? headline(text),
      detail: readable(description)
    });
  }
  return notices;
}

// ---------------------------------------------------------------------------------------------------------------------
// TfL's road disruptions near the postcode (v1:notices:tfl-roads:<place>), in TfL's /Road/all/Disruption shape, which
// the contract leaves open: the parts read here.

export interface TflRoadDisruption {
  id: string;
  severity?: string;
  category?: string;
  comments?: string;
  endDateTime?: string | null;
}

// TfL's road severities worth a notice (/Road/Meta/Severities has them all), as on the e-paper screens.
const ROAD_SEVERITY = new Map<string, Severity>([
  ['Severe', 'minor'],
  ['Serious', 'info']
]);

/** "[A3] Kennington Park Road (SE11) (Lambeth) - Northbound closed" as "[A3] Kennington Park Road – Northbound closed". */
function roadComments(comments: string): string {
  const dash = comments.indexOf(' - ');
  if (dash === -1) return comments;
  // Each "(...)" left out: what follows a "(" from its ")" on.
  const parts = comments.slice(0, dash).split('(');
  const road = squash(parts.map(part => part.slice(part.indexOf(')') + 1)).join(' '));
  return `${road} – ${comments.slice(dash + 3).trim()}`;
}

/** The notices for the severe and serious road disruptions among `disruptions` (the nearby ones), while they last. */
export function roadNotices(
  disruptions: readonly TflRoadDisruption[],
  now: Date,
  shorts: readonly NoticeShort[] = [],
  language: Language = DEFAULT_LANGUAGE
): Notice[] {
  const shortOf = shortsOf(shorts);
  const notices: Notice[] = [];
  for (const disruption of disruptions) {
    const severity = ROAD_SEVERITY.get(disruption.severity ?? '');
    if (!severity) continue;
    if (disruption.endDateTime && Date.parse(disruption.endDateTime) < now.getTime()) continue;
    const comments = squash(disruption.comments);
    notices.push({
      id: `road:${disruption.id}`,
      kind: 'road',
      severity,
      title: say('notice.road.title', {}, language),
      summary:
        shortOf.get(comments) ??
        say('notice.road.text', { category: squash(disruption.category), comments: roadComments(comments) }, language),
      detail: comments
    });
  }
  return notices;
}

// ---------------------------------------------------------------------------------------------------------------------
// The Environment Agency's flood warnings near the postcode (v1:notices:floods:<place>).

// Its severityLevel: 1 a severe flood warning, 2 a flood warning, 3 a flood alert; 4, no longer in force, isn't worth one.
// Both warnings are red, as an amber weather warning is.
const FLOOD_LEVELS = new Map<number, readonly [Severity, string]>([
  [1, ['severe', 'severe']],
  [2, ['severe', 'warning']],
  [3, ['info', 'alert']]
]);

/** The notices for the EA's warnings still in force, in its order. */
export function floodNotices(warnings: readonly FloodWarning[], language: Language = DEFAULT_LANGUAGE): Notice[] {
  const notices: Notice[] = [];
  for (const warning of warnings) {
    const known = FLOOD_LEVELS.get(warning.severityLevel);
    if (!known) continue;
    const [severity, level] = known;
    const where = squash(warning.description);
    notices.push({
      id: `flood:${warning.floodAreaID}:${String(warning.severityLevel)}`,
      kind: 'weather',
      severity,
      title: say('notice.flood.title', { level }, language),
      summary: where,
      detail: where
    });
  }
  return notices;
}
