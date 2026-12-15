// The US's notices: the National Weather Service's alerts and the MTA's subway alerts. The US's federal holidays are
// with the other holidays, in noticesCalendar.ts.

import type { MtaAlert, NwsAlert } from 'countdown-api';
import type { ClockFormat } from '../utils/clockFormat';
import type { Language } from '../i18n/language';
import { DEFAULT_LANGUAGE } from '../i18n/language';
import { mtaBullet } from '../components/dashboard/icons';
import type { Notice } from './data';
import { say } from './messages';
import type { Severity } from './noticesShared';
import { headline, joined, sayWhen, squash } from './noticesShared';

// ---------------------------------------------------------------------------------------------------------------------
// The National Weather Service's alerts for a US ZIP code's point (v1:notices:nws:<zip>), as countdown's NWS provider
// keeps them.

// The NWS's severities: extreme and severe (warnings) are red; moderate (most advisories and watches) a disruption;
// minor and unknown (statements) only said.
const NWS_SEVERITY: Readonly<Record<NwsAlert['severity'], Severity>> = {
  Extreme: 'severe',
  Severe: 'severe',
  Moderate: 'minor',
  Minor: 'info',
  Unknown: 'info'
};

/** An NWS description in its paragraphs, "* WHAT...Heavy snow" said as "What: Heavy snow". */
function nwsParagraphs(description: string | null | undefined): string[] {
  return (description ?? '')
    .split(/\n\s*\n/)
    .map(paragraph =>
      squash(paragraph).replace(
        /^\* ([A-Z][A-Z ]*)\.\.\./,
        (_, label: string) => `${label.charAt(0)}${label.slice(1).toLowerCase()}: `
      )
    );
}

/**
 * The notices for the NWS's alerts that haven't ended at `now`: the event and when it applies, with the NWS's own
 * words kept for a tap.
 */
export function nwsNotices(
  alerts: readonly NwsAlert[],
  now: Date,
  clockFormat: ClockFormat,
  language: Language = DEFAULT_LANGUAGE
): Notice[] {
  const notices: Notice[] = [];
  for (const alert of alerts) {
    const event = squash(alert.event);
    const to = alert.ends ?? alert.expires;
    const starts = alert.onset ? new Date(alert.onset) : null;
    const ends = to ? new Date(to) : null;
    if (!event || (ends && ends < now)) continue;
    const said = [alert.headline, ...nwsParagraphs(alert.description), alert.instruction]
      .map(part => squash(part))
      .filter(Boolean);
    notices.push({
      id: `nws:${alert.id}`,
      kind: 'weather',
      severity: NWS_SEVERITY[alert.severity],
      title: say('notice.weather.title', {}, language),
      summary: joined(event, sayWhen(starts, ends, now, clockFormat, language)),
      detail: said.length > 0 ? said.join('\n') : event
    });
  }
  return notices;
}

// ---------------------------------------------------------------------------------------------------------------------
// The MTA's subway service alerts (v1:notices:mta-alerts), which the server has already narrowed to those about the
// kiosk's stations and their lines.

// The MTA's alert types worth a notice, how bad each is, and its key in the catalog's notice.line.status where it has
// one (any other is said in the MTA's own words in English). Planned works only where a line or part of it doesn't run,
// or trains skip stops, while they are in force; extra service, schedules and station notices aren't worth one.
const MTA_ALERTS = new Map<string, readonly [Severity, string | null]>([
  ['Suspended', ['severe', 'suspended']],
  ['Part Suspended', ['minor', 'part_suspended']],
  ['Severe Delays', ['minor', 'severe_delays']],
  ['Delays', ['minor', null]],
  ['Some Delays', ['info', null]],
  ['Slow Speeds', ['info', null]],
  ['Reduced Service', ['info', null]],
  ['Trains Rerouted', ['info', null]],
  ['Stops Skipped', ['info', null]],
  ['Express to Local', ['info', null]],
  ['Planned - Suspended', ['planned', 'closed']],
  ['Planned - Part Suspended', ['planned', 'part_closed']],
  ['Planned - Stops Skipped', ['planned', null]]
]);

/** Whether an alert's active periods (either end open) include `now`; one with none always is. */
export function mtaAlertInForce(periods: MtaAlert['active_periods'], now: Date): boolean {
  if (periods.length === 0) return true;
  const time = now.getTime();
  return periods.some(({ start, end }) => (!start || Date.parse(start) <= time) && (!end || time <= Date.parse(end)));
}

/**
 * An MTA alert type's severity and its words for a line's status ("Part suspended"; "Delays" in the MTA's own words in
 * English), or null for a type not worth a notice.
 */
export function mtaAlertStatus(
  alertType: string | null | undefined,
  language: Language = DEFAULT_LANGUAGE
): { type: string; severity: Severity; status: string } | null {
  const type = squash(alertType);
  const known = MTA_ALERTS.get(type);
  if (!known) return null;
  const [severity, key] = known;
  const status =
    key || language !== 'en'
      ? say('notice.line.status', { status: key ?? 'other' }, language)
      : type.replace(/^Planned - /, '');
  return { type, severity, status };
}

/**
 * The MTA's text, a paragraph to a line, without the space it leaves where a station's name was a link ("Wash Sq .").
 */
const mtaText = (said: string | null | undefined): string =>
  (said ?? '')
    .split('\n')
    .map(paragraph => squash(paragraph).replaceAll(/ (?=[.,;:!?])/g, ''))
    .filter(Boolean)
    .join('\n');

/**
 * The notices for the MTA's alerts worth one and in force at `now`, as TfL's line statuses are said: "A, C: Delays"
 * over the MTA's headline, with its description kept for a tap.
 */
export function mtaAlertNotices(
  alerts: readonly MtaAlert[],
  now: Date,
  language: Language = DEFAULT_LANGUAGE
): Notice[] {
  const notices: Notice[] = [];
  for (const alert of alerts) {
    const known = mtaAlertStatus(alert.alert_type, language);
    if (!known || !mtaAlertInForce(alert.active_periods, now)) continue;
    const { severity, status } = known;
    const lines = [...new Set(alert.route_ids.map(route => mtaBullet(route).text))];
    const header = squash(mtaText(alert.header_text));
    const label = say('notice.line.label', { mode: 'subway', count: lines.length, lines: lines.join(', ') }, language);
    notices.push({
      id: `mta:${alert.id}`,
      kind: severity === 'planned' ? 'closure' : 'delays',
      severity,
      title: lines.length > 0 ? say('notice.line.title', { label, status }, language) : status,
      summary: header ? headline(header) : status,
      detail: mtaText(alert.description_text) || header || status,
      network: 'mta'
    });
  }
  return notices;
}
