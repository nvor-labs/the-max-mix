// The Pi's machine ID, the same at every boot. The first boot keeps it on /data (kiosk-first-boot.ts), but systemd needs
// it before /data is mounted: /etc/machine-id is empty in the image, so it would make up another one each time, and mount
// that over the file, which leaves nothing for fstab's mount of the kept one to do. journald keeps each ID's journal in a
// folder of its own, and journalctl reads only the current one's, so every reboot would put the journal so far out of
// sight, the health report's errors and a rolled-back update's lines with it, and its SystemMaxUse out of force.
//
// So the kept ID goes on the kernel command line, which systemd takes it from. screen-setup.ts writes it into the booted
// slot's as the kiosk starts, for the next boot, and an update into the new slot's (kiosk-update.ts post-install). A
// factory reset wipes /data and not the command line, so the Pi has the same ID after it.
import { readFile } from 'node:fs/promises';
import { writeAtomic } from './atomic-file.ts';

/** Where the first boot keeps the ID (kiosk-first-boot.ts's DATA_PATHS). */
const KEPT = '/data/identity/machine-id';
const PARAMETER = 'systemd.machine_id=';

/** Whether systemd takes `id` as a machine ID: 32 hexadecimal digits, and not all 0. */
export function isMachineId(id: string): boolean {
  return /^(?!0+$)[0-9a-f]{32}$/.test(id);
}

/** The kernel command line `line` with `id` as the machine ID, in place of any other; the rest stays as it is. */
export function cmdlineWithMachineId(line: string, id: string): string {
  const words = line.split(/\s+/).filter(word => word !== '' && !word.startsWith(PARAMETER));
  return [...words, `${PARAMETER}${id}`].join(' ');
}

/**
 * Writes the kept machine ID into the kernel command line in `file`, for the next boot, and says whether that changed it.
 * Without a kept ID it stays as it is.
 */
export async function didWriteMachineId(file: string, kept = KEPT): Promise<boolean> {
  let id: string;
  try {
    id = (await readFile(kept, 'utf8')).trim();
  } catch {
    return false;
  }
  if (!isMachineId(id)) return false;
  const line = (await readFile(file, 'utf8')).trim();
  const next = cmdlineWithMachineId(line, id);
  if (next === line) return false;
  await writeAtomic(file, `${next}\n`, { mode: 0o644 });
  return true;
}
