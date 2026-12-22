// cspell:ignore bavail statfs gencmd vcio
// How the Raspberry Pi itself is, for the health report (health-report.ts): countdown-api's KioskVitals. Each is read on
// its own, and is null when it can't be read, so one that fails never costs the rest.
//
// All of it is there for the kiosk user: the files are the kernel's and world-readable, and vcgencmd (raspi-utils, which
// rpi-eeprom in image/packages.txt depends on) asks the firmware through /dev/vcio_gencmd, which Pi OS gives to the
// video group.
import { statfs } from 'node:fs/promises';
import { readText } from './image-update-io.ts';
import { runCommand } from './run-command.ts';
import type { Run } from './run-command.ts';

const VCGENCMD = '/usr/bin/vcgencmd';
const VCGENCMD_TIMEOUT_MS = 5000;
/** The processor's temperature, in thousandths of a degree: the only thermal zone a Pi 4 or 5 has. */
const TEMPERATURE = '/sys/class/thermal/thermal_zone0/temp';
const UPTIME = '/proc/uptime';
const MEMORY = '/proc/meminfo';
const WIRELESS = '/proc/net/wireless';
/** The partition everything the kiosk keeps is on: the root is a read-only image, which is always full. */
const DATA = '/data';

/** The bits of `vcgencmd get_throttled` for now; 16 and 18 say the same of any time since the start. */
const UNDER_VOLTAGE = 0b1;
const THROTTLED = 0b100;

const MEGABYTE = 1_000_000;

/** The Pi as it is now, as KioskVitals has it. */
export interface Vitals {
  cpu_temp_c: number | null;
  throttled: boolean | null;
  under_voltage: boolean | null;
  uptime_s: number | null;
  disk_free_mb: number | null;
  memory_available_mb: number | null;
  wifi_rssi_dbm: number | null;
}

/** Where the vitals are read; tests pass fakes. */
export interface VitalsSources {
  /** A file's text, or null when it can't be read. */
  readText: (file: string) => Promise<string | null>;
  run: Run;
  /** The free blocks of the disk a folder is on, and their size in bytes. */
  disk: (folder: string) => Promise<{ bavail: number; bsize: number }>;
}

const PI: VitalsSources = { readText, run: runCommand, disk: statfs };

/** The number `pattern` finds in `text` (its first group), or null. */
function numberIn(text: string | null, pattern: RegExp): number | null {
  const found = text === null ? undefined : pattern.exec(text)?.[1];
  return found === undefined ? null : Number(found);
}

const megabytes = (bytes: number) => Math.floor(bytes / MEGABYTE);

async function diskFree(disk: VitalsSources['disk']): Promise<number | null> {
  try {
    const { bavail, bsize } = await disk(DATA);
    return megabytes(bavail * bsize);
  } catch {
    return null;
  }
}

/**
 * The Wi-Fi's signal in dBm from /proc/net/wireless ("wlan0: 0000   52.  -58.  -256 …": the status, the quality, the
 * level and the noise). An adapter that has joined nothing (the Pi is on a cable, or is a hotspot) has the level 0, and
 * one whose driver gives none -256.
 */
function wifiSignal(text: string | null): number | null {
  const levels = (text ?? '')
    .split('\n')
    .map(line => line.trim().split(/\s+/))
    .filter(fields => fields[0]?.endsWith(':'))
    .map(fields => Number(fields[3]));
  return levels.find(level => level < 0 && level > -128) ?? null;
}

/** The Pi's vitals now; it never rejects. */
export async function readVitals({ readText: read, run, disk }: VitalsSources = PI): Promise<Vitals> {
  const [temperature, throttled, uptime, memory, wireless, free] = await Promise.all([
    read(TEMPERATURE),
    run([VCGENCMD, 'get_throttled'], '', VCGENCMD_TIMEOUT_MS),
    read(UPTIME),
    read(MEMORY),
    read(WIRELESS),
    diskFree(disk)
  ]);
  const millidegrees = numberIn(temperature, /^(-?\d+)\s*$/);
  const bits = throttled.code === 0 ? numberIn(throttled.stdout, /^throttled=(0x[\da-f]+)\s*$/i) : null;
  const seconds = numberIn(uptime, /^(\d+)/);
  const available = numberIn(memory, /^MemAvailable:\s+(\d+) kB$/m);
  return {
    cpu_temp_c: millidegrees === null ? null : Math.round(millidegrees / 100) / 10,
    throttled: bits === null ? null : (bits & THROTTLED) !== 0,
    under_voltage: bits === null ? null : (bits & UNDER_VOLTAGE) !== 0,
    uptime_s: seconds,
    disk_free_mb: free,
    memory_available_mb: available === null ? null : megabytes(available * 1024),
    wifi_rssi_dbm: wifiSignal(wireless)
  };
}
