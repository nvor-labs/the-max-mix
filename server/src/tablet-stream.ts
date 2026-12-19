// The tablet's sound for Sonos rooms. While Sonos rooms play along with the tablet, Spotify still plays on the tablet
// (Soloist), as a podcast does (Chromium), and the Pi routes their streams to TABLET_SINK as well, a sink of its own
// PipeWire config (50-kiosk-raop.conf). This serves what that sink plays as one endless FLAC stream (flac.ts) on the
// home network, at STREAM_PATH on SONOS_STREAM_PORT, for the room that leads the Sonos group; Sonos keeps the group's
// other rooms in time with it. One pw-record reads the sink while any speaker listens. When nothing plays (the tablet
// paused), silence is sent in real time, so the speaker keeps the stream open and plays again as soon as the tablet
// does. It listens on the Pi's Wi-Fi or cable address alone, not on Tailscale or any other tunnel, and serves at most
// MAX_LISTENERS speakers; one that stops taking the audio is dropped, so its unread frames don't pile up in memory.
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import { networkInterfaces } from 'node:os';
import type { NetworkInterfaceInfo } from 'node:os';
import { lanAddress } from './address.ts';
import { BLOCK, CHANNELS, FRAME_BYTES, flacFrame, flacHeader, RATE } from './flac.ts';

/** The sink the tablet's sound goes to for Sonos (node.name in 50-kiosk-raop.conf). */
const TABLET_SINK = 'kiosk_sonos';
export const STREAM_PATH = '/tablet.flac';
/** The port when SONOS_STREAM_PORT is not set (kiosk-server.service sets it). */
export const DEFAULT_STREAM_PORT = 6330;
const PW_RECORD = '/usr/bin/pw-record';
/** How long one frame of audio lasts. */
const FRAME_MS = (BLOCK / RATE) * 1000;
/** How many speakers may listen at once; only a group's leading room fetches the stream, so a few groups at most. */
export const MAX_LISTENERS = 4;
/** How long a speaker may leave the audio unread before it is dropped. */
const SLOW_MS = 5000;
/** How long after pw-record went away a new one starts, and the longest that wait grows to while each exits at once. */
const RESTART_MS = FRAME_MS * 10;
const MAX_RESTART_MS = 30_000;
/** A pw-record that ends sooner than this without reading any sound exited at once. */
const QUICK_EXIT_MS = 1000;
/** How often the stream looks at the Pi's address, to listen on the new one when it changed. */
const ADDRESS_CHECK_MS = 5000;

/** The stream's address for a speaker: the Pi's address on the home network, the port, the path. */
export const tabletStreamUrl = (address: string, port: number): string => `http://${address}:${port}${STREAM_PATH}`;

/** A running pw-record, as far as the stream needs one; tests pass a fake. */
export interface Recorder {
  stdout: { on: (event: 'data', listener: (chunk: Buffer) => void) => unknown };
  on: (event: 'close' | 'error', listener: () => void) => unknown;
  kill: () => unknown;
}

type StartRecorder = () => Recorder;

function recorderEnvironment(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { LC_ALL: 'C' };
  const runtime = process.env['XDG_RUNTIME_DIR'];
  if (runtime) env['XDG_RUNTIME_DIR'] = runtime;
  return env;
}

/** pw-record on what TABLET_SINK plays, as raw 16-bit stereo at 44.1 kHz on its stdout. */
const startRecorder: StartRecorder = () =>
  spawn(
    PW_RECORD,
    [
      '--target',
      TABLET_SINK,
      '-P',
      '{ stream.capture.sink=true }',
      '--rate',
      String(RATE),
      '--channels',
      String(CHANNELS),
      '--format',
      's16',
      '--latency',
      '20ms',
      '-'
    ],
    { env: recorderEnvironment(), stdio: ['ignore', 'pipe', 'ignore'] }
  );

interface Listener {
  response: ServerResponse;
  frame: number;
  /** Since when the speaker has left what was sent unread (writableNeedDrain); null while it keeps up. */
  behindSince: number | null;
}

/** The tablet's stream for every speaker that listens; `start`, `now` and `tick` are injectable for tests. */
export class TabletStream {
  private readonly start: StartRecorder;
  private readonly now: () => number;
  private readonly listeners = new Set<Listener>();
  private recorder: Recorder | null = null;
  private pending = Buffer.alloc(0);
  private heard = false;
  private timer: ReturnType<typeof setInterval> | null = null;
  private restart: ReturnType<typeof setTimeout> | null = null;
  /** How many pw-records in a row exited at once. */
  private quickExits = 0;

  constructor(start: StartRecorder = startRecorder, now: () => number = () => performance.now()) {
    this.start = start;
    this.now = now;
  }

  /** Sends one frame of audio to every listener, and drops one that left the audio unread for SLOW_MS. */
  private send(pcm: Buffer): void {
    const now = this.now();
    for (const listener of this.listeners) {
      const { response } = listener;
      if (response.destroyed || response.writableEnded) {
        this.listeners.delete(listener);
        continue;
      }
      if (response.writableNeedDrain) {
        listener.behindSince ??= now;
        if (now - listener.behindSince >= SLOW_MS) {
          console.info(`tablet stream: a speaker took no audio for ${SLOW_MS / 1000} seconds, dropped`);
          this.listeners.delete(listener);
          response.destroy();
          continue;
        }
      } else listener.behindSince = null;
      response.write(flacFrame(pcm, listener.frame));
      listener.frame += 1;
    }
    if (this.listeners.size === 0) this.stop();
  }

  /** Starts pw-record and the silence clock, unless they run or no speaker listens. */
  private run(): void {
    this.restart = null;
    if (this.recorder || this.listeners.size === 0) return;
    const recorder = this.start();
    this.recorder = recorder;
    const started = this.now();
    let hasRead = false;
    recorder.stdout.on('data', chunk => {
      if (this.recorder !== recorder) return;
      hasRead = true;
      this.quickExits = 0;
      this.heard = true;
      this.pending = Buffer.concat([this.pending, chunk]);
      while (this.pending.length >= FRAME_BYTES) {
        this.send(this.pending.subarray(0, FRAME_BYTES));
        this.pending = this.pending.subarray(FRAME_BYTES);
      }
    });
    const ended = () => {
      if (this.recorder !== recorder) return;
      this.recorder = null;
      // pw-record went away (PipeWire restarted): a new one, while speakers still listen.
      if (this.listeners.size === 0) return;
      const wait = Math.min(RESTART_MS * 2 ** this.quickExits, MAX_RESTART_MS);
      if (!hasRead && this.now() - started < QUICK_EXIT_MS) this.quickExits += 1;
      this.restart = setTimeout(() => {
        this.run();
      }, wait);
    };
    recorder.on('close', ended);
    recorder.on('error', ended);
    this.timer ??= setInterval(() => {
      this.tick();
    }, FRAME_MS);
  }

  private stop(): void {
    const { recorder } = this;
    this.recorder = null;
    recorder?.kill();
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    if (this.restart) clearTimeout(this.restart);
    this.restart = null;
    this.pending = Buffer.alloc(0);
  }

  /** Lets every speaker go and stops pw-record. */
  close(): void {
    for (const { response } of this.listeners) response.end();
    this.listeners.clear();
    this.stop();
  }

  /** How many speakers listen now. */
  get count(): number {
    return this.listeners.size;
  }

  /** Answers GET or HEAD of STREAM_PATH; anything else is 404. */
  handle(request: IncomingMessage, response: ServerResponse): void {
    const path = (request.url ?? '').split('?', 1)[0];
    if (path !== STREAM_PATH || (request.method !== 'GET' && request.method !== 'HEAD')) {
      response.writeHead(404).end();
      return;
    }
    if (request.method === 'GET' && this.listeners.size >= MAX_LISTENERS) {
      response.writeHead(503, { Connection: 'close' }).end();
      return;
    }
    response.writeHead(200, { 'Content-Type': 'audio/flac', 'Cache-Control': 'no-cache', Connection: 'close' });
    if (request.method === 'HEAD') {
      response.end();
      return;
    }
    response.write(flacHeader());
    const listener: Listener = { response, frame: 0, behindSince: null };
    response.on('drain', () => {
      listener.behindSince = null;
    });
    this.listeners.add(listener);
    console.info(`tablet stream: ${request.socket.remoteAddress ?? 'a speaker'} listens (${this.listeners.size})`);
    request.socket.on('close', () => {
      this.listeners.delete(listener);
      console.info(`tablet stream: ${request.socket.remoteAddress ?? 'a speaker'} left (${this.listeners.size})`);
      if (this.listeners.size === 0) this.stop();
    });
    this.run();
  }

  /**
   * Once a frame's time: when pw-record gave nothing since the last one, a frame keeps the stream going. It holds what
   * is left of the last sound, padded with silence, or silence alone, so the next sound starts on a frame of its own.
   */
  tick(): void {
    if (!this.heard && this.listeners.size > 0) {
      const frame = Buffer.alloc(FRAME_BYTES);
      this.pending.copy(frame);
      this.pending = Buffer.alloc(0);
      this.send(frame);
    }
    this.heard = false;
  }
}

/**
 * The Pi's address on the home network, which the speakers reach: the Wi-Fi's, else a cable's, as lanAddress picks it
 * for the stream's URL, but never a tunnel's (Tailscale's tailscale0, say). Null when the Pi has neither.
 */
export function streamAddress(interfaces: NodeJS.Dict<NetworkInterfaceInfo[]> = networkInterfaces()): string | null {
  return lanAddress(Object.fromEntries(Object.entries(interfaces).filter(([name]) => /^(wl|eth|en)/.test(name))));
}

/** The tablet's stream on `port` of the Pi's address on the home network, moving when that address changes. */
export class TabletStreamServer {
  private readonly port: number;
  private readonly address: () => string | null;
  private bound: string | null = null;
  private readonly stream: TabletStream;
  private readonly timer: ReturnType<typeof setInterval>;
  readonly server: Server;

  constructor(port: number, stream: TabletStream, address: () => string | null) {
    this.port = port;
    this.address = address;
    this.stream = stream;
    this.server = createServer((request, response) => {
      stream.handle(request, response);
    });
    this.server.on('error', error => {
      console.warn(`tablet stream: cannot listen on ${this.bound ?? 'no address'}, port ${port}: ${error.message}`);
      // The next check tries again.
      this.bound = null;
    });
    this.check();
    this.timer = setInterval(() => {
      this.check();
    }, ADDRESS_CHECK_MS);
    this.timer.unref();
  }

  /** Listens on the Pi's address now, unless it already does; stops listening while the Pi has none. */
  check(): void {
    const wanted = this.address();
    if (wanted === this.bound) return;
    if (this.server.listening) this.server.close();
    this.bound = wanted;
    if (wanted) this.server.listen(this.port, wanted);
  }

  close(): void {
    clearInterval(this.timer);
    this.bound = null;
    this.stream.close();
    this.server.close();
    this.server.closeAllConnections();
  }
}

/** Serves the tablet's stream on `port` of the Pi's address on the home network (`address`), where the speakers are. */
export function serveTabletStream(
  port: number,
  stream = new TabletStream(),
  address: () => string | null = streamAddress
): TabletStreamServer {
  return new TabletStreamServer(port, stream, address);
}
