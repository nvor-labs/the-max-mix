// cspell:ignore Avvik Innstilt Newkirk
// The notice board in New York: the US's federal holidays, the National Weather Service's alerts and the MTA's subway
// alerts. Its household's bin collection days are with every country's, in notices.test.ts.
import type { DeviceNotices, MtaAlert, NwsAlert } from 'countdown-api';
import { afterEach, describe, expect, it, vi } from 'vitest';
import panels from '../../../vendor/countdown-api/src/countdown_api/fixtures/device_panels.json';
import newYorkExample from '../../../vendor/countdown-api/src/countdown_api/fixtures/device_notices_new_york.json';
import mtaExample from '../../../vendor/countdown-api/src/countdown_api/fixtures/mta_alerts.json';
import { setCountry } from '../i18n/language';
import { boardNotices, mtaAlertNotices, nwsNotices, usHolidayNotices, usHolidays } from './notices';

const days = (year: number) =>
  usHolidays(year).map(({ day, observed, holiday }) => {
    const date = (time: Date) => `${String(time.getMonth() + 1)}/${String(time.getDate())}`;
    return day.getTime() === observed.getTime()
      ? `${date(day)} ${holiday}`
      : `${date(day)} ${holiday} (${date(observed)})`;
  });

describe("the US's federal holidays", () => {
  afterEach(() => setCountry(null));

  it('works out each from its date or its weekday of the month, with the weekday it is observed on', () => {
    expect(days(2026)).toEqual([
      '1/1 new_year',
      '1/19 mlk_day',
      '2/16 presidents_day',
      '5/25 memorial_day',
      '6/19 juneteenth',
      '7/4 independence_day (7/3)',
      '9/7 labor_day',
      '10/12 columbus_day',
      '11/11 veterans_day',
      '11/26 thanksgiving',
      '12/25 christmas_day'
    ]);
    // A Sunday's is observed on the Monday after, a Saturday's on the Friday before: New Year's Day 2028 in 2027.
    expect(days(2027)).toContain('7/4 independence_day (7/5)');
    expect(days(2027)).toContain('12/25 christmas_day (12/24)');
    expect(days(2028)[0]).toBe('1/1 new_year (12/31)');
    expect(usHolidays(2028)[0]?.observed.getFullYear()).toBe(2027);
    // The last Monday of a May with five, and the fourth Thursday of a November that starts on one.
    expect(days(2027)).toContain('5/31 memorial_day');
    expect(days(2029)).toContain('11/22 thanksgiving');
  });

  it('mentions the next one in the week before it, and the day off when that is another', () => {
    const said = (now: Date, language: 'en' | 'nb' = 'en', daysAhead: 2 | 4 | 7 | 14 = 7) =>
      usHolidayNotices(now, language, daysAhead).map(notice => [notice.title, notice.summary, notice.detail]);
    expect(said(new Date(2026, 10, 20, 12))).toEqual([
      ['Upcoming public holiday', 'Thu 26 Nov – Thanksgiving Day', 'Thanksgiving Day']
    ]);
    expect(said(new Date(2026, 10, 26, 8))[0]?.[1]).toBe('Today – Thanksgiving Day');
    expect(said(new Date(2026, 5, 30, 12))).toEqual([
      ['Upcoming public holiday', 'Sat 4 Jul – Independence Day', 'Independence Day, observed Fri 3 Jul']
    ]);
    expect(said(new Date(2027, 11, 20, 12))[0]?.slice(1)).toEqual([
      'Sat 25 Dec – Christmas Day',
      'Christmas Day, observed Fri 24 Dec'
    ]);
    // The day off counts too: on it, the holiday itself is still to come.
    expect(said(new Date(2027, 11, 31, 12), 'en', 2)[0]?.[2]).toBe("New Year's Day, observed Today");
    expect(said(new Date(2027, 11, 27, 12))[0]?.slice(1)).toEqual([
      "Sat 1 Jan – New Year's Day",
      "New Year's Day, observed Fri 31 Dec"
    ]);
    expect(said(new Date(2026, 10, 20, 12), 'nb')[0]?.[1]).toBe('tor. 26. nov. – Thanksgiving');
    expect(said(new Date(2026, 10, 11, 12), 'en', 2)).toEqual([
      ['Upcoming public holiday', 'Today – Veterans Day', 'Veterans Day']
    ]);
    expect(said(new Date(2026, 10, 12, 12))).toEqual([]);
  });

  it('writes the dates the US way once the kiosk is in the US', () => {
    setCountry('US');
    expect(usHolidayNotices(new Date(2026, 10, 20, 12))[0]?.summary).toBe('Thu Nov 26 – Thanksgiving Day');
  });
});

// countdown-api's example for a Manhattan touchscreen (10036, Times Sq-42 St): the NWS's alerts for 10036 and the
// MTA's two about its station or its lines, as of 1 December 2026, 17:00 UTC, and its household's bin collection
// days, the next of them on 2 December.
const newYork = newYorkExample.notices as unknown as DeviceNotices;
const NWS_ALERTS: NwsAlert[] = newYork.nws?.alerts ?? [];
// The whole subway's alerts, which the server narrows per device: here, to see which the kiosk finds worth a notice.
const MTA_ALERTS = mtaExample.value.alerts as MtaAlert[];
const NOW = new Date('2026-12-01T17:00:00Z');
// countdown-api's example for Kennington, for its bank holidays.
const uk = panels.notices as unknown as DeviceNotices;

describe("the National Weather Service's alerts", () => {
  it('says each that is still to end, how bad and when, with its own words kept for a tap', () => {
    const notices = nwsNotices(NWS_ALERTS, NOW, '24h');
    expect(notices.map(notice => [notice.kind, notice.severity, notice.title])).toEqual([
      ['weather', 'minor', 'Weather warning'],
      ['weather', 'info', 'Weather warning']
    ]);
    expect(notices[0]?.id).toBe(`nws:${NWS_ALERTS[0]?.id ?? ''}`);
    expect(notices[0]?.summary).toMatch(/^Winter Storm Warning \S+ \d\d:00–\d\d:00$/);
    // The NWS's paragraphs kept, each on its own line, "* WHAT..." said as "What:".
    expect(notices[0]?.detail).toMatch(
      /^Winter Storm Warning issued [^\n]*\nWhat: Heavy snow .*\nWhere: New York City\..*\nIf you must travel/s
    );
    // An alert with no instruction says its headline and description.
    expect(notices[1]?.detail).not.toContain('null');
  });

  it('leaves out one that has ended, and says one with no end or headline as its event', () => {
    const [storm] = NWS_ALERTS;
    if (!storm) throw new Error('the example has alerts');
    expect(nwsNotices(NWS_ALERTS, new Date('2026-12-03T12:00:00Z'), '24h')).toEqual([]);
    const statement = {
      ...storm,
      event: 'Special Weather Statement',
      severity: 'Extreme' as const,
      headline: null,
      description: null,
      instruction: null,
      onset: null,
      ends: null,
      expires: null
    };
    expect(nwsNotices([statement], NOW, '24h')).toEqual([
      expect.objectContaining({
        severity: 'severe',
        summary: 'Special Weather Statement',
        detail: 'Special Weather Statement'
      })
    ]);
    expect(nwsNotices([], NOW, '24h')).toEqual([]);
  });
});

describe("the MTA's subway alerts", () => {
  it('says those worth a notice that are in force, by their lines, as TfL line statuses are said', () => {
    expect(
      mtaAlertNotices(MTA_ALERTS, NOW).map(notice => [
        notice.id,
        notice.kind,
        notice.severity,
        notice.title,
        notice.summary
      ])
    ).toEqual([
      [
        'mta:lmm:alert:449781',
        'delays',
        'minor',
        '1, 2, 3: Delays',
        'Uptown 1, 2 and 3 trains are running with delays while we address a signal problem at 96 St.'
      ],
      // The station notice isn't worth one, and the A and C's planned work is later in the week.
      [
        'mta:lmm:planned_work:23902',
        'closure',
        'planned',
        'N, Q, R, W: Part closed',
        'No N, Q, R or W trains between Canal St and DeKalb Av.'
      ]
    ]);
    const skipping = mtaAlertNotices(MTA_ALERTS, new Date('2026-12-05T05:00:00Z'));
    expect(skipping.map(notice => [notice.title, notice.detail])).toContainEqual([
      'A, C: Stops Skipped',
      'For service to this station, take the A or C to W 4 St-Wash Sq and transfer to a downtown train.'
    ]);
  });

  it('writes GTFS route ids as the bullets do, and an alert with no lines by its status', () => {
    const [delays] = MTA_ALERTS;
    if (!delays) throw new Error('the example has alerts');
    const shuttle = { ...delays, id: 'shuttle', route_ids: ['GS', '6X', '6'], alert_type: 'Suspended' };
    const station = { ...delays, id: 'station', route_ids: [], alert_type: 'Some Delays', header_text: '' };
    expect(mtaAlertNotices([shuttle, station], NOW).map(notice => [notice.title, notice.summary])).toEqual([
      ['S, 6: Suspended', delays.header_text],
      ['Some Delays', 'Some Delays']
    ]);
    expect(mtaAlertNotices([shuttle, station], NOW, 'nb').map(notice => notice.title)).toEqual([
      'S, 6: Innstilt',
      'Avvik'
    ]);
    expect(mtaAlertNotices([], NOW)).toEqual([]);
  });

  it("keeps the MTA's lines in brackets for their bullets, its paragraphs, and not the space before a full stop", () => {
    const [delays] = MTA_ALERTS;
    if (!delays) throw new Error('the example has alerts');
    const local = {
      ...delays,
      route_ids: ['B', 'D'],
      header_text: 'Some downtown [B][D] trains are running local to W 4 St-Wash Sq . Listen for announcements.',
      description_text:
        'Take the [Q] to Newkirk Plaza , Church Av [accessibility icon] .\n\nTransfer at 34 St-Herald Sq .'
    };
    expect(mtaAlertNotices([local], NOW)).toEqual([
      expect.objectContaining({
        title: 'B, D: Delays',
        summary: 'Some downtown [B][D] trains are running local to W 4 St-Wash Sq.',
        detail: 'Take the [Q] to Newkirk Plaza, Church Av [accessibility icon].\nTransfer at 34 St-Herald Sq.',
        network: 'mta'
      })
    ]);
  });
});

describe('the notice board in New York', () => {
  it("has the MTA's and the NWS's alerts, the bins and, the week before it, the next federal holiday", () => {
    // The kiosk is in New York, where it is Tuesday: a US board's bins go by the kiosk's own calendar.
    const kiosk = { ...new Intl.DateTimeFormat().resolvedOptions(), timeZone: 'America/New_York' };
    vi.spyOn(Intl.DateTimeFormat.prototype, 'resolvedOptions').mockReturnValue(kiosk);
    expect(boardNotices(newYork, NOW, '24h').map(notice => notice.title)).toEqual([
      '1, 2, 3: Delays',
      'Weather warning',
      'Weather warning',
      'Bin collection tomorrow'
    ]);
    const thanksgiving = new Date(2026, 10, 25, 12);
    const quiet = { ...newYork, nws: null, mta_alerts: null };
    expect(boardNotices(quiet, thanksgiving, '24h').map(notice => notice.summary)).toEqual([
      'Tomorrow – Thanksgiving Day'
    ]);
  });

  it("has no NWS alerts or federal holiday for a postcode elsewhere, nor the UK's bank holidays in the US", () => {
    const thanksgiving = new Date(2026, 10, 25, 12);
    const london = { ...newYork, postcode: 'SE17 3LL', country: 'GB' as const };
    expect(boardNotices(london, thanksgiving, '24h').map(notice => notice.title)).toEqual([]);
    const withBankHolidays = { ...newYork, nws: null, mta_alerts: null, bank_holidays: uk.bank_holidays };
    expect(boardNotices(withBankHolidays, thanksgiving, '24h').map(notice => notice.title)).toEqual([
      'Upcoming public holiday'
    ]);
  });
});
