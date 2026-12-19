// @vitest-environment node
/* eslint-disable unicorn/prefer-event-target -- A child process is an EventEmitter, so the stand-in is one. */
/* eslint-disable sonarjs/no-hardcoded-ip -- the addresses a Pi's network interfaces might have, made up for the tests */
import { EventEmitter } from 'node:events';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { NetworkInterfaceInfo } from 'node:os';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FRAME_BYTES, flacFrame, flacHeader } from './flac.ts';
import {
  MAX_LISTENERS,
  serveTabletStream,
  streamAddress,
  STREAM_PATH,
  TabletStream,
  tabletStreamUrl
} from './tablet-stream.ts';
import type { Recorder, TabletStreamServer } from './tablet-stream.ts';

class FakeRecorder extends EventEmitter implements Recorder {
  readonly stdout = new EventEmitter();
  killed = false;
  kill() {
    this.killed = true;
    this.emit('close');
  }
}

/** A speaker's request and the response to it, without a socket. */
class FakeSpeaker {
  readonly socket = Object.assign(new EventEmitter(), { remoteAddress: '192.0.2.9' });
  readonly request = { url: STREAM_PATH, method: 'GET', socket: this.socket } as unknown as IncomingMessage;
  readonly response: ServerResponse;
  status = 0;
  readonly written: Buffer[] = [];
  needsDrain = false;
  destroyed = false;

  constructor() {
    const response = Object.assign(new EventEmitter(), {
      writeHead: (status: number) => {
        this.status = status;
        return response;
      },
      write: (chunk: Buffer) => {
        this.written.push(chunk);
        return !this.needsDrain;
      },
      end: () => response,
      destroy: () => {
        this.destroyed = true;
        this.socket.emit('close');
        return response;
      }
    });
    Object.defineProperties(response, {
      writableNeedDrain: { get: () => this.needsDrain },
      writableEnded: { get: () => false },
      destroyed: { get: () => this.destroyed }
    });
    this.response = response as unknown as ServerResponse;
  }

  /** Writes after the FLAC header. */
  get frames(): Buffer[] {
    return this.written.slice(1);
  }

  leave(): void {
    this.socket.emit('close');
  }
}

const servers: TabletStreamServer[] = [];
afterEach(() => {
  for (const server of servers.splice(0)) server.close();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

async function serve(stream: TabletStream): Promise<string> {
  const server = serveTabletStream(0, stream, () => '127.0.0.1');
  servers.push(server);
  await new Promise(resolve => server.server.once('listening', resolve));
  return `http://127.0.0.1:${(server.server.address() as AddressInfo).port}`;
}

/** Reads from the response until it holds at least `bytes`. */
async function readAtLeast(reader: ReadableStreamDefaultReader<Uint8Array>, bytes: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  while (size < bytes) {
    // eslint-disable-next-line no-await-in-loop
    const { value, done } = await reader.read();
    if (done) break;
    chunks.push(Buffer.from(value));
    size += value.length;
  }
  return Buffer.concat(chunks);
}

const ipv4 = (address: string): NetworkInterfaceInfo => ({
  address,
  netmask: '255.255.255.0',
  family: 'IPv4',
  mac: '00:00:00:00:00:00',
  internal: false,
  cidr: `${address}/24`
});

describe('the tablet stream', () => {
  it('says where the speakers find it', () => {
    // eslint-disable-next-line sonarjs/no-clear-text-protocols -- the speakers fetch the stream over plain http on the home network
    expect(tabletStreamUrl('192.0.2.7', 6330)).toBe('http://192.0.2.7:6330/tablet.flac');
  });

  it('sends FLAC frames of what pw-record reads, and silence while it reads nothing', async () => {
    vi.spyOn(console, 'info').mockReturnValue();
    const recorder = new FakeRecorder();
    const start = vi.fn(() => recorder);
    const stream = new TabletStream(start);
    const base = await serve(stream);
    expect((await fetch(`${base}/other`)).status).toBe(404);

    const controller = new AbortController();
    const response = await fetch(`${base}${STREAM_PATH}`, { signal: controller.signal });
    expect(response.headers.get('content-type')).toBe('audio/flac');
    if (!response.body) throw new Error('no body');
    const reader = response.body.getReader();
    const header = await readAtLeast(reader, flacHeader().length);
    expect(header.subarray(0, 4).toString()).toBe('fLaC');
    await vi.waitFor(() => {
      expect(stream.count).toBe(1);
    });

    const sound = Buffer.alloc(FRAME_BYTES, 1);
    recorder.stdout.emit('data', sound.subarray(0, 100));
    recorder.stdout.emit('data', sound.subarray(100));
    const first = await readAtLeast(reader, FRAME_BYTES);
    expect(first.length).toBeGreaterThanOrEqual(FRAME_BYTES);
    // A tick after sound sends nothing; the next one, with nothing heard, sends a frame of silence.
    stream.tick();
    stream.tick();
    const silent = await readAtLeast(reader, FRAME_BYTES);
    expect(silent.length).toBeGreaterThanOrEqual(FRAME_BYTES);
    expect(start).toHaveBeenCalledTimes(1);

    controller.abort();
    await vi.waitFor(() => {
      expect(recorder.killed).toBe(true);
    });
    expect(stream.count).toBe(0);
  });

  it(`turns away a speaker past ${MAX_LISTENERS} with 503, and takes one again once another left`, () => {
    vi.spyOn(console, 'info').mockReturnValue();
    vi.useFakeTimers();
    const start = vi.fn(() => new FakeRecorder());
    const stream = new TabletStream(start);
    const speakers = Array.from({ length: MAX_LISTENERS + 1 }, () => new FakeSpeaker());
    for (const speaker of speakers) stream.handle(speaker.request, speaker.response);

    expect(speakers.map(speaker => speaker.status)).toEqual([...Array.from({ length: MAX_LISTENERS }, () => 200), 503]);
    expect(stream.count).toBe(MAX_LISTENERS);
    expect(start).toHaveBeenCalledTimes(1);

    speakers[0]?.leave();
    const late = new FakeSpeaker();
    stream.handle(late.request, late.response);
    expect(late.status).toBe(200);
    expect(stream.count).toBe(MAX_LISTENERS);
  });

  it('drops a speaker that takes no audio for 5 seconds, and keeps one that catches up', () => {
    vi.spyOn(console, 'info').mockReturnValue();
    vi.useFakeTimers();
    let now = 0;
    const recorder = new FakeRecorder();
    const stream = new TabletStream(
      () => recorder,
      () => now
    );
    const stuck = new FakeSpeaker();
    const slow = new FakeSpeaker();
    const healthy = new FakeSpeaker();
    for (const speaker of [stuck, slow, healthy]) stream.handle(speaker.request, speaker.response);

    stuck.needsDrain = true;
    slow.needsDrain = true;
    for (let second = 0; second <= 6; second += 1) {
      now = second * 1000;
      if (second === 3) {
        // The slow speaker read what was waiting.
        slow.needsDrain = false;
        slow.response.emit('drain');
      }
      stream.tick();
    }

    expect(stuck.destroyed).toBe(true);
    expect(stuck.frames.length).toBeLessThan(healthy.frames.length);
    expect(slow.destroyed).toBe(false);
    expect(healthy.destroyed).toBe(false);
    expect(stream.count).toBe(2);
    expect(healthy.frames).toHaveLength(7);
    expect(recorder.killed).toBe(false);
  });

  it('starts no pw-record again once the last speaker left while waiting to restart it', () => {
    vi.spyOn(console, 'info').mockReturnValue();
    vi.useFakeTimers();
    const recorder = new FakeRecorder();
    const start = vi.fn(() => recorder);
    const stream = new TabletStream(start);
    const speaker = new FakeSpeaker();
    stream.handle(speaker.request, speaker.response);

    // PipeWire restarted: pw-record went away, and a new one is due in a moment.
    recorder.emit('close');
    speaker.leave();
    vi.advanceTimersByTime(5000);

    expect(start).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('passes on nothing from a pw-record it already stopped', () => {
    vi.spyOn(console, 'info').mockReturnValue();
    vi.useFakeTimers();
    const old = new FakeRecorder();
    const stream = new TabletStream(vi.fn().mockReturnValueOnce(old).mockReturnValueOnce(new FakeRecorder()));
    const first = new FakeSpeaker();
    stream.handle(first.request, first.response);
    first.leave();
    const speaker = new FakeSpeaker();
    stream.handle(speaker.request, speaker.response);

    old.stdout.emit('data', Buffer.alloc(FRAME_BYTES, 1));

    expect(old.killed).toBe(true);
    expect(speaker.frames).toEqual([]);
  });

  it('waits longer each time pw-record exits at once, and no longer once one has read sound', () => {
    vi.spyOn(console, 'info').mockReturnValue();
    vi.useFakeTimers();
    const recorders: FakeRecorder[] = [];
    const stream = new TabletStream(
      () => {
        const recorder = new FakeRecorder();
        recorders.push(recorder);
        return recorder;
      },
      () => Date.now()
    );
    const speaker = new FakeSpeaker();
    stream.handle(speaker.request, speaker.response);
    /** Ends the newest pw-record and says how long until the next one starts. */
    const gap = (): number => {
      const started = recorders.length;
      const from = Date.now();
      recorders.at(-1)?.emit('close');
      while (recorders.length === started) vi.advanceTimersByTime(10);
      return Date.now() - from;
    };

    const gaps = [gap(), gap(), gap()];
    expect(gaps[1]).toBeGreaterThan(gaps[0] ?? 0);
    expect(gaps[2]).toBeGreaterThan(gaps[1] ?? 0);
    recorders.at(-1)?.stdout.emit('data', Buffer.alloc(FRAME_BYTES, 1));
    expect(gap()).toBe(gaps[0]);
  });

  it('pads what is left of the sound with silence when pw-record goes quiet, and starts the next sound on a frame', () => {
    vi.spyOn(console, 'info').mockReturnValue();
    vi.useFakeTimers();
    const recorder = new FakeRecorder();
    const stream = new TabletStream(() => recorder);
    const speaker = new FakeSpeaker();
    stream.handle(speaker.request, speaker.response);

    const tail = Buffer.alloc(100, 1);
    recorder.stdout.emit('data', tail);
    stream.tick();
    stream.tick();
    const padded = Buffer.alloc(FRAME_BYTES);
    tail.copy(padded);
    expect(speaker.frames).toEqual([flacFrame(padded, 0)]);

    stream.tick();
    expect(speaker.frames[1]).toEqual(flacFrame(Buffer.alloc(FRAME_BYTES), 1));

    const next = Buffer.alloc(FRAME_BYTES, 2);
    recorder.stdout.emit('data', next);
    expect(speaker.frames[2]).toEqual(flacFrame(next, 2));
  });
});

describe('where the tablet stream listens', () => {
  it('is the Wi-Fi or cable address, never a tunnel such as Tailscale', () => {
    expect(streamAddress({ tailscale0: [ipv4('100.64.0.7')], wlan0: [ipv4('192.168.1.42')] })).toBe('192.168.1.42');
    expect(streamAddress({ tailscale0: [ipv4('100.64.0.7')], end0: [ipv4('192.168.1.20')] })).toBe('192.168.1.20');
    expect(streamAddress({ tailscale0: [ipv4('100.64.0.7')] })).toBeNull();
    expect(streamAddress({})).toBeNull();
  });

  it('listens once the Pi has an address, and moves when it changes', async () => {
    vi.spyOn(console, 'info').mockReturnValue();
    let address: string | null = null;
    const server = serveTabletStream(0, new TabletStream(() => new FakeRecorder()), () => address);
    servers.push(server);
    expect(server.server.listening).toBe(false);

    address = '127.0.0.1';
    server.check();
    await new Promise(resolve => server.server.once('listening', resolve));
    expect((server.server.address() as AddressInfo).address).toBe('127.0.0.1');

    address = null;
    server.check();
    expect(server.server.listening).toBe(false);
  });

  it('stops pw-record and lets every speaker go when it closes', async () => {
    vi.spyOn(console, 'info').mockReturnValue();
    const recorder = new FakeRecorder();
    const stream = new TabletStream(() => recorder);
    const server = serveTabletStream(0, stream, () => '127.0.0.1');
    await new Promise(resolve => server.server.once('listening', resolve));
    const response = await fetch(`http://127.0.0.1:${(server.server.address() as AddressInfo).port}${STREAM_PATH}`);
    if (!response.body) throw new Error('no body');
    const reader = response.body.getReader();
    await readAtLeast(reader, flacHeader().length);

    const closed = new Promise(resolve => server.server.once('close', resolve));
    server.close();

    await closed;
    expect(recorder.killed).toBe(true);
    expect(stream.count).toBe(0);
    expect(await readAtLeast(reader, 1)).toHaveLength(0);
  });
});
