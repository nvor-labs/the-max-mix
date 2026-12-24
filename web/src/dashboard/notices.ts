// The Dashboard's notice board, from countdown-server: GET /api/devices/notices (countdown-api's getNotices), with the
// device secret. The server hands over what its providers stored for the device (TfL's line statuses and station
// disruptions at its stops and its road disruptions, the Met Office's and the Environment Agency's warnings for a UK
// postcode, GOV.UK's bank holidays, MET Norway's warnings for a Norwegian one, the MTA's subway alerts at its New York
// stations, the National Weather Service's alerts for a US ZIP code and, in any country, the household's bin
// collection days) as the providers had it, and the kiosk makes the notices from it here, as the e-paper renderer does
// when it draws: a headline and one short line each, with the provider's own text kept for a tap, so the times are said
// as of now and in the kiosk's clock format. Norway's public holidays, the US's federal ones and the clocks changing
// need no data: they are worked out here. Which of it is worth a notice, how much each matters, and the words
// (messages.ts), are the e-paper screens' too. A build that sets VITE_COUNTDOWN_CONFIG=mock gets made-up notices
// instead.
// What each provider's notices are made from lives beside this file: noticesUk.ts, noticesNorway.ts and noticesUs.ts for
// the regions' providers, noticesBins.ts for the bin collection days, noticesCalendar.ts for the holidays and the
// clocks changing, noticesShared.ts for what they share and noticesMock.ts for the made-up notices. This file puts the
// board together and reads it.

import type { DeviceNotices, NoticeShort } from 'countdown-api';
import { getNotices as getNoticesRoute } from '../../../vendor/countdown-api/src/countdown_api/client';
import type { Client } from '../../../vendor/countdown-api/src/countdown_api/client';
import { serverClient } from '../countdown/config';
import { debugLog } from '../utils/debugLog';
import { errorMessage } from '../utils/errorMessage';
import type { ClockFormat } from '../utils/clockFormat';
import type { Language } from '../i18n/language';
import { DEFAULT_LANGUAGE } from '../i18n/language';
import type { Notice } from './data';
import { binNotices } from './noticesBins';
import {
  clockChangeNotices,
  DEFAULT_HOLIDAY_DAYS_AHEAD,
  divisionOf,
  holidayNotices,
  norwegianHolidayNotices,
  usHolidayNotices
} from './noticesCalendar';
import { mockDeviceNotices } from './noticesMock';
import { metAlertsNotices } from './noticesNorway';
import { SEVERITY_ORDER } from './noticesShared';
import type { TflDisruptedPoint, TflLine, TflRoadDisruption } from './noticesUk';
import { floodNotices, lineNotices, roadNotices, stationNotices, weatherNotices } from './noticesUk';
import { mtaAlertNotices, nwsNotices } from './noticesUs';
import { parcelNotices } from './parcels';

export { binNotices } from './noticesBins';
export {
  clockChangeNotices,
  DEFAULT_HOLIDAY_DAYS_AHEAD,
  divisionOf,
  holidayNotices,
  nextClockChange,
  norwegianHolidayNotices,
  norwegianHolidays,
  usHolidayNotices,
  usHolidays
} from './noticesCalendar';
export { mockDeviceNotices } from './noticesMock';
export { metAlertsNotices } from './noticesNorway';
export { sayWhen } from './noticesShared';
export { floodNotices, lineNotices, roadNotices, stationNotices } from './noticesUk';
export { mtaAlertInForce, mtaAlertNotices, mtaAlertStatus, nwsNotices } from './noticesUs';

/** The device's notice sources, as countdown-server gives them; null when it isn't registered or can't be asked. */
export async function getDeviceNotices(client: Client | null = serverClient()): Promise<DeviceNotices | null> {
  if (!client) return null;
  try {
    const { data, response } = await getNoticesRoute(client);
    if (!data) debugLog('warn', 'dashboard', `Could not read the notices: ${response.status}`);
    return data ?? null;
  } catch (caught) {
    debugLog('warn', 'dashboard', `Could not read the notices: ${errorMessage(caught)}`);
    return null;
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// The board.

/**
 * The notice board's notices from what countdown-server gave, as of `now`, worst first, then as the e-paper screens
 * rank them: the lines (TfL's and the MTA's) and the stations before the weather, the floods and the roads, before the
 * clocks changing, the holidays and the bins, before the parcels. Only the parcels and the clocks changing while the board has no postcode (an older
 * countdown-server sends none). The next holiday shows from `holidayDaysAhead` days before it.
 */
export function boardNotices(
  device: DeviceNotices,
  now: Date,
  clockFormat: ClockFormat,
  language: Language = DEFAULT_LANGUAGE,
  holidayDaysAhead = DEFAULT_HOLIDAY_DAYS_AHEAD
): Notice[] {
  const parcels = parcelNotices(device.parcels?.parcels ?? [], now, language);
  const clocks = clockChangeNotices(now, clockFormat, undefined, language);
  if (!device.postcode) return byUrgency(device.parcels ? [...clocks, ...parcels] : []);
  const lines: TflLine[] = [];
  const shorts: NoticeShort[] = [];
  const seen = new Set<string>();
  const points: TflDisruptedPoint[] = [];
  const pointShorts: NoticeShort[] = [];
  for (const stop of device.tfl_stops) {
    // TfL's own answer, which the contract leaves open.
    const stopLines = (stop.lines?.lines ?? []) as unknown as TflLine[];
    // An older countdown-server, or a provider with no model, leaves the short forms out.
    shorts.push(...((stop.lines as { shorts?: NoticeShort[] } | null | undefined)?.shorts ?? []));
    for (const line of stopLines) {
      if (seen.has(line.id)) continue;
      seen.add(line.id);
      lines.push(line);
    }
    points.push(...((stop.stations?.disruptions ?? []) as unknown as TflDisruptedPoint[]));
    pointShorts.push(...(stop.stations?.shorts ?? []));
  }
  const roads = (device.tfl_roads?.disruptions ?? []) as unknown as TflRoadDisruption[];
  const norwegian = device.country === 'NO';
  const us = device.country === 'US';
  const events = device.bank_holidays?.divisions[divisionOf(device.postcode)]?.events ?? [];
  const notices = [
    ...lineNotices(lines, now, clockFormat, shorts, language),
    ...stationNotices(points, now, pointShorts, language),
    // An older countdown-server leaves the MTA's and the NWS's alerts out.
    ...mtaAlertNotices(device.mta_alerts?.alerts ?? [], now, language),
    ...weatherNotices(device.met_office?.items ?? [], now, clockFormat, language),
    // An older countdown-server leaves the floods and MetAlerts out.
    ...floodNotices(device.floods?.floods.items ?? [], language),
    ...roadNotices(roads, now, device.tfl_roads?.shorts ?? [], language),
    ...metAlertsNotices(
      (language === 'nb' ? device.metalerts?.no : device.metalerts?.en) ?? null,
      now,
      clockFormat,
      language
    ),
    ...(us ? nwsNotices(device.nws?.alerts ?? [], now, clockFormat, language) : []),
    ...clocks,
    ...(device.country === 'GB' ? holidayNotices(events, now, language, holidayDaysAhead) : []),
    ...(us ? usHolidayNotices(now, language, holidayDaysAhead) : []),
    ...(norwegian ? norwegianHolidayNotices(now, language, holidayDaysAhead) : []),
    // An older countdown-server leaves the bins out, or has them for a Norwegian board alone.
    ...binNotices(device.bins, now, language, device.country),
    ...parcels
  ];
  return byUrgency(notices);
}

/** `notices` worst first, keeping their order among equals. */
function byUrgency(notices: Notice[]): Notice[] {
  return notices
    .map((notice, index) => ({ notice, index }))
    .toSorted(
      (a, b) =>
        SEVERITY_ORDER.indexOf(a.notice.severity) - SEVERITY_ORDER.indexOf(b.notice.severity) || a.index - b.index
    )
    .map(({ notice }) => notice);
}

// ---------------------------------------------------------------------------------------------------------------------
// Reading them.

let lastAnswer: DeviceNotices | null = null;

/**
 * The notice board's notices as of `now`, from countdown-server's latest answer (the one before it while the server
 * can't be reached), or none before it has given one.
 */
export async function readNotices(
  now: Date,
  clockFormat: ClockFormat,
  client: Client | null = serverClient()
): Promise<Notice[]> {
  if (import.meta.env.VITE_COUNTDOWN_CONFIG === 'mock') return boardNotices(mockDeviceNotices(now), now, clockFormat);
  const answer = await getDeviceNotices(client);
  if (answer) lastAnswer = answer;
  return lastAnswer ? boardNotices(lastAnswer, now, clockFormat) : [];
}

/** Forgets the last answer (for tests). */
export function forgetNotices(): void {
  lastAnswer = null;
}
