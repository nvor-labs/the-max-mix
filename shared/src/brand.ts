// The kiosk's name as people see it: the logo, the window title, Spotify Connect, Bluetooth, the setup hotspot, Sonos
// and the messages between kiosks. Its first boot picks it once (kioskNameFor) and keeps it on /data
// (server/src/kiosk-first-boot.ts): a kiosk given to a friend has a name of its own (FRIEND_NAMES), and every other
// kiosk is The Max Mix with what its host name ends in, so two kiosks on one Spotify account differ. The Pi reads the
// kept name (server/src/kiosk-name.ts), runs Soloist under it and hands it to the app it serves (web/src/brand.ts).
// The project's own identifiers (the-max-mix: package, host, service and repository names) are not the brand and stay.
// The Pi's server and the app both import this file, so it imports nothing.

/** What every kiosk's name is, or starts with, unless it has one of its own; as a title or in a sentence. */
export const BRAND_NAME = 'The Max Mix';

/**
 * The friends' kiosks, by the number their host name ends in: flashed in Raspberry Pi Imager as the-max-mix-101, a
 * kiosk is The Norbeats from its first boot on. A kiosk keeps the name it was given: renaming one here reaches it only
 * when it is flashed again.
 */
export const FRIEND_NAMES: Readonly<Record<number, string>> = {
  /** Norberto */
  101: 'The Norbeats',
  /** Eric and Dennis */
  102: 'Motha.Board',
  /** Jack */
  103: "Jack's Tracks",
  /** Lucas */
  104: 'Lucas Loops'
};

/**
 * The longest a kiosk's name may be: the logo stays on one line beside the tabs, and the setup hotspot's network name
 * (the name in capitals and " setup") stays within Wi-Fi's 32 bytes.
 */
export const MAX_BRAND_NAME = 24;

/** The name without control characters or extra spaces, cut to MAX_BRAND_NAME; empty when nothing is left. */
export function cleanBrandName(name: string): string {
  return name
    .replaceAll(/\p{Cc}/gu, '')
    .replaceAll(/\s+/gu, ' ')
    .trim()
    .slice(0, MAX_BRAND_NAME)
    .trim();
}

/** The name of the friend's kiosk with this host name (the-max-mix-101 and so on), or undefined for any other. */
export function friendName(hostname: string): string | undefined {
  const number = /^the-max-mix-(\d+)$/i.exec(hostname.trim())?.[1];
  return number === undefined ? undefined : FRIEND_NAMES[Number(number)];
}

/**
 * The name a kiosk is given when it has none kept: a friend's kiosk's (FRIEND_NAMES), else one from its host name:
 * the-max-mix-4 is The Max Mix 4, the-max-mix is The Max Mix, and any other host name is put in brackets after it.
 */
export function kioskNameFor(hostname: string): string {
  const friend = friendName(hostname);
  if (friend !== undefined) return friend;
  const host = cleanBrandName(hostname.toLowerCase());
  if (host === '' || host === 'the-max-mix') return BRAND_NAME;
  const suffix = /^the-max-mix-([\da-z-]+)$/.exec(host)?.[1];
  if (suffix !== undefined) return cleanBrandName(`${BRAND_NAME} ${suffix}`);
  // Brackets and all within MAX_BRAND_NAME.
  const room = MAX_BRAND_NAME - BRAND_NAME.length - ' ()'.length;
  return `${BRAND_NAME} (${host.slice(0, room).trim()})`;
}

/** The name in capitals, where it stands alone as a label (Bluetooth, the setup hotspot, the window title). */
export function brandLabel(name: string): string {
  return name.toUpperCase();
}
