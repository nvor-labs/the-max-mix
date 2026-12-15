// Norway's notices: MET Norway's weather warnings and the household's bin collection days. Norway's public holidays are
// with the other holidays, in noticesCalendar.ts.

import type { StoredBinCollections } from 'countdown-api';
import type { ClockFormat } from '../utils/clockFormat';
import type { Language } from '../i18n/language';
import { DEFAULT_LANGUAGE } from '../i18n/language';
import type { Notice } from './data';
import { say } from './messages';
import type { Severity } from './noticesShared';
import { DAY, dayName, joined, pad, sayWhen, squash, wallClock } from './noticesShared';

// ---------------------------------------------------------------------------------------------------------------------
// MET Norway's weather warnings (MetAlerts) covering a Norwegian postcode, which the server has already narrowed to the
// place: a GeoJSON FeatureCollection, MET's names in each Feature's properties.

interface MetAlertsFeature {
  properties?: Record<string, unknown> | null;
  when?: { interval?: string[] } | null;
}

const text = (value: unknown) => (typeof value === 'string' ? squash(value) : '');

const METALERTS_SEVERITY = new Map<string, Severity>([
  ['red', 'severe'],
  ['orange', 'severe'],
  ['yellow', 'minor']
]);

/** A warning's level, "yellow", "orange" or "red": its riskMatrixColor, or from its awareness_level ("2; yellow; Moderate"). */
function metAlertsColour(properties: Record<string, unknown>): string | null {
  const colour = text(properties['riskMatrixColor']).toLowerCase();
  if (METALERTS_SEVERITY.has(colour)) return colour;
  const parts = text(properties['awareness_level'])
    .split(';')
    .map(part => part.trim().toLowerCase());
  return parts.find(part => METALERTS_SEVERITY.has(part)) ?? null;
}

/** The notices for MetAlerts' warnings (`answer`, the one in the kiosk's language) that haven't ended at `now`. */
export function metAlertsNotices(
  answer: unknown,
  now: Date,
  clockFormat: ClockFormat,
  language: Language = DEFAULT_LANGUAGE
): Notice[] {
  const features = (answer as { features?: MetAlertsFeature[] | null } | null)?.features ?? [];
  const notices: Notice[] = [];
  for (const [index, feature] of features.entries()) {
    const properties = feature.properties ?? {};
    const colour = metAlertsColour(properties);
    const hazard = (text(properties['eventAwarenessName']) || text(properties['event'])).toLowerCase();
    if (!colour || !hazard) continue;
    const [from, to] = [feature.when?.interval?.[0], feature.when?.interval?.at(-1)];
    const starts = from ? new Date(from) : null;
    const ends = to ? new Date(to) : null;
    if (ends && ends < now) continue;
    const said = ['description', 'consequences', 'instruction'].map(name => text(properties[name])).filter(Boolean);
    notices.push({
      id: `metalerts:${text(properties['id']) || String(index)}`,
      kind: 'weather',
      severity: METALERTS_SEVERITY.get(colour) ?? 'minor',
      title: say('notice.weather.title', {}, language),
      summary: joined(
        say('notice.weather.warning', { colour, hazard }, language),
        sayWhen(starts, ends, now, clockFormat, language)
      ),
      detail: said.length > 0 ? said.join('\n') : text(properties['title'])
    });
  }
  return notices;
}

// ---------------------------------------------------------------------------------------------------------------------
// A Norwegian household's bin collection days (Binable's, from countdown's bins provider).

/** The next bin collection is mentioned this many days ahead, as on the e-paper screens: within the week. */
const BINS_AHEAD_DAYS = 7;
/** Binable's collection days are Norwegian dates. */
const BINS_ZONE = 'Europe/Oslo';

/** A "YYYY-MM-DD" date as its midnight in UTC. */
function utcDay(date: string): number {
  const [year = 0, month = 1, day = 1] = date.split('-').map(Number);
  return Date.UTC(year, month - 1, day);
}

/** Days from one "YYYY-MM-DD" date to another. */
const daysBetween = (from: string, to: string) => Math.round((utcDay(to) - utcDay(from)) / DAY);

/**
 * The household's next bin collection day from today (in Norway), if it is less than a week away, as on the e-paper
 * screens: when, and every kind of waste emptied that day, each said once ("Tomorrow – Paper, Residual waste").
 */
export function binNotices(
  bins: StoredBinCollections | null | undefined,
  now: Date,
  language: Language = DEFAULT_LANGUAGE
): Notice[] {
  if (!bins?.found) return [];
  const clock = wallClock(now.getTime(), BINS_ZONE);
  const today = `${String(clock.year)}-${pad(clock.month)}-${pad(clock.day)}`;
  const next = bins.collections
    .flatMap(({ dates }) => dates)
    .filter(date => date >= today && daysBetween(today, date) < BINS_AHEAD_DAYS)
    .toSorted((a, b) => a.localeCompare(b))[0];
  if (!next) return [];
  const fractions = [
    ...new Set(
      bins.collections
        .filter(({ dates }) => dates.includes(next))
        .map(({ fraction }) => say('notice.bins.fraction', { fraction }, language))
    )
  ].join(', ');
  // The day and today on the kiosk's calendar, at noon, as Norway has them.
  const [year = 0, month = 1, day = 1] = next.split('-').map(Number);
  const when = dayName(
    new Date(year, month - 1, day, 12),
    new Date(clock.year, clock.month - 1, clock.day, 12),
    language
  );
  const summary = say('notice.bins.summary', { when, fractions }, language);
  return [
    {
      id: `bins:${next}`,
      kind: 'holiday',
      severity: 'info',
      title: say('notice.bins.title', {}, language),
      summary,
      detail: bins.provider ? `${summary} (${bins.provider})` : summary
    }
  ];
}
