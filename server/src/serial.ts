// Which Pi this is, for countdown-server: its serial number, which flashing or resetting it leaves as it was. A Pi set
// up again registers with a new secret, so as a new device, and this is how the server knows it is the same one.
import { readFile } from 'node:fs/promises';

/** The Pi's serial number, from the firmware's device tree (16 hex digits, ending in a NUL). */
export const SERIAL_NUMBER = '/proc/device-tree/serial-number';

/** The serial number as countdown-api's PiSerial has it, or null when it can't be read (not a Pi). */
export async function readSerial(file = SERIAL_NUMBER): Promise<string | null> {
  try {
    const serial = (await readFile(file, 'utf8')).replaceAll('\0', '').trim().toLowerCase();
    return /^[0-9a-f]{16}$/.test(serial) ? serial : null;
  } catch {
    return null;
  }
}
