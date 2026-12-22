// cspell:ignore bavail gencmd nwid vcio
// @vitest-environment node
import { describe, expect, it } from 'vitest';
import type { Result } from './run-command.ts';
import { readVitals } from './vitals.ts';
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
