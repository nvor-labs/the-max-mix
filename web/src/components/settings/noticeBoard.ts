import type { NoticeBoard, TouchscreenConfig } from 'countdown-api';

// The US's own time zones (a US kiosk's, set from its ZIP code); the rest of the Americas has postcodes of its own.
const US_CITY_ZONES =
  'New_York Detroit Chicago Menominee Denver Boise Phoenix Los_Angeles Anchorage Juneau Sitka Metlakatla Yakutat Nome Adak';
const US_TIME_ZONES = new Set([...US_CITY_ZONES.split(' ').map(city => `America/${city}`), 'Pacific/Honolulu']);
// And those of states with several, such as America/Indiana/Indianapolis.
const US_STATE_ZONES = ['America/Indiana/', 'America/Kentucky/', 'America/North_Dakota/'];

const isUsTimeZone = (zone: string) =>
  US_TIME_ZONES.has(zone) || US_STATE_ZONES.some(prefix => zone.startsWith(prefix));

/**
 * What the kiosk calls a postcode: a ZIP code in the US, which the notice board's country says, or, with no notice
 * board, the kiosk's time zone (the server sets it from the ZIP code or postcode it was given).
 */
export function postcodeLabel(
  config: Pick<TouchscreenConfig, 'notice_board' | 'timezone'>
): 'general.postcode' | 'general.zip_code' {
  const isInUs = config.notice_board.country
    ? config.notice_board.country === 'US'
    : isUsTimeZone(config.timezone ?? '');
  return isInUs ? 'general.zip_code' : 'general.postcode';
}

/** The notice board's postcode and its country, or null when it is off. Its country shows as a flag beside it. */
export function noticeBoardPlace(
  board: NoticeBoard
): { postcode: string; country: NonNullable<NoticeBoard['country']> } | null {
  return board.postcode && board.country ? { postcode: board.postcode, country: board.country } : null;
}
// cspell:ignore Metlakatla Yakutat Adak
