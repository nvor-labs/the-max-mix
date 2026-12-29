// cspell:ignore bavail statfs gencmd iowait irq softirq vcio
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
import { monotonicNow } from './watchdog.ts';

const VCGENCMD = '/usr/bin/vcgencmd';
const VCGENCMD_TIMEOUT_MS = 5000;
/** The processor's temperature, in thousandths of a degree: the only thermal zone a Pi 4 or 5 has. */
const TEMPERATURE = '/sys/class/thermal/thermal_zone0/temp';
const UPTIME = '/proc/uptime';
/** The processor's ticks since the start, by what it did with them. */
const STAT = '/proc/stat';
/** A read sooner after the last sample than this repeats its value: too little has passed to say anything new. */
const CPU_SAMPLE_MS = 10_000;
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
  cpu_percent: number | null;
  throttled: boolean | null;
  under_voltage: boolean | null;
  uptime_s: number | null;
  disk_free_mb: number | null;
  memory_available_mb: number | null;
  memory_total_mb: number | null;
  wifi_rssi_dbm: number | null;
}

/** Where the vitals are read; tests pass fakes. */
export interface VitalsSources {
  /** A file's text, or null when it can't be read. */
  readText: (file: string) => Promise<string | null>;
  run: Run;
  /** How busy the processor has been since the last sample (cpuMeter). */
  cpu: () => Promise<number | null>;
  /** The free blocks of the disk a folder is on, and their size in bytes. */
  disk: (folder: string) => Promise<{ bavail: number; bsize: number }>;
}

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

/** The ticks idle (waiting for the disk among them) and in all, from /proc/stat's first line. */
function ticks(text: string | null): { idle: number; total: number } | null {
  // user, nice, system, idle, iowait, irq, softirq and steal. Guest time, which follows, is in user's and nice's.
  const fields = /^cpu +(\d[\d ]*)$/m
    .exec(text ?? '')?.[1]
    ?.trim()
    .split(/ +/)
    .slice(0, 8)
    .map(Number);
  const idle = fields?.[3];
  const iowait = fields?.[4];
  return fields === undefined || idle === undefined || iowait === undefined
    ? null
    : { idle: idle + iowait, total: fields.reduce((sum, field) => sum + field, 0) };
}

/**
 * How busy the processor has been, 0 to 100, between one sample of /proc/stat and the next; the first is the mean since
 * the start. It keeps the sample, so there is one of these for as long as the service runs.
 */
export function cpuMeter(read: VitalsSources['readText'], now: () => number): VitalsSources['cpu'] {
  let last = { idle: 0, total: 0 };
  let sampled: { at: number; percent: number } | null = null;
  return async () => {
    if (sampled && now() - sampled.at < CPU_SAMPLE_MS) return sampled.percent;
    const next = ticks(await read(STAT));
    if (!next || next.total <= last.total) return null;
    const busy = 1 - (next.idle - last.idle) / (next.total - last.total);
    // iowait can go back, which would take it past the ends.
    const percent = Math.round(Math.min(1, Math.max(0, busy)) * 1000) / 10;
    last = next;
    sampled = { at: now(), percent };
    return percent;
  };
}

const PI: VitalsSources = { readText, run: runCommand, cpu: cpuMeter(readText, monotonicNow), disk: statfs };

/** The bits of `vcgencmd get_throttled`, or null when it can't say. */
async function throttledBits(run: Run): Promise<number | null> {
  const { code, stdout } = await run([VCGENCMD, 'get_throttled'], '', VCGENCMD_TIMEOUT_MS);
  return code === 0 ? numberIn(stdout, /^throttled=(0x[\da-f]+)\s*$/i) : null;
}

const has = (bits: number | null, bit: number) => (bits === null ? null : (bits & bit) !== 0);

/** Whether the power supply gives too little now, alone, for what is reported at once; it never rejects. */
export async function readUnderVoltage(run: Run = runCommand): Promise<boolean | null> {
  return has(await throttledBits(run), UNDER_VOLTAGE);
}

/** The Pi's vitals now; it never rejects. */
export async function readVitals({ readText: read, run, cpu, disk }: VitalsSources = PI): Promise<Vitals> {
  const [temperature, bits, percent, uptime, memory, wireless, free] = await Promise.all([
    read(TEMPERATURE),
    throttledBits(run),
    cpu(),
    read(UPTIME),
    read(MEMORY),
    read(WIRELESS),
    diskFree(disk)
  ]);
  const millidegrees = numberIn(temperature, /^(-?\d+)\s*$/);
  const seconds = numberIn(uptime, /^(\d+)/);
  const available = numberIn(memory, /^MemAvailable:\s+(\d+) kB$/m);
  const total = numberIn(memory, /^MemTotal:\s+(\d+) kB$/m);
  return {
    cpu_temp_c: millidegrees === null ? null : Math.round(millidegrees / 100) / 10,
    cpu_percent: percent,
    throttled: has(bits, THROTTLED),
    under_voltage: has(bits, UNDER_VOLTAGE),
    uptime_s: seconds,
    disk_free_mb: free,
    memory_available_mb: available === null ? null : megabytes(available * 1024),
    memory_total_mb: total === null ? null : megabytes(total * 1024),
    wifi_rssi_dbm: wifiSignal(wireless)
  };
}
