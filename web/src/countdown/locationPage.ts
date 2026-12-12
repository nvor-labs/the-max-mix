// The settings site's page for moving a set-up kiosk somewhere new (locationPage): the kiosk's Set location shows it as
// a QR code, and it sends the owner's phone to the phone wizard's location step alone, which saves the postcode, the
// weather's town, the stops and the bike map's position together, as the setup does.

/** The settings site's page on `site` that sends the owner's phone to the wizard's location step for `deviceId`. */
export function locationPage(site: string, deviceId: string): string {
  return new URL(`/device/${encodeURIComponent(deviceId)}/location`, site).href;
}
