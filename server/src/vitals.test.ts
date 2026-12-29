// cspell:ignore bavail gencmd intr iowait irq nwid softirq vcio
// @vitest-environment node
import { describe, expect, it } from 'vitest';
import type { Result } from './run-command.ts';
import { cpuMeter, readUnderVoltage, readVitals } from './vitals.ts';
import type { VitalsSources } from './vitals.ts';

/** /proc/net/wireless as the Pi's kernel writes it: two lines of headings, then a line for each Wi-Fi adapter. */
const wireless = (...lines: string[]) =>
  [
    'Inter-| sta-|   Quality        |   Discarded packets               | Missed | WE',
    ' face | tus | link level noise |  nwid  crypt   frag  retry   misc | beacon | 22',
    ...lines,
    ''
  ].join('\n');

const JOINED = ' wlan0: 0000   52.  -58.  -256        0      0      0      0     23        0';

const FILES: Record<string, string> = {
  '/sys/class/thermal/thermal_zone0/temp': '61345\n',
  '/proc/uptime': '432010.57 1650123.11\n',
  '/proc/meminfo': 'MemTotal:        7999384 kB\nMemFree:          512000 kB\nMemAvailable:    5000000 kB\n',
  '/proc/net/wireless': wireless(JOINED)
};

const answer = (stdout: string, code = 0): Result => ({ code, stdout, stderr: '' });

/** A Pi whose files, `vcgencmd get_throttled` and disk are as given. */
function pi({
  files = {},
  throttled = answer('throttled=0x0\n'),
  disk = () => Promise.resolve({ bavail: 5_000_000, bsize: 4096 })
}: { files?: Record<string, string | null>; throttled?: Result; disk?: VitalsSources['disk'] } = {}) {
  const ran: string[][] = [];
  const asked: string[] = [];
  const sources: VitalsSources = {
    readText: file => Promise.resolve({ ...FILES, ...files }[file] ?? null),
    cpu: () => Promise.resolve(37.5),
    run: argv => {
      ran.push(argv);
      return Promise.resolve(throttled);
    },
    disk: folder => {
      asked.push(folder);
      return disk(folder);
    }
  };
  return { sources, ran, asked };
}

describe('readVitals', () => {
  it('reads each of them, in the units of the contract', async () => {
    const { sources, ran, asked } = pi();
    await expect(readVitals(sources)).resolves.toEqual({
      cpu_temp_c: 61.3,
      throttled: false,
      under_voltage: false,
      uptime_s: 432_010,
      cpu_percent: 37.5,
      // All of MemTotal's 7,999,384 kB.
      memory_total_mb: 8191,
      // 5,000,000 blocks of 4096 bytes, and 5,000,000 kB of 1024 bytes, in megabytes of 1,000,000 bytes.
      disk_free_mb: 20_480,
      memory_available_mb: 5120,
      wifi_rssi_dbm: -58
    });
    expect(ran).toEqual([['/usr/bin/vcgencmd', 'get_throttled']]);
    expect(asked).toEqual(['/data']);
  });

  it.each([
    ['0x1', { under_voltage: true, throttled: false }],
    ['0x4', { under_voltage: false, throttled: true }],
    ['0x50005', { under_voltage: true, throttled: true }],
    // Both have happened since the start, and neither does now.
    ['0x50000', { under_voltage: false, throttled: false }],
    // The frequency cap and the soft temperature limit are neither.
    ['0xa', { under_voltage: false, throttled: false }]
  ])('takes the bits for now from get_throttled’s %s', async (bits, expected) => {
    const { sources } = pi({ throttled: answer(`throttled=${bits}\n`) });
    await expect(readVitals(sources)).resolves.toMatchObject(expected);
  });

  it.each([
    ['no vcgencmd', answer('', 127)],
    ['a device it may not open', answer("Can't open device file: /dev/vcio_gencmd\n", 255)],
    ['an answer that is no number', answer('error=1 error_msg="Command not registered"\n')]
  ])('knows neither with %s', async (_, throttled) => {
    const { sources } = pi({ throttled });
    await expect(readVitals(sources)).resolves.toMatchObject({
      throttled: null,
      under_voltage: null,
      cpu_temp_c: 61.3
    });
  });

  it.each([
    [
      'on a cable, with the Wi-Fi joined to nothing',
      wireless(' wlan0: 0000    0     0     0        0      0      0      0      0        0')
    ],
    ['with no Wi-Fi adapter', wireless()],
    [
      'when the driver gives no level',
      wireless(' wlan0: 0000    0  -256  -256        0      0      0      0      0        0')
    ]
  ])('has no Wi-Fi signal %s', async (_, text) => {
    const { sources } = pi({ files: { '/proc/net/wireless': text } });
    await expect(readVitals(sources)).resolves.toMatchObject({ wifi_rssi_dbm: null });
  });

  it('keeps the rest when one cannot be read, or says something else', async () => {
    const nothing = pi({
      files: Object.fromEntries(Object.keys(FILES).map(file => [file, null])),
      throttled: answer('', 127),
      disk: () => Promise.reject(new Error('ENOENT: /data'))
    });
    const none = {
      cpu_temp_c: null,
      // The fake meter's, which reads no file of these.
      cpu_percent: 37.5,
      memory_total_mb: null,
      throttled: null,
      under_voltage: null,
      uptime_s: null,
      disk_free_mb: null,
      memory_available_mb: null,
      wifi_rssi_dbm: null
    };
    await expect(readVitals(nothing.sources)).resolves.toEqual(none);
    const odd = pi({
      files: Object.fromEntries(Object.keys(FILES).map(file => [file, '\n'])),
      disk: () => Promise.reject(new Error('ENOENT: /data'))
    });
    await expect(readVitals(odd.sources)).resolves.toEqual({ ...none, throttled: false, under_voltage: false });
    const { sources } = pi({ files: { '/sys/class/thermal/thermal_zone0/temp': null } });
    await expect(readVitals(sources)).resolves.toMatchObject({ cpu_temp_c: null, uptime_s: 432_010 });
  });
});

/** /proc/stat's first line: user, nice, system, idle, iowait, irq, softirq, steal, guest and guest_nice. */
const stat = (...ticks: number[]) => `cpu  ${ticks.join(' ')}\ncpu0 1 2 3 4 5 6 7 8 9 10\n`;

/** A meter whose /proc/stat and clock are as set. */
function meter() {
  const at = { text: stat(100, 0, 100, 700, 100, 0, 0, 0, 0, 0) as string | null, ms: 1_000_000 };
  const asked: string[] = [];
  const cpu = cpuMeter(
    file => {
      asked.push(file);
      return Promise.resolve(at.text);
    },
    () => at.ms
  );
  return { at, asked, cpu };
}

describe('cpuMeter', () => {
  it('is the mean since the start at first, then since the sample before, with iowait as idle', async () => {
    const { at, asked, cpu } = meter();
    await expect(cpu()).resolves.toBe(20);
    expect(asked).toEqual(['/proc/stat']);
    // 1,000 ticks on: 300 idle and 75 waiting. Guest time is in user's already, so it counts once.
    at.text = stat(600, 0, 225, 1000, 175, 0, 0, 0, 500, 0);
    at.ms += 10_000;
    await expect(cpu()).resolves.toBe(62.5);
  });

  it('repeats the last value for a read within 10 s, and keeps the sample it goes from', async () => {
    const { at, cpu } = meter();
    await cpu();
    at.text = stat(1100, 0, 100, 700, 100, 0, 0, 0, 0, 0);
    at.ms += 9999;
    await expect(cpu()).resolves.toBe(20);
    at.ms += 1;
    await expect(cpu()).resolves.toBe(100);
  });

  it('is null when the file cannot be read or says something else, and goes on from the last sample', async () => {
    const { at, cpu } = meter();
    await cpu();
    at.ms += 10_000;
    at.text = null;
    await expect(cpu()).resolves.toBeNull();
    at.text = 'intr 1 2 3\n';
    await expect(cpu()).resolves.toBeNull();
    at.text = stat(600, 0, 100, 1200, 100, 0, 0, 0, 0, 0);
    await expect(cpu()).resolves.toBe(50);
  });

  it('stays from 0 to 100 when iowait goes back, and is null when no tick has passed', async () => {
    const { at, cpu } = meter();
    await cpu();
    at.ms += 10_000;
    at.text = stat(200, 0, 100, 700, 50, 0, 0, 0, 0, 0);
    await expect(cpu()).resolves.toBe(100);
    at.ms += 10_000;
    await expect(cpu()).resolves.toBeNull();
  });
});

/** What readUnderVoltage makes of `vcgencmd get_throttled` answering as given. */
const underVoltage = (throttled: Result) => readUnderVoltage(pi({ throttled }).sources.run);

describe('readUnderVoltage', () => {
  it('reads the bit for now alone, and is null when vcgencmd cannot say', async () => {
    await expect(underVoltage(answer('throttled=0x50001\n'))).resolves.toBe(true);
    await expect(underVoltage(answer('throttled=0x50000\n'))).resolves.toBe(false);
    await expect(underVoltage(answer('', 127))).resolves.toBeNull();
  });
});
