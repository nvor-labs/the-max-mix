// A pw-dump reply for the tests: the local output (40), two AirPlay speakers (50, 60) and Soloist (70) playing to the
// local output, with a level meter (90) also listening to Soloist. Kitchen's volume is 40% (0.064 = 0.4 cubed); Lounge
// reports none.
import type { IncomingMessage, ServerResponse } from 'node:http';
import { Readable } from 'node:stream';
import { deflateSync } from 'node:zlib';
import { vi } from 'vitest';

const node = (id: number, name: string, mediaClass: string, props: Record<string, unknown> = {}, params?: unknown) => ({
  id,
  type: 'PipeWire:Interface:Node',
  info: { props: { 'node.name': name, 'media.class': mediaClass, ...props }, ...(params !== undefined && { params }) }
});

const port = (id: number, nodeId: number, direction: string, channel: string, isMonitor = false) => ({
  id,
  type: 'PipeWire:Interface:Port',
  info: { direction, props: { 'node.id': nodeId, 'audio.channel': channel, 'port.monitor': isMonitor } }
});

export const link = (id: number, outputPort: number, inputPort: number) => ({
  id,
  type: 'PipeWire:Interface:Link',
  info: { 'output-port-id': outputPort, 'input-port-id': inputPort }
});

/**
 * Chromium's output stream (the Podcasts tab playing an episode) at `id`, with its stereo ports at `id + 1` and `id + 2`.
 * Chromium is a PulseAudio client, so pipewire-pulse makes the stream and puts the program's names on the node itself.
 */
export const chromiumStream = (id: number) => [
  node(id, 'Chromium', 'Stream/Output/Audio', {
    'media.name': 'Playback',
    'application.name': 'Chromium',
    'application.process.binary': 'chromium',
    'client.api': 'pipewire-pulse'
  }),
  port(id + 1, id, 'output', 'FL'),
  port(id + 2, id, 'output', 'FR')
];

export function dump(extra: unknown[] = [], links?: unknown[]): string {
  return JSON.stringify([
    {
      id: 30,
      type: 'PipeWire:Interface:Metadata',
      props: { 'metadata.name': 'default' },
      metadata: [
        { subject: 0, key: 'default.audio.sink', type: 'Spa:String:JSON', value: { name: 'alsa_output.hdmi' } }
      ]
    },
    node(40, 'alsa_output.hdmi', 'Audio/Sink', { 'node.description': 'Built-in Audio' }),
    port(41, 40, 'input', 'FL'),
    port(42, 40, 'input', 'FR'),
    port(43, 40, 'output', 'FL', true),
    node(
      50,
      'raop_sink.Kitchen.local.7000',
      'Audio/Sink',
      { 'node.description': 'Kitchen', 'raop.hostname': 'Kitchen.local' },
      { Props: [{ volume: 1, mute: false, channelVolumes: [0.064, 0.064] }] }
    ),
    port(51, 50, 'input', 'FL'),
    port(52, 50, 'input', 'FR'),
    node(60, 'raop_sink.Lounge.local.7000', 'Audio/Sink', { 'node.description': 'Lounge' }),
    port(61, 60, 'input', 'FL'),
    port(62, 60, 'input', 'FR'),
    node(70, 'spotify', 'Stream/Output/Audio', {
      'application.name': 'Spotify',
      'application.process.binary': 'soloist'
    }),
    port(71, 70, 'output', 'FL'),
    port(72, 70, 'output', 'FR'),
    node(90, 'pavucontrol peak', 'Stream/Input/Audio'),
    port(91, 90, 'input', 'MONO'),
    { id: 99, type: 'PipeWire:Interface:Node', info: null },
    'junk',
    ...extra,
    ...(links ?? [link(80, 71, 41), link(81, 72, 42), link(82, 71, 91)])
  ]);
}

/** Keeps the service's log lines out of the test output. */
export function silence(...methods: ('info' | 'warn' | 'debug')[]): void {
  for (const method of methods) {
    vi.spyOn(console, method).mockImplementation(() => {
      // Silenced.
    });
  }
}

// eslint-disable-next-line sonarjs/no-hardcoded-ip -- the hotspot's own address: a request over the hotspot, unless a test says otherwise
const HOTSPOT_SIDE = '10.42.0.1';

/** A request and a response for a handler under test, without a socket: `localAddress` is where the request came in. */
export function exchange(
  method: string,
  url: string,
  options: { body?: unknown; localAddress?: string; origin?: string } = {}
) {
  const sentBody = typeof options.body === 'string' ? options.body : JSON.stringify(options.body);
  const body = options.body === undefined ? [] : [Buffer.from(sentBody)];
  const request = Object.assign(Readable.from(body), {
    method,
    url,
    headers: options.origin ? { origin: options.origin } : {},
    socket: { localAddress: options.localAddress ?? HOTSPOT_SIDE }
  }) as unknown as IncomingMessage;
  const sent: { status?: number; headers?: Record<string, string>; body?: string } = {};
  const response = {
    setHeader: vi.fn(),
    writeHead(status: number, headers?: Record<string, string>) {
      sent.status = status;
      if (headers) sent.headers = headers;
      return response;
    },
    end(text = '') {
      sent.body = text;
      return response;
    }
  };
  return { request, response: response as unknown as ServerResponse, sent };
}

/** A number as a cpio header has it. */
const octal = (value: number, digits: number) => value.toString(8).padStart(digits, '0');

/** One entry of a cpio archive in the old portable format (odc), as an iPhone sends a file over AirDrop. */
export function cpioEntry(name: string, data: Buffer = Buffer.alloc(0), mode = 0o10_0644): Buffer {
  const nameBytes = Buffer.from(`${name}\0`);
  // dev, ino, mode, uid, gid, nlink, rdev, mtime, and the sizes of the name and the data.
  const fields = [1, 2, mode, 501, 20, 1, 0].map(value => octal(value, 6)).join('');
  const header = `070707${fields}${octal(1_700_000_000, 11)}${octal(nameBytes.length, 6)}${octal(data.length, 11)}`;
  return Buffer.concat([Buffer.from(header), nameBytes, data]);
}

/** The archive of these entries, with its trailer, padded to a multiple of 512 bytes. */
export function cpioArchive(...entries: Buffer[]): Buffer {
  const archive = Buffer.concat([...entries, cpioEntry('TRAILER!!!', undefined, 0)]);
  return Buffer.concat([archive, Buffer.alloc((512 - (archive.length % 512)) % 512)]);
}

/** One DVZip block: `data` as it is, or packed with zlib. */
export function dvzipBlock(data: Buffer, isPacked: boolean): Buffer {
  const content = isPacked ? deflateSync(data) : data;
  const word = Buffer.alloc(4);
  word.writeUInt32BE(isPacked ? content.length : content.length + 0x80_00_00_00);
  return Buffer.concat([word, content]);
}

/** Bytes that begin as a PNG does. */
export const pngBytes = (size = 64): Buffer =>
  Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(size - 8, 7)]);

/** Bytes that begin as a JPEG does. */
export const jpegBytes = (size = 64): Buffer =>
  Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.alloc(size - 3, 7)]);

/** What an iPhone asks before it sends a screenshot, as Python's plistlib writes it. */
export const ASK_PLIST = Buffer.from(
  'YnBsaXN0MDDYAQIDBAUGBwgJCgsXGBkaG1hCdW5kbGVJRFhGaWxlSWNvblVGaWxlc1VJdGVtc18QElNlbmRlckNvbXB1dGVyTmFtZVhTZW5kZXJJRF8QD1NlbmRlck1vZGVsTmFtZV8QEFNlbmRlclJlY29yZERhdGFfEBBjb20uYXBwbGUuZmluZGVyTxAX/9j/AAAAAAAAAAAAAAAAAAAAAAAAAAChDNUNDg8QERITFBUWW0ZpbGVCb21QYXRoXxAPRmlsZUlzRGlyZWN0b3J5WEZpbGVOYW1lWEZpbGVTaXplWEZpbGVUeXBlXi4vSU1HXzgwODEuUE5HCFxJTUdfODA4MS5QTkcSAAZKuVpwdWJsaWMucG5noFVQaG9uZVwwMTIzNDU2Nzg5YWJWaVBob25lQwECAwAIABkAIgArADEANwBMAFUAZwB6AI0ApwCpALQAwADSANsA5ADtAPwA/QEKAQ8BGgEbASEBLgE1AAAAAAAAAgEAAAAAAAAAHAAAAAAAAAAAAAAAAAAAATk=',
  'base64'
);
