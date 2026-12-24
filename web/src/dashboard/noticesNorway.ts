// Norway's notices: MET Norway's weather warnings. Norway's public holidays are with the other holidays, in
// noticesCalendar.ts, and the household's bin collection days, which a board in any country has, in noticesBins.ts.

import type { ClockFormat } from '../utils/clockFormat';
import type { Language } from '../i18n/language';
import { DEFAULT_LANGUAGE } from '../i18n/language';
import type { Notice } from './data';
import { say } from './messages';
import type { Severity } from './noticesShared';
import { joined, sayWhen, squash } from './noticesShared';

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
