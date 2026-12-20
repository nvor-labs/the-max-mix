// The Tube status panel's lines, from countdown-server's tfl_network (getNotices and the feed's notices event): TfL's
// /Line/Mode/tube,elizabeth-line/Status as countdown's TfL notices provider stored it. Each line shows the worst of its
// statuses in force now, in TfL's words in sentence case ("Minor delays"). New York's subway status panel is the same,
// from mta_network: the MTA's alerts naming a line, each line showing the worst in force now. A kiosk with stops in
// both cities shows both.

import type { DeviceNotices } from 'countdown-api';
import { mtaBullet } from '../components/dashboard/icons';
import type { Language } from '../i18n/language';
import { DEFAULT_LANGUAGE } from '../i18n/language';
import { mtaAlertInForce, mtaAlertStatus } from './notices';
import type { LineHealth, LineStatusItem, TubeStatusProps } from './props';

/** The parts of TfL's Line read here (the contract leaves TfL's answer open). */
interface TflLine {
  id: string;
  name: string;
  lineStatuses?: {
    statusSeverityDescription: string;
    validityPeriods?: { fromDate: string; toDate: string }[];
  }[];
}

// TfL's statuses (/Line/Meta/Severity) by how they look; any other is shown as a disruption.
const HEALTH = new Map<string, LineHealth>([
  ['Good Service', 'good'],
  ['No Issues', 'good'],
  ['Information', 'good'],
  ['Service Closed', 'closed'],
  ['Closed', 'severe'],
  ['Suspended', 'severe'],
  ['Part Suspended', 'severe'],
  ['Planned Closure', 'severe'],
  ['Part Closure', 'severe'],
  ['Severe Delays', 'severe'],
  ['Not Running', 'severe']
]);
const WORST_FIRST: readonly LineHealth[] = ['severe', 'disruption', 'closed', 'good'];
const GOOD_SERVICE = { status: 'Good service', health: 'good' } as const;

const sentenceCase = (text: string) => text.charAt(0) + text.slice(1).toLowerCase();

/** Whether a status applies at `now`: it has no periods, or one of them covers now. */
function inForce(periods: { fromDate: string; toDate: string }[] | undefined, now: Date): boolean {
  if (!periods?.length) return true;
  const time = now.getTime();
  return periods.some(period => Date.parse(period.fromDate) <= time && time <= Date.parse(period.toDate));
}

function toItem(line: TflLine, now: Date): LineStatusItem {
  const statuses = (line.lineStatuses ?? [])
    .filter(status => inForce(status.validityPeriods, now))
    .map(status => ({
      status: sentenceCase(status.statusSeverityDescription),
      health: HEALTH.get(status.statusSeverityDescription) ?? 'disruption'
    }));
  const worst = statuses.toSorted((a, b) => WORST_FIRST.indexOf(a.health) - WORST_FIRST.indexOf(b.health))[0];
  return { id: line.id, name: line.name, ...(worst ?? GOOD_SERVICE) };
}

/** The Tube status panel's lines at `now`, or null when the server has none (outside London, or its provider is down). */
export function toLineStatus(notices: DeviceNotices | null, now: Date): TubeStatusProps | null {
  // An older countdown-server leaves tfl_network out.
  const lines = (notices?.tfl_network?.lines ?? []) as unknown as TflLine[];
  return lines.length > 0 ? { network: 'tube', lines: lines.map(line => toItem(line, now)) } : null;
}

/** New York's subway status panel's lines at `now`, or null when the server sends none (no subway stop). */
export function toSubwayStatus(
  notices: DeviceNotices | null,
  now: Date,
  language: Language = DEFAULT_LANGUAGE
): TubeStatusProps | null {
  // An older countdown-server leaves mta_network out.
  const alerts = notices?.mta_network?.alerts;
  return alerts ? { network: 'subway', lines: subwayLines(alerts, now, language) } : null;
}

/** New York's subway lines as their bullets write them, in the MTA's order (the shuttles are all S). */
const SUBWAY_LINES: readonly string[] = '1 2 3 4 5 6 7 A C E B D F M G J Z L N Q R W S SIR'.split(' ');

// The MTA's alert types where a line, or part of it, doesn't run or barely does; the others are a disruption.
const SUBWAY_SEVERE: ReadonlySet<string> = new Set([
  'Suspended',
  'Part Suspended',
  'Severe Delays',
  'Planned - Suspended',
  'Planned - Part Suspended'
]);

type MtaAlerts = NonNullable<DeviceNotices['mta_network']>['alerts'];

/** Every subway line with the worst of the alerts naming it in force at `now`, Good service with none. */
function subwayLines(alerts: MtaAlerts, now: Date, language: Language): LineStatusItem[] {
  const worst = new Map<string, Pick<LineStatusItem, 'status' | 'health'>>();
  for (const alert of alerts) {
    const known = mtaAlertStatus(alert.alert_type, language);
    if (!known || !mtaAlertInForce(alert.active_periods, now)) continue;
    const health: LineHealth = SUBWAY_SEVERE.has(known.type) ? 'severe' : 'disruption';
    for (const route of alert.route_ids) {
      const line = mtaBullet(route).text;
      const current = worst.get(line);
      if (!current || WORST_FIRST.indexOf(health) < WORST_FIRST.indexOf(current.health)) {
        worst.set(line, { status: sentenceCase(known.status), health });
      }
    }
  }
  return SUBWAY_LINES.map(line => ({ id: line, name: line, ...(worst.get(line) ?? GOOD_SERVICE) }));
}

/** A row of the Tube status panel: one line, or every quiet line sharing a status. */
export interface LineGroup {
  /** The status for a collapsed row, else the line's id. */
  key: string;
  status: string;
  health: LineHealth;
  /** In TfL's order. */
  lines: LineStatusItem[];
}

// Statuses with nothing wrong (Good service, Service closed) collapse into one row each; any other keeps a row per line.
const QUIET: ReadonlySet<LineHealth> = new Set(['good', 'closed']);

/**
 * The panel's rows, worst first: on the Tube a line with something wrong has its own row, and quiet lines sharing a
 * status collapse into one row, so the collapsed rows (Good service the last of all) sit at the bottom. On the subway,
 * whose bullets name their lines, every status is one row of its lines.
 */
export function groupLines(
  lines: readonly LineStatusItem[],
  network: TubeStatusProps['network'] = 'tube'
): LineGroup[] {
  const groups: LineGroup[] = [];
  for (const line of lines) {
    const key = network === 'subway' || QUIET.has(line.health) ? line.status : line.id;
    const group = groups.find(each => each.key === key);
    if (group) group.lines.push(line);
    else groups.push({ key, status: line.status, health: line.health, lines: [line] });
  }
  const shared = (group: LineGroup) => Number(group.lines.length > 1);
  return groups.toSorted(
    (a, b) => WORST_FIRST.indexOf(a.health) - WORST_FIRST.indexOf(b.health) || shared(a) - shared(b)
  );
}

/** How many subway bullets the panel puts across one of its rows, leaving the statuses a column of their own. */
export const BULLETS_PER_ROW = 6;

/** How many of the panel's rows its groups take: one each on the Tube; on the subway, a row per BULLETS_PER_ROW lines. */
export function statusRowCount({ network, lines }: TubeStatusProps): number {
  const groups = groupLines(lines, network);
  return network === 'tube'
    ? groups.length
    : groups.reduce((rows, group) => rows + Math.ceil(group.lines.length / BULLETS_PER_ROW), 0);
}
