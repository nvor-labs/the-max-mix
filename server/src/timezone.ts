// The Pi's time zone, for POST /clock/timezone: the app sends its config's (countdown-server's TouchscreenConfig.timezone,
// from the kiosk's place), and the clock, Chromium's and the system's, goes by it.
//
// timedatectl set-timezone can't set it here: it replaces /etc/localtime, and the root file system is read-only. So the
// image links /etc/localtime and /etc/timezone into a folder of their own on /data (image/persist.list), which starts
// as the image's (Europe/London), and this replaces the link and the name in it. The kiosk user owns the folder
// (tmpfiles.d/kiosk.conf). Chromium reads the zone when it starts, so a change restarts the session (kiosk.service).
import { readlink, rename, rm, stat, symlink } from 'node:fs/promises';
import path from 'node:path';
import { writeAtomic } from './atomic-file.ts';

/** tzdata's zones. */
const ZONEINFO = '/usr/share/zoneinfo';
/** Where /etc/localtime and /etc/timezone link to, bound from /data. */
const ZONE_FOLDER = '/etc/the-max-mix/zone';

// An IANA name is parts joined by slashes ("America/New_York", "Etc/GMT+5", "UTC"), each of these: so no "..", no
// leading slash.
const ZONE_PART = /^[A-Za-z0-9][\w+-]*$/;

/** The zone in the body of POST /clock/timezone, `{"timezone": "America/New_York"}`, or null when it is not a name. */
export function validTimezone(body: unknown): string | null {
  const zone = (body as { timezone?: unknown } | null)?.timezone;
  if (typeof zone !== 'string' || zone.length > 64 || !/^[A-Za-z]/.test(zone)) return null;
  return zone.split('/').every(part => ZONE_PART.test(part)) ? zone : null;
}

/** Whether tzdata has `zone`: a file of its own under `zoneinfo`, not one of its folders. */
export async function isKnownZone(zone: string, zoneinfo = ZONEINFO): Promise<boolean> {
  try {
    return (await stat(path.join(zoneinfo, zone))).isFile();
  } catch {
    return false;
  }
}

/** The zone the folder's link names, or null when it has none (or one outside tzdata). */
export async function currentZone(folder = ZONE_FOLDER, zoneinfo = ZONEINFO): Promise<string | null> {
  try {
    const target = await readlink(path.join(folder, 'localtime'));
    const relative = path.relative(zoneinfo, target);
    return relative && !relative.startsWith('..') && !path.isAbsolute(relative) ? relative : null;
  } catch {
    return null;
  }
}

/** Replaces `file` with a symlink to `target`, never leaving it missing. */
async function replaceLink(file: string, target: string): Promise<void> {
  const next = `${file}.new`;
  await rm(next, { force: true });
  await symlink(target, next);
  await rename(next, file);
}

export type TimezoneResult = 'unknown' | 'same' | 'changed';

/**
 * Sets the Pi's zone to `zone` when tzdata has it and it isn't the zone already: the link /etc/localtime goes by and
 * the name in /etc/timezone. Says which it was.
 */
export async function setTimezone(zone: string, folder = ZONE_FOLDER, zoneinfo = ZONEINFO): Promise<TimezoneResult> {
  if (!(await isKnownZone(zone, zoneinfo))) return 'unknown';
  if ((await currentZone(folder, zoneinfo)) === zone) return 'same';
  await replaceLink(path.join(folder, 'localtime'), path.join(zoneinfo, zone));
  await writeAtomic(path.join(folder, 'timezone'), `${zone}\n`, { mode: 0o644 });
  return 'changed';
}
