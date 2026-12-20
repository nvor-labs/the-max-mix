// cspell:ignore Innstilt
import { describe, expect, it } from 'vitest';
import type { DeviceNotices } from 'countdown-api';
import network from '../../../vendor/countdown-api/src/countdown_api/fixtures/tfl_network.json';
import panels from '../../../vendor/countdown-api/src/countdown_api/fixtures/device_panels.json';
import newYork from '../../../vendor/countdown-api/src/countdown_api/fixtures/device_notices_new_york.json';
import { groupLines, statusRowCount, toLineStatus, toSubwayStatus } from './lineStatus';

const NOTICES = panels.notices as unknown as DeviceNotices;
// Within the example's statuses' periods.
const NOW = new Date('2026-09-25T12:00:00Z');

const withLines = (lines: object[]): DeviceNotices => ({
  ...NOTICES,
  tfl_network: { fetched_at: NOW.toISOString(), lines: lines as never[] }
});
const line = (...statuses: { statusSeverityDescription: string; validityPeriods?: object[] }[]) => ({
  id: 'northern',
  name: 'Northern',
  lineStatuses: statuses
});

describe('toLineStatus', () => {
  it("gives every line in TfL's order, each with its status in sentence case and how it looks", () => {
    const status = toLineStatus(NOTICES, NOW);

    expect(status?.lines).toHaveLength(network.value.lines.length);
    expect(status?.lines.map(item => item.id)).toEqual(network.value.lines.map(item => item.id));
    const byId = new Map(status?.lines.map(item => [item.id, item]));
    expect(byId.get('bakerloo')).toEqual({ id: 'bakerloo', name: 'Bakerloo', status: 'Good service', health: 'good' });
    expect(byId.get('central')).toMatchObject({ status: 'Minor delays', health: 'disruption' });
    expect(byId.get('district')).toMatchObject({ status: 'Part closure', health: 'severe' });
    expect(byId.get('waterloo-city')).toMatchObject({ status: 'Service closed', health: 'closed' });
    expect(byId.get('elizabeth')).toMatchObject({ name: 'Elizabeth line', health: 'good' });
  });

  it("shows the worst of a line's statuses in force now, and good service when none is", () => {
    const later = [{ fromDate: '2026-09-26T05:00:00Z', toDate: '2026-09-27T05:00:00Z' }];
    const status = (lineStatus: ReturnType<typeof line>) => toLineStatus(withLines([lineStatus]), NOW)?.lines[0];

    expect(
      status(line({ statusSeverityDescription: 'Minor Delays' }, { statusSeverityDescription: 'Part Suspended' }))
    ).toMatchObject({ status: 'Part suspended', health: 'severe' });
    expect(status(line({ statusSeverityDescription: 'Planned Closure', validityPeriods: later }))).toMatchObject({
      status: 'Good service',
      health: 'good'
    });
    expect(status(line({ statusSeverityDescription: 'Bus Service' }))).toMatchObject({ health: 'disruption' });
  });

  it('is null without the network: none stored, outside London, or an older server', () => {
    expect(toLineStatus(null, NOW)).toBeNull();
    expect(toLineStatus({ ...NOTICES, tfl_network: null }, NOW)).toBeNull();
    expect(toLineStatus({ ...NOTICES, tfl_network: undefined } as unknown as DeviceNotices, NOW)).toBeNull();
    expect(toLineStatus(withLines([]), NOW)).toBeNull();
  });
});

describe('groupLines', () => {
  it('gives each line with something wrong its own row, worst first, and collapses quiet lines sharing a status', () => {
    const lines = toLineStatus(NOTICES, NOW)?.lines ?? [];
    const delayed = { id: 'jubilee', name: 'Jubilee', status: 'Minor delays', health: 'disruption' as const };
    const severe = { id: 'victoria', name: 'Victoria', status: 'Severe delays', health: 'severe' as const };

    const rows = (items: typeof lines) =>
      groupLines(items).map(group => [group.status, group.lines.map(item => item.id).join(',')]);

    expect(rows(lines)).toEqual([
      ['Part closure', 'district'],
      ['Minor delays', 'central'],
      ['Service closed', 'waterloo-city'],
      ['Good service', 'bakerloo,circle,elizabeth,hammersmith-city,jubilee,metropolitan,northern,piccadilly,victoria']
    ]);
    const others = lines.filter(item => !['jubilee', 'victoria'].includes(item.id));
    expect(rows([...others, delayed, severe]).slice(0, 4)).toEqual([
      ['Part closure', 'district'],
      ['Severe delays', 'victoria'],
      ['Minor delays', 'central'],
      ['Minor delays', 'jubilee']
    ]);
    const closed = lines.map(item => ({ ...item, status: 'Service closed', health: 'closed' as const }));
    expect(rows(closed)).toEqual([['Service closed', lines.map(item => item.id).join(',')]]);
  });
});

describe('toSubwayStatus', () => {
  const NEW_YORK = newYork.notices as unknown as DeviceNotices;
  const FETCHED = new Date(newYork.notices.mta_alerts.fetched_at);
  const withAlerts = (alerts: object[]): DeviceNotices => ({
    ...NEW_YORK,
    mta_network: { fetched_at: FETCHED.toISOString(), alerts: alerts as never[] }
  });
  const alert = (alertType: string, routeIds: string[], start: string | null = null) => ({
    id: `lmm:alert:${alertType}`,
    alert_type: alertType,
    route_ids: routeIds,
    stop_ids: [],
    header_text: alertType,
    description_text: null,
    active_periods: [{ start, end: null }]
  });

  it("gives every subway line in the MTA's order, each with the worst alert naming it in force", () => {
    const status = toSubwayStatus(NEW_YORK, FETCHED);

    expect(status?.network).toBe('subway');
    expect(status?.lines.map(item => item.id).join(' ')).toBe('1 2 3 4 5 6 7 A C E B D F M G J Z L N Q R W S SIR');
    const byId = new Map(status?.lines.map(item => [item.id, item]));
    expect(byId.get('1')).toEqual({ id: '1', name: '1', status: 'Delays', health: 'disruption' });
    expect(byId.get('N')).toMatchObject({ status: 'Part closed', health: 'severe' });
    expect(byId.get('A')).toMatchObject({ status: 'Good service', health: 'good' });
  });

  it('signs the express and the shuttles as their bullets, leaves out alerts not yet in force or not worth one, and keeps the worst', () => {
    const later = new Date(FETCHED.getTime() + 3_600_000).toISOString();
    const status = toSubwayStatus(
      withAlerts([
        alert('Delays', ['6X', 'GS']),
        alert('Part Suspended', ['6']),
        alert('Delays', ['6']),
        alert('Planned - Suspended', ['L'], later),
        alert('Station Notice', ['G']),
        alert('Extra Service', ['7'])
      ]),
      FETCHED
    );
    const byId = new Map(status?.lines.map(item => [item.id, item]));

    expect(byId.get('6')).toMatchObject({ status: 'Part suspended', health: 'severe' });
    expect(byId.get('S')).toMatchObject({ status: 'Delays', health: 'disruption' });
    for (const quiet of ['L', 'G', '7']) expect(byId.get(quiet)).toMatchObject({ health: 'good' });
  });

  it('says the status in Norwegian on a Norwegian kiosk', () => {
    const status = toSubwayStatus(withAlerts([alert('Suspended', ['A'])]), FETCHED, 'nb');
    expect(status?.lines.find(item => item.id === 'A')).toMatchObject({ status: 'Innstilt', health: 'severe' });
  });

  it("is every line in good service with no alerts, and null without the subway's alerts", () => {
    expect(toSubwayStatus(withAlerts([]), FETCHED)?.lines.every(item => item.health === 'good')).toBe(true);
    expect(toSubwayStatus({ ...NEW_YORK, mta_network: null }, FETCHED)).toBeNull();
  });

  it('is there beside the Tube when the server sends both, for a kiosk with stops in both cities', () => {
    const both = { ...NOTICES, mta_network: NEW_YORK.mta_network };
    expect(toLineStatus(both, NOW)?.network).toBe('tube');
    expect(toSubwayStatus(both, NOW)?.network).toBe('subway');
  });
});

describe('groupLines and statusRowCount on the subway', () => {
  const item = (id: string, status = 'Good service', health: 'good' | 'disruption' | 'severe' = 'good') => ({
    id,
    name: id,
    status,
    health
  });

  it('shares a row between the lines with the same status, worst first, and gives the quiet ones a row per six', () => {
    const quiet = ['1', '2', '3', '4', '5', '6', '7', 'B', 'D', 'M', 'G', 'J', 'Z'].map(id => item(id));
    const lines = [
      item('A', 'Delays', 'disruption'),
      item('C', 'Delays', 'disruption'),
      item('F', 'Part suspended', 'severe'),
      ...quiet
    ];

    const groups = groupLines(lines, 'subway');

    expect(groups.map(group => [group.status, group.lines.map(each => each.id).join(',')])).toEqual([
      ['Part suspended', 'F'],
      ['Delays', 'A,C'],
      ['Good service', '1,2,3,4,5,6,7,B,D,M,G,J,Z']
    ]);
    expect(statusRowCount({ network: 'subway', lines })).toBe(5);
    expect(statusRowCount({ network: 'tube', lines })).toBe(groupLines(lines).length);
  });
});
