// A household's bin collection days (Binable's, from countdown's bins provider), for a board in any country with an
// address set: the next collection day and what's emptied then, in the words of the board's country.

import type { DeviceNotices, StoredBinCollections } from 'countdown-api';
import type { Language } from '../i18n/language';
import { DEFAULT_LANGUAGE } from '../i18n/language';
import type { Notice } from './data';
import { say } from './messages';
import { DAY, dayName, kioskZone, zoneDay } from './noticesShared';

/** How a country's boards say the next collection. */
interface BinsBoard {
  /** The catalog's words for each kind of waste. */
  words: 'notice.bins.fraction' | 'notice.bins.fraction_gb' | 'notice.bins.fraction_us';
  /** It is mentioned while it is fewer than this many days away. */
  aheadDays: number;
  /** Whose calendar today is on, or null for the kiosk's own. */
  zone: string | null;
}

// Norway's is mentioned within the week, as on the e-paper screens. Elsewhere the bins are emptied every week or more
// often, so only from the day before. The US has several time zones, so a US board goes by the kiosk's.
const ELSEWHERE: BinsBoard = { words: 'notice.bins.fraction', aheadDays: 2, zone: null };
const BOARDS = new Map<string, BinsBoard>([
  ['NO', { words: 'notice.bins.fraction', aheadDays: 7, zone: 'Europe/Oslo' }],
  ['GB', { words: 'notice.bins.fraction_gb', aheadDays: 2, zone: 'Europe/London' }],
  ['US', { ...ELSEWHERE, words: 'notice.bins.fraction_us' }]
]);

/** A "YYYY-MM-DD" date at noon on the kiosk's calendar. */
function atNoon(date: string): Date {
  const [year = 0, month = 1, day = 1] = date.split('-').map(Number);
  return new Date(year, month - 1, day, 12);
}

/** Days from one "YYYY-MM-DD" date to another. */
const daysBetween = (from: string, to: string) => Math.round((atNoon(to).getTime() - atNoon(from).getTime()) / DAY);

/**
 * The household's next bin collection day from today: every kind of waste emptied that day in the words of the board's
 * `country` (Norway's unless said), a word several kinds share said once, under a title that says the day when it is
 * today or tomorrow ("Bin collection tomorrow" over "Recycling, Refuse"). A later day's date leads the line instead
 * ("Thu 26 Nov – Paper"), as a title with a date would be cut short. A Norwegian board mentions it in the week
 * before, as the e-paper screens do, by Norway's calendar; a UK board from the day before, by London's; any other from
 * the day before, by the calendar in `kioskTimeZone` (the kiosk's own unless given).
 */
export function binNotices(
  bins: StoredBinCollections | null | undefined,
  now: Date,
  language: Language = DEFAULT_LANGUAGE,
  country: DeviceNotices['country'] = 'NO',
  kioskTimeZone?: string
): Notice[] {
  if (!bins?.found) return [];
  const { words, aheadDays, zone } = BOARDS.get(country ?? '') ?? ELSEWHERE;
  const today = zoneDay(now.getTime(), zone ?? kioskTimeZone ?? kioskZone());
  const next = bins.collections
    .flatMap(({ dates }) => dates)
    .filter(date => date >= today && daysBetween(today, date) < aheadDays)
    .toSorted((a, b) => a.localeCompare(b))[0];
  if (!next) return [];
  const fractions = [
    ...new Set(
      bins.collections
        .filter(({ dates }) => dates.includes(next))
        .map(({ fraction }) => say(words, { fraction }, language))
    )
  ].join(', ');
  const day = (['today', 'tomorrow'] as const)[daysBetween(today, next)] ?? 'other';
  const summary =
    day === 'other'
      ? say('notice.bins.summary', { when: dayName(atNoon(next), atNoon(today), language), fractions }, language)
      : fractions;
  return [
    {
      id: `bins:${next}`,
      kind: 'holiday',
      severity: 'info',
      title: say('notice.bins.title', { day }, language),
      summary,
      detail: bins.provider ? `${summary} (${bins.provider})` : summary
    }
  ];
}
