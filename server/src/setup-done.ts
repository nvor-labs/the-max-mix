// Which device finished the first-time setup on this Pi, kept by kiosk-server on /data (through /home/kiosk). The app
// keeps that the setup is done in localStorage too, but Done restarts the session a second later, and Chromium can be
// stopped before it has written its storage out: the browser that came back then opened the setup wizard again, for a
// moment, until the server said the setup was done. With this, the app knows at once, before it draws anything.
// The device ID, rather than a plain flag: a kiosk registered afresh (Set up again from Account in the debug console) or
// moved to another countdown-server is a new device there, with its own setup to go through.
import { mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { writeAtomic } from './atomic-file.ts';

const DEVICE_ID_PATTERN = /^[\w-]{1,64}$/;

/** A device ID as the app sends it, or null for anything else. */
export function parseDeviceId(value: unknown): string | null {
  return typeof value === 'string' && DEVICE_ID_PATTERN.test(value) ? value : null;
}

/** The device that finished its setup, kept in `file`. */
export function setupDoneFile(file: string): {
  read: () => Promise<string | null>;
  write: (deviceId: string) => Promise<void>;
} {
  return {
    read: async () => {
      try {
        return parseDeviceId((JSON.parse(await readFile(file, 'utf8')) as { deviceId?: unknown } | null)?.deviceId);
      } catch {
        return null;
      }
    },
    write: async deviceId => {
      await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
      await writeAtomic(file, `${JSON.stringify({ deviceId })}\n`, { mode: 0o600 });
    }
  };
}
